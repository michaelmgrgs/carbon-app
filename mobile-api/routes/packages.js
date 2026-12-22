const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { authenticateMobile } = require('../middleware/mobileAuth');
const { decoratePackages } = require('../services/content');
const rules = require('../services/packageRules');

// Which tab and heading the app shows a package under, and whether it can be paid online.
// Online coaching is request-only in the app.
const forApp = (p) => {
  const c = rules.CATEGORIES[p.category] || rules.CATEGORIES.class;
  return { ...p, tab: c.tab, section: c.section, canPayOnline: !rules.isOnline(p.category) };
};

// GET /api/mobile/packages?branch=CFC
// Browse all currently sellable packages (optionally filtered by branch)
router.get('/', authenticateMobile, async (req, res) => {
  try {
    const { branch } = req.query;
    await rules.ready;
    let query = `
      SELECT package_id, name, package_type, branch_name, price, validity_period, session_count, category, people
      FROM gym_packages
      WHERE ${rules.onSaleSql()}`;
    const params = [];

    if (branch) {
      params.push(branch);
      query += ` AND branch_name = $${params.length}`;
    }
    query += ' ORDER BY branch_name, price ASC';

    const result = await pool.query(query, params);
    res.json({ packages: (await decoratePackages(req, result.rows)).map(forApp) });
  } catch (err) {
    console.error('Error listing packages:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/mobile/packages/:id
router.get('/:id', authenticateMobile, async (req, res) => {
  try {
    await rules.ready;
    // Upcoming packages stay hidden until their start date.
    const result = await pool.query(
      `SELECT * FROM gym_packages WHERE package_id = $1 AND (start_date IS NULL OR start_date <= ${rules.CAIRO_TODAY})`,
      [req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Package not found' });
    const [pkg] = await decoratePackages(req, result.rows);
    res.json({ package: forApp(pkg) });
  } catch (err) {
    console.error('Error fetching package:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/mobile/packages/mine/active — current member's live subscriptions
router.get('/mine/active', authenticateMobile, async (req, res) => {
  try {
    const query = `
      SELECT us.subscription_id, us.package_id, us.branch_name, us.start_date, us.end_date,
             us.sessions_left, gp.name, gp.package_type, gp.session_count, gp.category,
             -- can the member send sessions from this one? (same rule as services/transfers.js)
             (gp.package_type = 'session' AND gp.transferable = true
              AND ${rules.isSaleSql('us')} AND us.sessions_left > 0) AS shareable
      FROM user_subscriptions us
      JOIN gym_packages gp ON gp.package_id = us.package_id
      WHERE us.user_id = $1 AND us.end_date >= CURRENT_DATE
      ORDER BY us.end_date ASC`;
    const result = await pool.query(query, [req.mobileUser.id]);
    res.json({ subscriptions: result.rows });
  } catch (err) {
    console.error('Error fetching active subscriptions:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/mobile/packages/mine/history — all past + current subscriptions
router.get('/mine/history', authenticateMobile, async (req, res) => {
  try {
    const query = `
      SELECT us.subscription_id, us.package_id, us.branch_name, us.start_date, us.end_date,
             us.sessions_left, gp.name, gp.package_type, gp.category
      FROM user_subscriptions us
      JOIN gym_packages gp ON gp.package_id = us.package_id
      WHERE us.user_id = $1
      ORDER BY us.start_date DESC`;
    const result = await pool.query(query, [req.mobileUser.id]);
    res.json({ subscriptions: result.rows });
  } catch (err) {
    console.error('Error fetching subscription history:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
