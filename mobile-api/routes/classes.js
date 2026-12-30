const express = require('express');
const router = express.Router();
const moment = require('moment');
const pool = require('../../db');
const { authenticateMobile } = require('../middleware/mobileAuth');
const { usableSubscriptions, pickSubscription, CLASS_CATEGORIES, CAIRO_TODAY } = require('../services/packageRules');
const { decorateClasses } = require('../services/content');
const { cairoNow, classStartsAt } = require('../services/bookedClass');
const { publishCheckin } = require('../services/checkinEvents');

const CANCEL_CUTOFF_HOURS = 2; // refund only if cancelled this many hours before class start
const memberName = (req) => `${req.mobileUser.firstName || ''} ${req.mobileUser.lastName || ''}`.trim();
// A class can start or stop on a date (new schedules, Ramadan times). Dates are 'YYYY-MM-DD' text, both included.
const runsOn = (cls, date) => (!cls.active_from || date >= cls.active_from) && (!cls.active_until || date <= cls.active_until);
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// GET /api/mobile/classes?branch=CFC&days=7
// Expands the recurring weekly schedule into concrete dated, bookable instances.
router.get('/', authenticateMobile, async (req, res) => {
  const { branch } = req.query;
  const days = Math.min(parseInt(req.query.days, 10) || 7, 14);

  try {
    let query = `
      SELECT cs.class_id, cs.class_name, cs.branch_name, cs.day_of_week, cs.start_time, cs.end_time, cs.capacity,
             cs.active_from::text AS active_from, cs.active_until::text AS active_until,
             COALESCE(
               json_agg(
                 json_build_object('firstName', c.first_name, 'lastName', c.last_name)
                 ORDER BY c.first_name
               ) FILTER (WHERE c.coach_id IS NOT NULL AND c.active = TRUE),
               '[]'
             ) AS coaches
      FROM classes_schedule cs
      LEFT JOIN class_coaches cc ON cc.class_id = cs.class_id
      LEFT JOIN coaches c ON c.coach_id = cc.coach_id
      WHERE 1=1`;
    const params = [];
    if (branch) {
      params.push(branch);
      query += ` AND cs.branch_name = $${params.length}`;
    }
    query += ' GROUP BY cs.class_id';
    const scheduleResult = await pool.query(query, params);

    // Build the list of concrete dates (today .. today+days) we're expanding into
    const dates = [];
    for (let i = 0; i < days; i++) {
      dates.push(cairoNow().add(i, 'days'));
    }

    // Get this user's own upcoming bookings so we can flag `isBookedByMe`
    const myBookings = await pool.query(
      `SELECT class_id, class_date FROM class_bookings WHERE user_id = $1 AND status IN ('booked', 'attended') AND class_date >= ${CAIRO_TODAY}`,
      [req.mobileUser.id]
    );
    const myBookingSet = new Set(myBookings.rows.map((b) => `${b.class_id}_${moment(b.class_date).format('YYYY-MM-DD')}`));

    // Get booked counts for every (class_id, date) in range in one query
    const countsResult = await pool.query(
      `SELECT class_id, class_date, COUNT(*) AS booked_count
       FROM class_bookings
       WHERE status IN ('booked', 'attended') AND class_date BETWEEN ${CAIRO_TODAY} AND ${CAIRO_TODAY} + $1::int
       GROUP BY class_id, class_date`,
      [days]
    );
    const countMap = new Map(
      countsResult.rows.map((r) => [`${r.class_id}_${moment(r.class_date).format('YYYY-MM-DD')}`, parseInt(r.booked_count, 10)])
    );

    const instances = [];
    for (const cls of scheduleResult.rows) {
      for (const date of dates) {
        if (DAY_NAMES[date.day()] !== cls.day_of_week) continue;
        if (!runsOn(cls, date.format('YYYY-MM-DD'))) continue;

        // Skip class instances that have already started today
        const classStart = classStartsAt(date.format('YYYY-MM-DD'), cls.start_time);
        if (classStart.isBefore(moment())) continue;

        const key = `${cls.class_id}_${date.format('YYYY-MM-DD')}`;
        const bookedCount = countMap.get(key) || 0;

        instances.push({
          classId: cls.class_id,
          className: cls.class_name,
          branchName: cls.branch_name,
          date: date.format('YYYY-MM-DD'),
          dayOfWeek: cls.day_of_week,
          startTime: cls.start_time,
          endTime: cls.end_time,
          coaches: cls.coaches, // array of { firstName, lastName }
          coachName: cls.coaches.map((c) => `${c.firstName} ${c.lastName}`).join(', ') || 'TBA',
          capacity: cls.capacity,
          bookedCount,
          spotsLeft: cls.capacity != null ? Math.max(cls.capacity - bookedCount, 0) : null,
          isFull: cls.capacity != null && bookedCount >= cls.capacity,
          isBookedByMe: myBookingSet.has(key),
        });
      }
    }

    instances.sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime));
    res.json({ classes: await decorateClasses(req, instances) });
  } catch (err) {
    console.error('Error listing classes:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/mobile/classes/:classId/book
// Body: { classDate: 'YYYY-MM-DD', canChoose?, subscriptionId? }
// canChoose: this app version can ask the member which package to use.
router.post('/:classId/book', authenticateMobile, async (req, res) => {
  const { classId } = req.params;
  const { classDate } = req.body;
  if (!classDate) return res.status(400).json({ error: 'classDate is required' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // One booking at a time per member, so two quick taps can't book overlapping classes.
    await client.query('SELECT pg_advisory_xact_lock($1)', [req.mobileUser.id]);

    const clsResult = await client.query('SELECT *, active_from::text AS active_from, active_until::text AS active_until FROM classes_schedule WHERE class_id = $1 FOR UPDATE', [classId]);
    if (clsResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Class not found' });
    }
    const cls = clsResult.rows[0];

    const requestedDay = DAY_NAMES[moment(classDate, 'YYYY-MM-DD').day()];
    if (requestedDay !== cls.day_of_week) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'That date does not match this class\'s weekly schedule' });
    }

    if (!runsOn(cls, moment(classDate, 'YYYY-MM-DD').format('YYYY-MM-DD'))) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This class is not on the schedule for that date. Refresh to see the current classes.' });
    }

    const classStart = classStartsAt(classDate, cls.start_time);
    if (!classStart.isAfter(moment())) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This class has already started or passed' });
    }

    // Nobody can be in two classes at once (back to back is fine).
    const clash = await client.query(
      `SELECT s.class_name, s.start_time FROM class_bookings b JOIN classes_schedule s ON s.class_id = b.class_id
       WHERE b.user_id = $1 AND b.class_date = $2 AND b.class_id <> $3 AND b.status IN ('booked', 'attended')
         AND s.start_time < $5::time AND s.end_time > $4::time
       ORDER BY s.start_time LIMIT 1`,
      [req.mobileUser.id, classDate, classId, cls.start_time, cls.end_time]
    );
    if (clash.rows.length > 0) {
      await client.query('ROLLBACK');
      const other = clash.rows[0];
      return res.status(409).json({
        error: `You already booked ${other.class_name} at ${classStartsAt(classDate, other.start_time).format('h:mm A')}, which is at the same time. Cancel it first to book this class. No session was used.`,
        code: 'SAME_TIME_BOOKING',
      });
    }

    // Capacity check (the class row is locked above, so two people can't take the last place)
    if (cls.capacity != null) {
      const countResult = await client.query(
        `SELECT COUNT(*) FROM class_bookings WHERE class_id = $1 AND class_date = $2 AND status IN ('booked', 'attended')`,
        [classId, classDate]
      );
      if (parseInt(countResult.rows[0].count, 10) >= cls.capacity) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'This class is full', code: 'CLASS_FULL' });
      }
    }

    // Only class packages can book classes: PT and online packages are never used here.
    // With more than one, the member chooses which to use.
    const subs = await usableSubscriptions(client, {
      userId: req.mobileUser.id, branchName: cls.branch_name, categories: CLASS_CATEGORIES, onDate: classDate,
    });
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
      const activeToday = await usableSubscriptions(client, {
        userId: req.mobileUser.id, branchName: cls.branch_name, categories: CLASS_CATEGORIES,
      });
      await client.query('ROLLBACK');
      const lastDay = activeToday.length ? moment(activeToday[activeToday.length - 1].end_date) : null;
      if (lastDay && lastDay.isBefore(classDate, 'day')) {
        return res.status(403).json({
          error: `Your package ends on ${lastDay.format('D MMM YYYY')}, before this class. Renew it to book this date.`,
          code: 'PACKAGE_ENDS_BEFORE_CLASS',
        });
      }
      return res.status(403).json({
        error: `You don't have an active class package with sessions left for ${cls.branch_name}. Personal Training and online packages can't be used to book classes.`,
        code: 'NO_ACTIVE_PACKAGE',
      });
    }
    const { sub } = picked;

    await client.query('UPDATE user_subscriptions SET sessions_left = sessions_left - 1 WHERE subscription_id = $1', [
      sub.subscription_id,
    ]);

    const bookingResult = await client.query(
      `INSERT INTO class_bookings (user_id, class_id, subscription_id, class_date, status)
       VALUES ($1, $2, $3, $4, 'booked')
       -- booking again after cancelling the same class
       ON CONFLICT (user_id, class_id, class_date) DO UPDATE
         SET status = 'booked', subscription_id = EXCLUDED.subscription_id, booked_at = NOW(), cancelled_at = NULL
         WHERE class_bookings.status = 'cancelled'
       RETURNING id`,
      [req.mobileUser.id, classId, sub.subscription_id, classDate]
    );
    if (bookingResult.rows.length === 0) {
      await client.query('ROLLBACK'); // also puts the session back
      return res.status(409).json({ error: 'You already booked this class', code: 'ALREADY_BOOKED' });
    }

    await publishCheckin({
      status: 'booked', userId: req.mobileUser.id, name: memberName(req), branchName: cls.branch_name,
      packageName: sub.name, sessionsLeft: sub.sessions_left - 1, className: cls.class_name, when: classStart.format('ddd D MMM, h:mm A'),
    }, client);
    await client.query('COMMIT');
    res.status(201).json({
      bookingId: bookingResult.rows[0].id,
      sessionsLeft: sub.sessions_left - 1,
      packageName: sub.name,
      message: `${cls.class_name}, ${classStart.format('ddd D MMM [at] h:mm A')}. Your session is deducted, so there's no need to scan: just come in.`,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      return res.status(409).json({ error: 'You already booked this class', code: 'ALREADY_BOOKED' });
    }
    console.error('Booking error:', err);
    res.status(500).json({ error: 'Internal server error' });
  } finally {
    client.release();
  }
});

// GET /api/mobile/classes/mine?scope=upcoming|past
router.get('/mine', authenticateMobile, async (req, res) => {
  const scope = req.query.scope === 'past' ? 'past' : 'upcoming';
  try {
    const query = `
      SELECT cb.id, cb.class_date, cb.status, cb.booked_at, cb.cancelled_at,
             cs.class_name, cs.branch_name, cs.start_time, cs.end_time,
             COALESCE(
               json_agg(
                 json_build_object('firstName', c.first_name, 'lastName', c.last_name)
                 ORDER BY c.first_name
               ) FILTER (WHERE c.coach_id IS NOT NULL),
               '[]'
             ) AS coaches
      FROM class_bookings cb
      JOIN classes_schedule cs ON cs.class_id = cb.class_id
      LEFT JOIN class_coaches cc ON cc.class_id = cs.class_id
      LEFT JOIN coaches c ON c.coach_id = cc.coach_id
      WHERE cb.user_id = $1 AND cb.class_date ${scope === 'upcoming' ? '>=' : '<'} ${CAIRO_TODAY}
      GROUP BY cb.id, cs.class_name, cs.branch_name, cs.start_time, cs.end_time
      ORDER BY cb.class_date ${scope === 'upcoming' ? 'ASC' : 'DESC'}, cs.start_time ASC
      LIMIT 50`;
    const result = await pool.query(query, [req.mobileUser.id]);
    const bookings = result.rows.map((b) => ({
      ...b,
      coach_name: b.coaches.map((c) => `${c.firstName} ${c.lastName}`).join(', ') || 'TBA',
    }));
    res.json({ bookings });
  } catch (err) {
    console.error('Error fetching bookings:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/mobile/classes/bookings/:bookingId/cancel
router.post('/bookings/:bookingId/cancel', authenticateMobile, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const bookingResult = await client.query(
      `SELECT cb.*, cs.start_time, cs.class_name, cs.branch_name
       FROM class_bookings cb JOIN classes_schedule cs ON cs.class_id = cb.class_id
       WHERE cb.id = $1 AND cb.user_id = $2 FOR UPDATE`,
      [req.params.bookingId, req.mobileUser.id]
    );
    if (bookingResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Booking not found' });
    }
    const booking = bookingResult.rows[0];
    if (booking.status !== 'booked') {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: booking.status === 'attended' ? "This class already counts as attended, so it can't be cancelled." : 'This booking is already cancelled',
      });
    }

    const classStart = classStartsAt(moment(booking.class_date).format('YYYY-MM-DD'), booking.start_time);
    if (!classStart.isAfter(moment())) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: "This class has already started, so it can't be cancelled." });
    }
    const hoursUntilClass = classStart.diff(moment(), 'hours', true);
    const refund = hoursUntilClass >= CANCEL_CUTOFF_HOURS;

    if (refund) {
      await client.query('UPDATE user_subscriptions SET sessions_left = sessions_left + 1 WHERE subscription_id = $1', [
        booking.subscription_id,
      ]);
    }

    await client.query(`UPDATE class_bookings SET status = 'cancelled', cancelled_at = NOW() WHERE id = $1`, [booking.id]);
    await publishCheckin({
      status: 'booking_cancelled', userId: req.mobileUser.id, name: memberName(req), branchName: booking.branch_name,
      className: booking.class_name, when: classStart.format('ddd D MMM, h:mm A'), refunded: refund,
    }, client);
    await client.query('COMMIT');

    res.json({
      success: true,
      refunded: refund,
      message: refund
        ? `Cancelled. Your session for ${booking.class_name} was refunded.`
        : `Cancelled. This was inside the ${CANCEL_CUTOFF_HOURS}-hour window, so the session was not refunded.`,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Cancel booking error:', err);
    res.status(500).json({ error: 'Internal server error' });
  } finally {
    client.release();
  }
});

// PUT /api/mobile/classes/:classId/capacity — staff only
router.put('/:classId/capacity', authenticateMobile, async (req, res) => {
  if (!['admin', 'superadmin'].includes(req.mobileUser.role)) {
    return res.status(403).json({ error: 'Not authorized' });
  }
  const { capacity } = req.body;
  try {
    await pool.query('UPDATE classes_schedule SET capacity = $1, updated_at = NOW() WHERE class_id = $2', [
      capacity === null ? null : parseInt(capacity, 10),
      req.params.classId,
    ]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
