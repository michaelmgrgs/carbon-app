const pool = require('../../db');
const { sendPushToUser } = require('./pushNotifications');
const { isSaleSql } = require('./packageRules');

/**
 * Session transfers between members.
 *
 * A member with a session bundle (package_type 'session', not Drop In and not
 * Personal Training) can send some of their remaining sessions to another member.
 * The recipient is identified by Member ID + name, and both must match.
 *
 * The recipient gets a new user_subscriptions row (payment_method 'Transfer') with
 * the same package, branch and expiry date as the sender's bundle. Finance and the
 * dashboard leave 'Transfer' rows out, so the bundle is only counted as sold once.
 * Every transfer is logged in session_transfers, and staff can undo it.
 *
 * A bundle can be shared with at most MAX_RECIPIENTS different people, and
 * possibleResellers() flags members who look like they sell sessions on.
 */

const ready = (async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS session_transfers (
      id SERIAL PRIMARY KEY,
      from_user_id INTEGER NOT NULL,
      from_name TEXT NOT NULL,
      to_user_id INTEGER NOT NULL,
      to_name TEXT NOT NULL,
      from_subscription_id INTEGER NOT NULL,
      to_subscription_id INTEGER NOT NULL,
      package_id INTEGER NOT NULL,
      package_name TEXT NOT NULL,
      branch_name TEXT,
      sessions INTEGER NOT NULL CHECK (sessions > 0),
      end_date DATE,
      status TEXT NOT NULL DEFAULT 'done',        -- done | reversed
      reversed_sessions INTEGER,
      reversed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_transfers_from ON session_transfers(from_user_id, created_at)');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_transfers_to ON session_transfers(to_user_id)');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS mobile_app_settings (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
})().catch((err) => console.error('Transfers table failed:', err));

// Which bundles can be shared: session packages ticked "Shareable" when the package
// was created or edited (gym_packages.transferable). Received sessions can't be passed
// on again, so every transfer traces back to one purchase.
const TRANSFERABLE_SQL = `
  gp.package_type = 'session'
  AND gp.transferable = true
  AND ${isSaleSql('us')}`;

// Each bundle can be used by 5 people: the buyer and 4 others.
const MAX_RECIPIENTS = 4;

// People holding (or who already used) sessions from this bundle. A transfer that was
// fully undone doesn't count.
const RECEIVED_SQL = '(t.sessions - COALESCE(t.reversed_sessions, 0)) > 0';
async function recipientsOf(subscriptionId, db = pool) {
  const { rows } = await db.query(
    `SELECT DISTINCT t.to_user_id FROM session_transfers t WHERE t.from_subscription_id = $1 AND ${RECEIVED_SQL}`,
    [subscriptionId]
  );
  return rows.map((r) => r.to_user_id);
}

class TransferError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// ---- settings (Mobile Hub > Session Transfers) ---------------------------------
async function getSettings() {
  await ready;
  const { rows } = await pool.query("SELECT value FROM mobile_app_settings WHERE key = 'transfers'");
  const v = rows[0] ? rows[0].value : {};
  return {
    enabled: v.enabled !== false,
    monthlyLimit: Number.isInteger(v.monthlyLimit) && v.monthlyLimit > 0 ? v.monthlyLimit : 0, // 0 = no limit
  };
}

async function saveSettings({ enabled, monthlyLimit }) {
  await ready;
  const limit = parseInt(monthlyLimit, 10);
  const value = { enabled: !!enabled, monthlyLimit: Number.isInteger(limit) && limit > 0 ? limit : 0 };
  await pool.query(
    `INSERT INTO mobile_app_settings (key, value, updated_at) VALUES ('transfers', $1, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [value]
  );
  return value;
}

// Sessions this member already sent this calendar month (Cairo time).
async function sentThisMonth(userId, db = pool) {
  const { rows } = await db.query(
    `SELECT COALESCE(SUM(sessions - COALESCE(reversed_sessions, 0)), 0)::int AS n
     FROM session_transfers
     WHERE from_user_id = $1
       AND date_trunc('month', created_at AT TIME ZONE 'Africa/Cairo') = date_trunc('month', NOW() AT TIME ZONE 'Africa/Cairo')`,
    [userId]
  );
  return rows[0].n;
}

// ---- member side -------------------------------------------------------------
async function eligibleBundles(userId) {
  await ready;
  const { rows } = await pool.query(
    `SELECT us.subscription_id, us.branch_name, us.sessions_left, us.end_date, gp.name,
            (SELECT COUNT(DISTINCT t.to_user_id)::int FROM session_transfers t
             WHERE t.from_subscription_id = us.subscription_id AND ${RECEIVED_SQL}) AS people_shared_with
     FROM user_subscriptions us
     JOIN gym_packages gp ON gp.package_id = us.package_id
     WHERE us.user_id = $1 AND us.sessions_left > 0 AND us.end_date >= CURRENT_DATE AND ${TRANSFERABLE_SQL}
     ORDER BY us.end_date ASC`,
    [userId]
  );
  return rows;
}

const normalize = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

// Recipient must exist, be a member, not be the sender, and the name must match:
// either the first name or the full name. The error never says which part was
// wrong, so the form can't be used to look members up.
async function findRecipient(senderId, memberId, name, db = pool) {
  const id = parseInt(String(memberId || '').replace(/[^0-9]/g, ''), 10);
  const typed = normalize(name);
  if (!id || !typed) throw new TransferError('Enter the Member ID and name of the person you are sending to.');
  if (id === senderId) throw new TransferError("You can't send sessions to yourself.");

  const { rows } = await db.query('SELECT id, first_name, last_name, role FROM users WHERE id = $1', [id]);
  const u = rows[0];
  const first = u && normalize(u.first_name);
  const full = u && normalize(`${u.first_name} ${u.last_name}`);
  if (!u || u.role !== 'user' || (typed !== first && typed !== full)) {
    throw new TransferError("The Member ID and name don't match any member. Ask them to check their Member ID in Profile.", 404);
  }
  return {
    id: u.id,
    fullName: `${u.first_name} ${u.last_name}`.trim(),
    // What the sender sees on the confirm screen: first name + last initial.
    displayName: `${u.first_name} ${u.last_name ? u.last_name.trim()[0] + '.' : ''}`.trim(),
  };
}

async function checkRecipient(senderId, memberId, name) {
  await ready;
  const r = await findRecipient(senderId, memberId, name);
  return { id: r.id, displayName: r.displayName };
}

async function createTransfer(sender, { subscriptionId, memberId, name, sessions }) {
  await ready;
  const settings = await getSettings();
  if (!settings.enabled) throw new TransferError('Session transfers are not available right now.', 403);

  const n = parseInt(sessions, 10);
  if (!Number.isInteger(n) || n < 1) throw new TransferError('Choose how many sessions to send.');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const recipient = await findRecipient(sender.id, memberId, name, client);

    // Lock the sender's bundle so two transfers (or a check-in) can't overspend it.
    const { rows } = await client.query(
      `SELECT us.*, gp.name AS package_name
       FROM user_subscriptions us
       JOIN gym_packages gp ON gp.package_id = us.package_id
       WHERE us.subscription_id = $1 AND us.user_id = $2 AND us.end_date >= CURRENT_DATE AND ${TRANSFERABLE_SQL}
       FOR UPDATE OF us`,
      [subscriptionId, sender.id]
    );
    const sub = rows[0];
    if (!sub) throw new TransferError('This bundle can’t be transferred.', 404);
    if (sub.sessions_left < n) {
      throw new TransferError(`You only have ${sub.sessions_left} session${sub.sessions_left === 1 ? '' : 's'} left in this bundle.`);
    }

    // Sending more to someone who already has sessions from this bundle is always fine.
    const people = await recipientsOf(sub.subscription_id, client);
    if (!people.includes(recipient.id) && people.length >= MAX_RECIPIENTS) {
      throw new TransferError(`Each bundle can be shared with up to ${MAX_RECIPIENTS} other people, and you've reached that limit. You can still send more sessions to the same people.`);
    }

    if (settings.monthlyLimit) {
      const used = await sentThisMonth(sender.id, client);
      if (used + n > settings.monthlyLimit) {
        const left = Math.max(settings.monthlyLimit - used, 0);
        throw new TransferError(
          left ? `You can send ${left} more session${left === 1 ? '' : 's'} this month.` : 'You have reached this month’s transfer limit.'
        );
      }
    }

    await client.query('UPDATE user_subscriptions SET sessions_left = sessions_left - $1 WHERE subscription_id = $2', [n, sub.subscription_id]);
    const created = await client.query(
      `INSERT INTO user_subscriptions (user_id, user_name, package_id, start_date, end_date, branch_name, sessions_left, payment_method, discount)
       VALUES ($1, $2, $3, CURRENT_DATE, $4, $5, $6, 'Transfer', 0) RETURNING subscription_id`,
      [recipient.id, recipient.fullName, sub.package_id, sub.end_date, sub.branch_name, n]
    );
    const senderName = `${sender.first_name} ${sender.last_name}`.trim();
    const t = await client.query(
      `INSERT INTO session_transfers (from_user_id, from_name, to_user_id, to_name, from_subscription_id, to_subscription_id,
                                      package_id, package_name, branch_name, sessions, end_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [sender.id, senderName, recipient.id, recipient.fullName, sub.subscription_id, created.rows[0].subscription_id,
        sub.package_id, sub.package_name, sub.branch_name, n, sub.end_date]
    );
    await client.query('COMMIT');

    const s = n === 1 ? 'session' : 'sessions';
    sendPushToUser(recipient.id, {
      title: 'You received sessions 🎁',
      body: `${sender.first_name} sent you ${n} ${s} at ${sub.branch_name}.`,
      data: { type: 'transfer' },
    }).catch((e) => console.error('Transfer push error:', e));
    sendPushToUser(sender.id, {
      title: 'Sessions sent ✅',
      body: `You sent ${n} ${s} to ${recipient.displayName}.`,
      data: { type: 'transfer' },
    }).catch((e) => console.error('Transfer push error:', e));

    return { transfer: t.rows[0], recipient: { id: recipient.id, displayName: recipient.displayName }, sessionsLeft: sub.sessions_left - n };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Member's own history: names shortened for the other person.
async function historyFor(userId) {
  await ready;
  const { rows } = await pool.query(
    `SELECT id, from_user_id, from_name, to_user_id, to_name, package_name, branch_name, sessions,
            status, reversed_sessions, created_at
     FROM session_transfers WHERE from_user_id = $1 OR to_user_id = $1
     ORDER BY created_at DESC LIMIT 50`,
    [userId]
  );
  const short = (full) => {
    const [first, ...rest] = String(full || '').split(' ');
    const last = rest.join(' ').trim();
    return `${first} ${last ? last[0] + '.' : ''}`.trim();
  };
  return rows.map((r) => {
    const sent = r.from_user_id === userId;
    return {
      id: r.id,
      direction: sent ? 'sent' : 'received',
      otherName: sent ? short(r.to_name) : short(r.from_name),
      otherId: sent ? r.to_user_id : r.from_user_id,
      packageName: r.package_name,
      branchName: r.branch_name,
      sessions: r.sessions,
      status: r.status,
      reversedSessions: r.reversed_sessions,
      createdAt: r.created_at,
    };
  });
}

// ---- staff side --------------------------------------------------------------
async function recentTransfers(limit = 200) {
  await ready;
  const { rows } = await pool.query(
    `SELECT t.*, us.sessions_left AS recipient_left
     FROM session_transfers t
     LEFT JOIN user_subscriptions us ON us.subscription_id = t.to_subscription_id
     ORDER BY t.created_at DESC LIMIT $1`,
    [limit]
  );
  return rows;
}

async function topSendersThisMonth() {
  await ready;
  const { rows } = await pool.query(
    `SELECT from_user_id, MAX(from_name) AS from_name,
            SUM(sessions - COALESCE(reversed_sessions, 0))::int AS sessions,
            COUNT(DISTINCT to_user_id)::int AS recipients
     FROM session_transfers
     WHERE date_trunc('month', created_at AT TIME ZONE 'Africa/Cairo') = date_trunc('month', NOW() AT TIME ZONE 'Africa/Cairo')
     GROUP BY from_user_id
     ORDER BY sessions DESC
     LIMIT 10`
  );
  return rows;
}

// Members who may be selling sessions on: they keep buying bundles and passing them to
// other people. Looks at bundles bought in the last RESELLER_DAYS days.
//   high:  shared 2+ bundles, and either gave them to 5+ different people or gave away
//          70%+ of the sessions;
//   watch: shared 2+ bundles, or filled the 4 places of one, or gave away 70%+ of a big one.
const RESELLER_DAYS = 180;
async function possibleResellers() {
  await ready;
  const { rows } = await pool.query(
    `WITH bundles AS (
       SELECT us.subscription_id, us.user_id, us.start_date, gp.session_count
       FROM user_subscriptions us
       JOIN gym_packages gp ON gp.package_id = us.package_id
       WHERE ${TRANSFERABLE_SQL} AND us.start_date >= CURRENT_DATE - $1::int
     ), sent AS (
       SELECT t.from_user_id, t.from_subscription_id, t.to_user_id,
              SUM(t.sessions - COALESCE(t.reversed_sessions, 0))::int AS n
       FROM session_transfers t JOIN bundles b ON b.subscription_id = t.from_subscription_id
       WHERE ${RECEIVED_SQL}
       GROUP BY 1, 2, 3
     ), per_bundle AS (
       SELECT s.from_subscription_id, SUM(s.n)::int AS n, COUNT(*)::int AS people FROM sent s GROUP BY 1
     )
     SELECT u.id AS user_id, u.first_name || ' ' || u.last_name AS name, u.phone_number,
            (SELECT COUNT(*)::int FROM bundles b WHERE b.user_id = u.id) AS bundles_bought,
            COUNT(*)::int AS bundles_shared,
            SUM(pb.n)::int AS sessions_sent,
            SUM(b.session_count)::int AS sessions_in_shared_bundles,
            MAX(pb.people)::int AS most_people_on_one,
            (SELECT COUNT(DISTINCT s.to_user_id)::int FROM sent s WHERE s.from_user_id = u.id) AS people,
            -- recipients who never bought a package themselves
            (SELECT COUNT(DISTINCT s.to_user_id)::int FROM sent s WHERE s.from_user_id = u.id
               AND NOT EXISTS (SELECT 1 FROM user_subscriptions us WHERE us.user_id = s.to_user_id AND ${isSaleSql('us')})) AS people_never_bought
     FROM per_bundle pb
     JOIN bundles b ON b.subscription_id = pb.from_subscription_id
     JOIN users u ON u.id = b.user_id
     GROUP BY u.id, u.first_name, u.last_name, u.phone_number`,
    [RESELLER_DAYS]
  );
  return rows
    .map((r) => {
      const sentPct = Math.round((r.sessions_sent / Math.max(r.sessions_in_shared_bundles, 1)) * 100);
      const high = r.bundles_shared >= 2 && (r.people >= 5 || sentPct >= 70);
      const watch = r.bundles_shared >= 2 || r.most_people_on_one >= MAX_RECIPIENTS
        || (sentPct >= 70 && r.sessions_in_shared_bundles >= 50);
      return { ...r, sentPct, level: high ? 'high' : watch ? 'watch' : null };
    })
    .filter((r) => r.level)
    .sort((a, b) => (a.level === b.level ? b.sessions_sent - a.sessions_sent : a.level === 'high' ? -1 : 1));
}

// Undo: give back whatever the recipient hasn't used yet. Used sessions stay used.
async function reverseTransfer(id) {
  await ready;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT * FROM session_transfers WHERE id = $1 FOR UPDATE', [id]);
    const t = rows[0];
    if (!t) throw new TransferError('Transfer not found.', 404);
    if (t.status !== 'done') throw new TransferError('This transfer was already undone.', 409);

    const rec = await client.query('SELECT sessions_left FROM user_subscriptions WHERE subscription_id = $1 FOR UPDATE', [t.to_subscription_id]);
    const back = Math.min(t.sessions, Math.max(rec.rows[0] ? rec.rows[0].sessions_left : 0, 0));

    if (rec.rows[0]) {
      await client.query('UPDATE user_subscriptions SET sessions_left = sessions_left - $1 WHERE subscription_id = $2', [back, t.to_subscription_id]);
    }
    const sender = await client.query('UPDATE user_subscriptions SET sessions_left = sessions_left + $1 WHERE subscription_id = $2 RETURNING subscription_id', [back, t.from_subscription_id]);
    if (!sender.rows[0] && back > 0) throw new TransferError("The sender's bundle no longer exists, so the sessions can't be returned.", 409);

    await client.query(
      `UPDATE session_transfers SET status = 'reversed', reversed_sessions = $1, reversed_at = NOW() WHERE id = $2`,
      [back, id]
    );
    await client.query('COMMIT');
    return { returned: back, used: t.sessions - back };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  ready, TransferError, getSettings, saveSettings, sentThisMonth, eligibleBundles, checkRecipient, createTransfer,
  MAX_RECIPIENTS, RESELLER_DAYS, possibleResellers, historyFor, recentTransfers, topSendersThisMonth, reverseTransfer,
};
