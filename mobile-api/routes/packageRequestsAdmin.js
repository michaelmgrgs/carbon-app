const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { authenticate, checkRole } = require('../../components/authMiddleware/authMiddleware');
const { sendPushToUser } = require('../services/pushNotifications');
const rules = require('../services/packageRules');
const { approveRequest, PAYMENT_METHODS } = require('../services/packageRequests');

/**
 * Session-authenticated (not JWT) admin views for approving/declining the
 * package requests members send from the app. This is deliberately separate
 * from the JWT-based /api/mobile/subscriptions/requests/* endpoints — those
 * require a mobile JWT, which admin/superadmin accounts can't get (they're
 * blocked from the mobile app's own login by design). This gives staff a
 * normal browser page instead, using the same session login as the rest of
 * the admin panel.
 */

router.get('/', authenticate, checkRole(['superadmin', 'admin']), async (req, res) => {
  const status = ['pending', 'approved', 'declined'].includes(req.query.status) ? req.query.status : 'pending';

  await rules.ready;
  const result = await pool.query(
    `SELECT pr.id, pr.status, pr.note, pr.created_at, pr.branch_name,
            u.first_name, u.last_name, u.phone_number, u.email,
            gp.name AS package_name, gp.price, ${rules.onSaleSql('gp')} AS on_sale,
            pr.partner_user_id, p.first_name AS partner_first_name, p.last_name AS partner_last_name
     FROM package_requests pr
     JOIN users u ON u.id = pr.user_id
     JOIN gym_packages gp ON gp.package_id = pr.package_id
     LEFT JOIN users p ON p.id = pr.partner_user_id
     WHERE pr.status = $1
     ORDER BY pr.created_at DESC`,
    [status]
  );

  const countsResult = await pool.query(
    `SELECT status, COUNT(*) FROM package_requests GROUP BY status`
  );
  const counts = { pending: 0, approved: 0, declined: 0 };
  countsResult.rows.forEach((r) => { counts[r.status] = parseInt(r.count, 10); });

  res.render('packageRequests/list', { requests: result.rows, status, counts, success: req.query.success, paymentMethods: PAYMENT_METHODS });
});

router.post('/:id/approve', authenticate, checkRole(['superadmin', 'admin']), async (req, res) => {
  try {
    if (!PAYMENT_METHODS.includes(req.body.paymentMethod)) return res.redirect('/package-requests?success=payment_method');
    const { alreadyHandled } = await approveRequest(req.params.id, req.body.paymentMethod);
    if (alreadyHandled) return res.redirect('/package-requests?success=already_handled');
    res.redirect('/package-requests?success=approved');
  } catch (err) {
    if (err instanceof rules.PackageError) {
      if (err.code === 'NOT_ON_SALE') return res.redirect('/package-requests?success=ended');
      return res.status(err.status).send(err.message);
    }
    console.error('Approve request error (admin panel):', err);
    res.status(500).send('Something went wrong approving this request.');
  }
});

router.post('/:id/decline', authenticate, checkRole(['superadmin', 'admin']), async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE package_requests SET status = 'declined' WHERE id = $1 AND status = 'pending' RETURNING user_id`,
      [req.params.id]
    );
    if (result.rows.length > 0) {
      sendPushToUser(result.rows[0].user_id, {
        title: 'Package request update',
        body: 'Your package request could not be confirmed. Please contact the front desk.',
        data: { type: 'package_request' },
      }).catch((e) => console.error('Push error:', e));
    }
    res.redirect('/package-requests?success=declined');
  } catch (err) {
    console.error('Decline request error (admin panel):', err);
    res.status(500).send('Something went wrong declining this request.');
  }
});

module.exports = router;
