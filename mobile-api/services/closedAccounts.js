const pool = require('../../db');

/**
 * "Delete account" in the app closes the account instead of deleting anything:
 * the member's row and all their history stay exactly as they are. A closed
 * account can't log in to the app, gets no push notifications, and can be
 * reopened by staff from Mobile Hub -> Closed Accounts. In-gym check-ins at the
 * front desk are not affected.
 */
const ready = pool.query(`
  CREATE TABLE IF NOT EXISTS closed_accounts (
    user_id INTEGER PRIMARY KEY,
    closed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`).catch((err) => console.error('closed_accounts table failed:', err));

async function closeAccount(userId) {
  await ready;
  await pool.query('INSERT INTO closed_accounts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId]);
}

async function isClosed(userId) {
  await ready;
  const { rows } = await pool.query('SELECT 1 FROM closed_accounts WHERE user_id = $1', [userId]);
  return rows.length > 0;
}

async function reopenAccount(userId) {
  await ready;
  await pool.query('DELETE FROM closed_accounts WHERE user_id = $1', [userId]);
}

async function listClosed() {
  await ready;
  const { rows } = await pool.query(`
    SELECT ca.user_id, ca.closed_at, u.id IS NULL AS user_deleted, u.first_name, u.last_name, u.email, u.phone_number
    FROM closed_accounts ca LEFT JOIN users u ON u.id = ca.user_id
    ORDER BY ca.closed_at DESC`);
  return rows;
}

const CLOSED_MESSAGE = 'This account was closed. Please contact the Carbon front desk to reopen it.';

module.exports = { ready, closeAccount, isClosed, reopenAccount, listClosed, CLOSED_MESSAGE };
