const pool = require('../../db');
const { isSaleSql } = require('../../mobile-api/services/packageRules');

/**
 * Personal Training and coach pay.
 * Every PT sale is assigned to one coach (pt_assignments). The coach earns their
 * percentage (coaches.pt_percent) of the full amount paid, after discount, in the month
 * the package starts. Duo counts once: the partner's row is not a sale.
 */
const PT_FROM = '2026-12-01'; // PT before this was paid by hand

const money = (n) => Math.round(Number(n) * 100) / 100;

// One row per PT sale of the month. amount is null when there is no coach or no percentage.
async function ptSales(db, { branchName, year, month }) {
    const { rows } = await db.query(
        `SELECT us.subscription_id, us.user_id, us.user_name, us.sessions_left, us.payment_method,
                us.start_date::text AS start_date, us.end_date::text AS end_date,
                COALESCE(us.discount, 0)::float AS discount, gp.name AS package_name, gp.price::float AS price,
                gp.session_count, gp.people, pa.coach_id, c.pt_percent::float AS percent,
                TRIM(c.first_name || ' ' || c.last_name) AS coach_name
         FROM user_subscriptions us
         JOIN gym_packages gp ON gp.package_id = us.package_id
         LEFT JOIN pt_assignments pa ON pa.subscription_id = us.subscription_id
         LEFT JOIN coaches c ON c.coach_id = pa.coach_id
         WHERE gp.category = 'pt' AND ${isSaleSql('us')} AND us.branch_name = $1
           AND us.start_date >= $4::date
           AND us.start_date >= make_date($2::int, $3::int, 1)
           AND us.start_date < make_date($2::int, $3::int, 1) + INTERVAL '1 month'
         ORDER BY (pa.coach_id IS NULL) DESC, us.start_date, us.subscription_id`,
        [branchName, year, month, PT_FROM]
    );
    return rows.map((r) => {
        const paid = money(r.price * (1 - r.discount / 100));
        return { ...r, paid, amount: r.coach_id && r.percent !== null ? money((paid * r.percent) / 100) : null };
    });
}

// { coachId: { amount, details } } for the coaches with PT this month.
function ptByCoach(sales) {
    const map = {};
    for (const s of sales) {
        if (!s.coach_id) continue;
        const c = (map[s.coach_id] = map[s.coach_id] || { amount: 0, details: [] });
        c.amount = money(c.amount + (s.amount || 0));
        c.details.push({
            subscriptionId: s.subscription_id, client: s.user_name, package: s.package_name, startDate: s.start_date,
            price: s.price, discount: s.discount, paid: s.paid, percent: s.percent, amount: s.amount || 0,
        });
    }
    return map;
}

const activeCoaches = async (db = pool) =>
    (await db.query('SELECT coach_id, first_name, last_name FROM coaches WHERE active = TRUE ORDER BY first_name, last_name')).rows;

// Set, change or clear (coachId null) the coach of a PT sale. Returns an error message, or null when saved.
async function assignCoach(db, { subscriptionId, branchName, coachId, staffId }) {
    const { rows } = await db.query(
        `SELECT pa.coach_id, EXTRACT(YEAR FROM us.start_date)::int AS year, EXTRACT(MONTH FROM us.start_date)::int AS month
         FROM user_subscriptions us
         JOIN gym_packages gp ON gp.package_id = us.package_id
         LEFT JOIN pt_assignments pa ON pa.subscription_id = us.subscription_id
         WHERE us.subscription_id = $1 AND us.branch_name = $2 AND gp.category = 'pt'
           AND ${isSaleSql('us')} AND us.start_date >= $3::date`,
        [subscriptionId, branchName, PT_FROM]
    );
    const sale = rows[0];
    if (!sale) return 'This PT package was not found.';
    if ((sale.coach_id || null) === (coachId || null)) return null;
    if (coachId && !(await activeCoaches(db)).some((c) => c.coach_id === coachId)) return 'Choose a coach from the list.';

    // A paid month is closed: moving a client in or out of it would leave somebody unpaid or paid twice.
    const closed = await db.query(
        `SELECT TRIM(c.first_name || ' ' || c.last_name) AS name FROM coach_payments cp JOIN coaches c ON c.coach_id = cp.coach_id
         WHERE cp.branch_name = $1 AND cp.year = $2 AND cp.month = $3 AND cp.payment_status = 'paid' AND cp.coach_id = ANY($4::int[]) LIMIT 1`,
        [branchName, sale.year, sale.month, [sale.coach_id, coachId].filter(Boolean)]
    );
    if (closed.rows[0]) return `${closed.rows[0].name} is already paid for ${sale.month}/${sale.year}, so this client can't be moved. Ask the owner to reopen that payment first.`;

    if (!coachId) await db.query('DELETE FROM pt_assignments WHERE subscription_id = $1', [subscriptionId]);
    else {
        await db.query(
            `INSERT INTO pt_assignments (subscription_id, coach_id, assigned_by) VALUES ($1, $2, $3)
             ON CONFLICT (subscription_id) DO UPDATE SET coach_id = EXCLUDED.coach_id, assigned_by = EXCLUDED.assigned_by, assigned_at = NOW()`,
            [subscriptionId, coachId, staffId || null]
        );
    }
    return null;
}

module.exports = { PT_FROM, money, ptSales, ptByCoach, activeCoaches, assignCoach };
