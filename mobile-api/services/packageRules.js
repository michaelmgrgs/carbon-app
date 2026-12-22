const pool = require('../../db');

/**
 * One place for the rules about packages, used by the front desk, the app, request
 * approvals and online payments:
 *  - when a package is on sale (start_date to end_date, by Cairo time);
 *  - what each kind of package can be used for;
 *  - how a sale becomes a subscription, including Duo PT (two people, one sale).
 *
 * Packages are never deleted or re-priced once sold, because old sales reports read
 * the name and price from here. To stop selling one, set its end_date.
 */
const CATEGORIES = {
  class: { label: 'Classes: Personal', section: 'Personal', tab: 'packages' },
  bundle: { label: 'Classes: Share Bundle', section: 'Share Bundles', tab: 'packages' },
  pt: { label: 'Personal Training', section: 'Personal Training', tab: 'pt_online' },
  online_plan: { label: 'Online: Plan Only (no gym access)', section: 'Online: Plan Only', tab: 'pt_online' },
  online_facility: { label: 'Online: Plan + Facility (open gym only)', section: 'Online: Plan + Facility', tab: 'pt_online' },
};
const CATEGORY_KEYS = Object.keys(CATEGORIES);
const isOnline = (category) => category === 'online_plan' || category === 'online_facility';

const ready = (async () => {
  await pool.query("ALTER TABLE gym_packages ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'class'");
  await pool.query('ALTER TABLE gym_packages ADD COLUMN IF NOT EXISTS people INTEGER NOT NULL DEFAULT 1');
  await pool.query('ALTER TABLE package_requests ADD COLUMN IF NOT EXISTS partner_user_id INTEGER');
})().catch((err) => console.error('Package columns failed:', err));

// The database runs on UTC. Packages must change over at midnight in Cairo.
const CAIRO_TODAY = "(NOW() AT TIME ZONE 'Africa/Cairo')::date";

// end_date is the first day the package is no longer sold.
const onSaleSql = (alias = 'gym_packages') => `(
  (${alias}.start_date IS NULL OR ${alias}.start_date <= ${CAIRO_TODAY})
  AND (${alias}.end_date IS NULL OR ${alias}.end_date > ${CAIRO_TODAY}))`;

// Which kinds of package each action can use.
const CLASS_CATEGORIES = ['class', 'bundle'];
const CHECKIN_CATEGORIES = ['class', 'bundle', 'pt', 'online_facility'];

// Rows that aren't a sale of their own: sessions received from another member, and the
// second person of a Duo package (the buyer's row carries the price).
const NOT_A_SALE = "('transfer', 'duo')";
const isSaleSql = (alias = 'us') => `LOWER(COALESCE(${alias}.payment_method, '')) NOT IN ${NOT_A_SALE}`;

class PackageError extends Error {
  constructor(message, status = 400, code) { super(message); this.status = status; this.code = code; }
}

// The package, only if it can be bought today.
async function getPackageOnSale(packageId, db = pool) {
  await ready;
  const id = parseInt(packageId, 10);
  const { rows } = Number.isInteger(id)
    ? await db.query(`SELECT * FROM gym_packages WHERE package_id = $1 AND ${onSaleSql()}`, [id])
    : { rows: [] };
  if (!rows[0]) throw new PackageError('This package is no longer available. Please choose another one.', 404, 'NOT_ON_SALE');
  return rows[0];
}

async function getMember(userId, db = pool) {
  const id = parseInt(userId, 10);
  const { rows } = Number.isInteger(id)
    ? await db.query('SELECT id, first_name, last_name, role FROM users WHERE id = $1', [id])
    : { rows: [] };
  return rows[0] || null;
}

/**
 * Create the subscription(s) for a sale. Call inside a transaction.
 * Duo packages also give the partner their own subscription with the same sessions
 * and dates, marked payment_method 'Duo' so the sale is counted once.
 * startDate: 'YYYY-MM-DD', or null for today in Cairo.
 */
async function createSubscriptions(client, { pkg, userId, partnerUserId = null, startDate = null, paymentMethod, discount = 0 }) {
  const buyer = await getMember(userId, client);
  if (!buyer) throw new PackageError('Member not found.', 404);

  let partner = null;
  if (pkg.people > 1) {
    partner = await getMember(partnerUserId, client);
    if (!partner || partner.role !== 'user') throw new PackageError('This package is for 2 people. Choose the second member.', 400, 'PARTNER_REQUIRED');
    if (partner.id === buyer.id) throw new PackageError('The second person must be a different member.', 400, 'PARTNER_REQUIRED');
  }

  const insert = (member, method, disc) => client.query(
    `INSERT INTO user_subscriptions (user_id, user_name, package_id, start_date, end_date, branch_name, sessions_left, payment_method, discount)
     VALUES ($1, $2, $3, COALESCE($4::date, ${CAIRO_TODAY}), COALESCE($4::date, ${CAIRO_TODAY}) + $5::int, $6, $7, $8, $9)
     RETURNING subscription_id, start_date, end_date`,
    [member.id, `${member.first_name} ${member.last_name}`.trim(), pkg.package_id, startDate, pkg.validity_period,
      pkg.branch_name, pkg.session_count, method, disc]
  );
  const sub = (await insert(buyer, paymentMethod, discount)).rows[0];
  if (partner) await insert(partner, 'Duo', 0);
  return { subscription: sub, partnerId: partner ? partner.id : null };
}

/**
 * The member's usable subscriptions at a branch, soonest to expire first.
 * A package bought to start later isn't used before its start date, and a class (onDate)
 * can't be booked for a day after the package expires.
 */
async function usableSubscriptions(db, { userId, branchName, categories, onDate = null }) {
  await ready;
  const { rows } = await db.query(
    `SELECT us.subscription_id, us.package_id, us.sessions_left, us.end_date, gp.name, gp.category
     FROM user_subscriptions us
     JOIN gym_packages gp ON gp.package_id = us.package_id
     WHERE us.user_id = $1 AND us.branch_name = $2 AND us.sessions_left > 0
       AND us.end_date >= COALESCE($4::date, ${CAIRO_TODAY})
       AND (us.start_date IS NULL OR us.start_date <= COALESCE($4::date, ${CAIRO_TODAY}))
       AND gp.category = ANY($3)
     ORDER BY us.end_date ASC, us.subscription_id ASC
     FOR UPDATE OF us`,
    [userId, branchName, categories, onDate]
  );
  return rows;
}

const USE_LABEL = { class: 'Classes', bundle: 'Classes', pt: 'Personal Training', online_facility: 'Open gym only' };

/**
 * Decide which subscription to use. With more than one, the member chooses: apps that
 * can show the question send canChoose; older app versions keep the previous behaviour
 * (soonest to expire).
 * Returns { sub } or { choose: [options] } or { none: true }.
 */
function pickSubscription(subs, { subscriptionId, canChoose }) {
  if (!subs.length) return { none: true };
  if (subscriptionId) {
    const sub = subs.find((s) => s.subscription_id === parseInt(subscriptionId, 10));
    return sub ? { sub } : { none: true };
  }
  if (subs.length > 1 && canChoose) {
    return {
      choose: subs.map((s) => ({
        subscriptionId: s.subscription_id,
        name: s.name,
        sessionsLeft: s.sessions_left,
        endDate: s.end_date,
        use: USE_LABEL[s.category] || '',
      })),
    };
  }
  return { sub: subs[0] };
}

module.exports = {
  ready, CATEGORIES, CATEGORY_KEYS, isOnline, CAIRO_TODAY, onSaleSql, CLASS_CATEGORIES, CHECKIN_CATEGORIES, NOT_A_SALE, isSaleSql,
  PackageError, getPackageOnSale, getMember, createSubscriptions, usableSubscriptions, pickSubscription,
};
