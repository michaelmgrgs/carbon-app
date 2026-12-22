const pool = require('../../db');
const { sendPushToUser } = require('./pushNotifications');
const { ready: packagesReady } = require('./packageRules');

const INACTIVE_AFTER_DAYS = 7;   // no check-in in this many days = "inactive"
const REMIND_COOLDOWN_DAYS = 7;  // don't nag the same person more than once per week

// The messages rotate at random; a member never gets the same one twice in a row.
// {name} becomes the member's first name.
const MESSAGES = {
  couch:   { title: "Your couch called. It's tired of you 🛋️", body: "{name}, it's been a week. Time to leave the sofa and come see us at Carbon!" },
  paid:    { title: 'You paid for those sessions, remember? 💸', body: '{name}, your sessions are sitting there doing nothing. Come use them before they expire!' },
  remember:{ title: 'Remember us? 👀', body: "{name}, that gym you signed up for? Yep, we're still here." },
  excuses: { title: 'Your excuses miss you too. 😂', body: "{name}, enough quality time with the couch. Let's get a workout in." },
  sunday:  { title: 'Let me guess… "I\'ll start Sunday" 😏', body: "{name}, it's been weeks of Sundays. See you at Carbon today?" },
  // Signed up in the app but never bought a package.
  step1:   { title: 'You installed the app. Respect. 📲', body: "{name}, step 1 done. Step 2: actually come train. We'll go easy on you… maybe." },
  cardio:  { title: "Downloading the app doesn't count as cardio 😅", body: '{name}, nice try! Pick a package and come to your first class.' },
  hardest: { title: 'The hardest part is done ✅', body: '{name}, you installed the app. Now the easy part: show up for your first class at Carbon.' },
  ready:   { title: 'Your first class is waiting 🏁', body: '{name}, the app is ready, the coaches are ready… are you?' },
};
// Members with sessions left get all five. Members whose package ran out or
// expired don't get "couch" (it says "a week") or "paid" (they have no sessions).
const ACTIVE_SET = ['couch', 'paid', 'remember', 'excuses', 'sunday'];
const LAPSED_SET = ['remember', 'excuses', 'sunday'];
const NEWCOMER_SET = ['step1', 'cardio', 'hardest', 'ready'];
const NEWCOMER_AFTER_DAYS = 2; // give new sign-ups a couple of days before the first nudge

const ready = pool.query('ALTER TABLE inactivity_reminders ADD COLUMN IF NOT EXISTS last_message TEXT')
  .catch((err) => console.error('inactivity_reminders migration failed:', err));

function pickMessage(set, lastKey) {
  const options = set.filter((k) => k !== lastKey);
  const key = options[Math.floor(Math.random() * options.length)];
  return { key, ...MESSAGES[key] };
}

/**
 * Daily check. Two groups, both with no check-in for INACTIVE_AFTER_DAYS days
 * and no reminder in the last REMIND_COOLDOWN_DAYS days:
 *  - active: a package that hasn't expired and still has sessions left;
 *  - lapsed: bought a package before but has none active now. Only those with
 *    the app installed (no point listing years of old members for staff to call);
 *  - newcomers: signed up NEWCOMER_AFTER_DAYS+ days ago, never bought a package,
 *    app installed.
 * Safe to call repeatedly: the cooldown prevents duplicates.
 */
async function runInactivityCheck() {
  await ready;
  await packagesReady;
  const query = `
    SELECT u.id, u.first_name, u.last_name, u.phone_number, ir.last_message,
           (SELECT MAX(a.timestamp) FROM attendance a WHERE a.user_id = u.id) AS last_attendance,
           EXISTS (SELECT 1 FROM push_tokens pt WHERE pt.user_id = u.id) AS has_app,
           EXISTS (SELECT 1 FROM user_subscriptions us WHERE us.user_id = u.id
                   AND us.end_date >= CURRENT_DATE AND us.sessions_left > 0) AS active,
           EXISTS (SELECT 1 FROM user_subscriptions us WHERE us.user_id = u.id) AS ever_bought
    FROM users u
    LEFT JOIN inactivity_reminders ir ON ir.user_id = u.id
    WHERE u.role = 'user'
      AND u.id NOT IN (SELECT user_id FROM closed_accounts)
      AND (EXISTS (SELECT 1 FROM user_subscriptions us WHERE us.user_id = u.id)
           OR u.registration_date IS NULL
           OR u.registration_date <= CURRENT_DATE - ${NEWCOMER_AFTER_DAYS})
      AND (ir.last_sent_at IS NULL OR ir.last_sent_at < NOW() - INTERVAL '${REMIND_COOLDOWN_DAYS} days')
      AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.user_id = u.id
                      AND a.timestamp >= NOW() - INTERVAL '${INACTIVE_AFTER_DAYS} days')
      -- Booked members don't scan; one with a class booked or just done isn't inactive
      AND NOT EXISTS (SELECT 1 FROM class_bookings cb WHERE cb.user_id = u.id
                      AND cb.status IN ('booked', 'attended') AND cb.class_date >= CURRENT_DATE - ${INACTIVE_AFTER_DAYS})
      -- Online Plan Only clients train elsewhere, so no check-ins is normal
      AND NOT EXISTS (SELECT 1 FROM user_subscriptions us JOIN gym_packages gp ON gp.package_id = us.package_id
                      WHERE us.user_id = u.id AND us.end_date >= CURRENT_DATE AND gp.category = 'online_plan')
  `;

  const { rows } = await pool.query(query);
  const reminded = [];

  for (const member of rows) {
    if (!member.active && !member.has_app) continue;
    const set = member.active ? ACTIVE_SET : member.ever_bought ? LAPSED_SET : NEWCOMER_SET;
    const msg = pickMessage(set, member.last_message);
    const name = member.first_name || 'Champ';
    try {
      await sendPushToUser(member.id, {
        title: msg.title,
        body: msg.body.replace('{name}', name),
      });
      await pool.query(
        `INSERT INTO inactivity_reminders (user_id, last_sent_at, last_message) VALUES ($1, NOW(), $2)
         ON CONFLICT (user_id) DO UPDATE SET last_sent_at = NOW(), last_message = $2`,
        [member.id, msg.key]
      );
      reminded.push({ ...member, last_message: msg.key, message_title: msg.title });
    } catch (err) {
      console.error(`Inactivity reminder failed for user ${member.id}:`, err.message);
    }
  }

  console.log(`Inactivity check: ${reminded.length} reminder(s) sent.`);
  // has_app = false means no device registered, so no push reached them (staff may call instead).
  return reminded;
}

// Everyone reminded within the cooldown window, newest first — for the admin page.
async function getRecentReminders() {
  await ready;
  const { rows } = await pool.query(`
    SELECT u.id, u.first_name, u.last_name, u.phone_number, ir.last_sent_at, ir.last_message,
           (SELECT MAX(a.timestamp) FROM attendance a WHERE a.user_id = u.id) AS last_attendance,
           EXISTS (SELECT 1 FROM push_tokens pt WHERE pt.user_id = u.id) AS has_app,
           EXISTS (SELECT 1 FROM user_subscriptions us WHERE us.user_id = u.id
                   AND us.end_date >= CURRENT_DATE AND us.sessions_left > 0) AS active,
           EXISTS (SELECT 1 FROM user_subscriptions us WHERE us.user_id = u.id) AS ever_bought
    FROM inactivity_reminders ir
    JOIN users u ON u.id = ir.user_id
    WHERE ir.last_sent_at > NOW() - INTERVAL '${REMIND_COOLDOWN_DAYS} days'
    ORDER BY ir.last_sent_at DESC
  `);
  return rows.map((r) => ({ ...r, message_title: MESSAGES[r.last_message] ? MESSAGES[r.last_message].title : null }));
}

module.exports = { runInactivityCheck, getRecentReminders, INACTIVE_AFTER_DAYS, REMIND_COOLDOWN_DAYS, MESSAGES };
