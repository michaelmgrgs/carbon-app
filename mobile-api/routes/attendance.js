const express = require('express');
const router = express.Router();
const moment = require('moment');
const pool = require('../../db');
const { authenticateMobile } = require('../middleware/mobileAuth');
const { verifyDeskToken } = require('../services/deskQr');
const { publishCheckin } = require('../services/checkinEvents');
const { attendBookedClass } = require('../services/bookedClass');
const { usableSubscriptions, pickSubscription, CHECKIN_CATEGORIES } = require('../services/packageRules');

// A second scan at the same branch within this window is refused instead of
// using another session (members often do two classes back to back, so it's short).
const DUPLICATE_WINDOW_MINUTES = 30;
// Phones can send the same scan several times within a second or two. A repeat this
// soon after a successful check-in is the same visit: answer with success, use no
// session, and keep it out of the desk feed.
const REPEAT_SCAN_SECONDS = 120;

const cairoTime = (date) =>
  new Date(date).toLocaleTimeString('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit' });

// POST /api/mobile/attendance/check-in
// Body: { qrPayload, canChoose?, subscriptionId? }
// qrPayload: the raw string scanned from the branch's front-desk code.
// canChoose: this app version can ask the member which package to use.
router.post('/check-in', authenticateMobile, async (req, res) => {
  const { qrPayload } = req.body;
  if (!qrPayload) return res.status(400).json({ error: 'qrPayload is required' });

  let deskData;
  try {
    deskData = await verifyDeskToken(qrPayload);
  } catch (err) {
    return res.status(400).json({ error: 'This QR code is not valid anymore. Please scan the code at the front desk.' });
  }

  const { branchName } = deskData;
  const userId = req.mobileUser.id;
  const name = `${req.mobileUser.firstName || ''} ${req.mobileUser.lastName || ''}`.trim();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialize check-ins per member so two quick scans can't both get through.
    await client.query('SELECT pg_advisory_xact_lock($1)', [userId]);

    const recent = await client.query(
      `SELECT timestamp, package_id FROM attendance
       WHERE user_id = $1 AND branch_name = $2
         AND timestamp > NOW() - make_interval(mins => $3)
       ORDER BY timestamp DESC LIMIT 1`,
      [userId, branchName, DUPLICATE_WINDOW_MINUTES]
    );
    if (recent.rows.length > 0) {
      const last = recent.rows[0].timestamp;
      if (Date.now() - new Date(last).getTime() < REPEAT_SCAN_SECONDS * 1000) {
        const subs = await client.query(
          `SELECT sessions_left FROM user_subscriptions
           WHERE user_id = $1 AND branch_name = $2 AND end_date >= CURRENT_DATE
           ORDER BY (package_id = $3) DESC, end_date ASC LIMIT 1`,
          [userId, branchName, recent.rows[0].package_id]
        );
        await client.query('ROLLBACK');
        return res.json({
          success: true,
          alreadyCheckedIn: true,
          message: `You're already checked in at ${branchName} (${cairoTime(last)}).`,
          sessionsLeft: subs.rows[0] ? subs.rows[0].sessions_left : null,
          checkedInAt: last,
        });
      }
      await client.query('ROLLBACK');
      const nextAllowed = new Date(new Date(last).getTime() + DUPLICATE_WINDOW_MINUTES * 60 * 1000);
      publishCheckin({ status: 'duplicate', userId, name, branchName, lastCheckinAt: last });
      return res.status(409).json({
        error: `You already checked in at ${branchName} at ${cairoTime(last)}. No session was used. You can check in again after ${cairoTime(nextAllowed)}.`,
        code: 'ALREADY_CHECKED_IN',
      });
    }

    // Booked this class already? The booking used the session, so this scan is free.
    const booked = await attendBookedClass(client, { userId, branchName });
    if (booked) {
      const visit = booked.attendance_id ? { rows: [booked] } : await client.query(
        `INSERT INTO attendance (user_id, package_id, branch_name, class_name, class_start_time, class_end_time, timestamp)
         VALUES ($1, $2, $3, $4, $5, $6, NOW()) RETURNING attendance_id, timestamp`,
        [userId, booked.package_id, branchName, booked.class_label, booked.start_time, booked.end_time]
      );
      await publishCheckin({
        status: 'checked_in',
        userId,
        name,
        branchName,
        packageName: booked.package_name,
        sessionsLeft: booked.sessions_left,
        attendanceId: visit.rows[0].attendance_id,
      }, client);
      await client.query('COMMIT');
      return res.json({
        success: true,
        message: `Checked in for ${booked.class_name}! Your booking already used the session, so nothing more was deducted.`,
        sessionsLeft: booked.sessions_left,
        packageName: booked.package_name,
        checkedInAt: visit.rows[0].timestamp,
      });
    }

    // Every active package except Online Plan Only, which has no gym access. With more
    // than one, the member chooses which to use; nothing is deducted until they do.
    const subs = await usableSubscriptions(client, { userId, branchName, categories: CHECKIN_CATEGORIES });
    const picked = pickSubscription(subs, req.body);
    if (picked.choose) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'You have more than one package. Choose which one to use.',
        code: 'CHOOSE_PACKAGE',
        packages: picked.choose,
      });
    }

    if (picked.none) {
      await client.query('ROLLBACK');
      publishCheckin({ status: 'no_package', userId, name, branchName });
      return res.status(403).json({
        error: `You don't have an active package with sessions left for ${branchName}.`,
        code: 'NO_ACTIVE_PACKAGE',
      });
    }

    const { sub } = picked;
    const newSessionsLeft = sub.sessions_left - 1;

    await client.query('UPDATE user_subscriptions SET sessions_left = $1 WHERE subscription_id = $2', [
      newSessionsLeft,
      sub.subscription_id,
    ]);

    const attendanceInsert = await client.query(
      `INSERT INTO attendance (user_id, package_id, branch_name, timestamp)
       VALUES ($1, $2, $3, NOW()) RETURNING attendance_id, timestamp`,
      [userId, sub.package_id, branchName]
    );
    await publishCheckin({
      status: 'checked_in',
      userId,
      name,
      branchName,
      packageName: sub.name,
      sessionsLeft: newSessionsLeft,
      attendanceId: attendanceInsert.rows[0].attendance_id,
    }, client);
    await client.query('COMMIT');

    res.json({
      success: true,
      message: `Checked in at ${branchName}!`,
      sessionsLeft: newSessionsLeft,
      packageName: sub.name,
      checkedInAt: attendanceInsert.rows[0].timestamp,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Check-in error:', err);
    res.status(500).json({ error: 'Internal server error' });
  } finally {
    client.release();
  }
});

// GET /api/mobile/attendance/history
router.get('/history', authenticateMobile, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT a.attendance_id, a.branch_name, a.timestamp, gp.name AS package_name
       FROM attendance a
       LEFT JOIN gym_packages gp ON gp.package_id = a.package_id
       WHERE a.user_id = $1
       ORDER BY a.timestamp DESC
       LIMIT 100`,
      [req.mobileUser.id]
    );
    const history = result.rows.map((r) => ({ ...r, timestamp: moment(r.timestamp).format() }));
    res.json({ history });
  } catch (err) {
    console.error('Error fetching attendance history:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
