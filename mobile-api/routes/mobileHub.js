const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { possibleResellers } = require('../services/transfers');
const { authenticate, checkRole } = require('../../components/authMiddleware/authMiddleware');

// Superadmin only. Admins (front desk) get Package Requests and the check-in QR from the
// side menu instead; those two pages allow them in their own routes.
router.get('/', authenticate, checkRole(['superadmin']), async (req, res) => {
  const [pendingResult, appUsersResult, newsResult, resellers] = await Promise.all([
    pool.query(`SELECT COUNT(*) FROM package_requests WHERE status = 'pending'`),
    pool.query(`SELECT COUNT(DISTINCT user_id) FROM push_tokens`),
    pool.query(`SELECT COUNT(*) FROM news`),
    possibleResellers().catch((err) => { console.error('Reseller check failed:', err); return []; }),
  ]);

  res.render('mobileHub/index', {
    resellerCount: resellers.filter((r) => r.level === 'high').length,
    pendingCount: parseInt(pendingResult.rows[0].count, 10),
    appUserCount: parseInt(appUsersResult.rows[0].count, 10),
    newsCount: parseInt(newsResult.rows[0].count, 10),
  });
});

module.exports = router;
