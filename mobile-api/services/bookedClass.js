const moment = require('moment-timezone');
const pool = require('../../db');

/**
 * A booking is the member's check-in: it already used the session, so they don't have
 * to scan. The front desk sees who booked (bookingsForDay), and when the class starts the
 * booking is saved as attendance (recordStartedBookings), whether or not they show up.
 *
 * A member who scans anyway, or is entered by the desk, is let in without using a
 * second session (attendBookedClass).
 *
 * Class times are Cairo times; the server and the database run on UTC.
 */
const TZ = 'Africa/Cairo';
const CAIRO_NOW = `(NOW() AT TIME ZONE '${TZ}')`;
const AFTER_CLASS = "INTERVAL '1 hour'"; // a late scan still counts for the class until then
// Bookings before this day were made when members still had to scan. They stay as they
// are, so past attendance reports don't change.
const COUNTS_FROM = '2026-12-22';

const cairoNow = () => moment().tz(TZ);
const classStartsAt = (date, startTime) => moment.tz(`${date} ${startTime}`, 'YYYY-MM-DD HH:mm:ss', TZ);

// Same format the front desk saves, e.g. "Box _ 07:00 PM - 08:00 PM": reports read it.
const CLASS_LABEL = "cs.class_name || ' _ ' || to_char(cs.start_time, 'HH12:MI AM') || ' - ' || to_char(cs.end_time, 'HH12:MI AM')";

/**
 * Marks the booking for right now as attended and returns it, or null when there is none
 * (then the check-in uses a session as usual). "Right now" = from 90 minutes before the
 * class until 1 hour after it ends; outside that, the visit is for something else (PT in
 * the morning, a class at night). startTime ('HH:mm') limits it to the class the desk picked.
 */
async function attendBookedClass(db, { userId, branchName, startTime = null }) {
  const { rows } = await db.query(
    `UPDATE class_bookings cb SET status = 'attended'
     FROM classes_schedule cs, user_subscriptions us, gym_packages gp
     WHERE cb.id = (
         SELECT b.id FROM class_bookings b
         JOIN classes_schedule s ON s.class_id = b.class_id
         WHERE b.user_id = $1 AND s.branch_name = $2 AND b.status = 'booked'
           AND ${CAIRO_NOW} BETWEEN b.class_date + s.start_time - INTERVAL '90 minutes'
                                AND b.class_date + s.end_time + ${AFTER_CLASS}
           AND ($3::time IS NULL OR s.start_time = $3::time)
         ORDER BY s.start_time LIMIT 1 FOR UPDATE OF b)
       AND cb.status = 'booked'
       AND cs.class_id = cb.class_id
       AND us.subscription_id = cb.subscription_id AND gp.package_id = us.package_id
     RETURNING cb.id, cs.class_name, cs.start_time, cs.end_time, ${CLASS_LABEL} AS class_label,
               us.package_id, us.sessions_left, gp.name AS package_name`,
    [userId, branchName, startTime]
  );
  if (rows[0]) return rows[0];

  // Class already started, so the booking is saved as attendance at the class start time.
  // The first scan or desk entry after that is the same visit: it only corrects the time
  // of that record. attendance_id tells the caller there is nothing left to insert.
  const late = await db.query(
    `UPDATE attendance a SET timestamp = NOW()
     FROM (
       SELECT att.attendance_id, s.class_name, s.start_time, s.end_time,
              us.package_id, us.sessions_left, gp.name AS package_name
       FROM class_bookings b
       JOIN classes_schedule s ON s.class_id = b.class_id
       JOIN user_subscriptions us ON us.subscription_id = b.subscription_id
       JOIN gym_packages gp ON gp.package_id = us.package_id
       JOIN attendance att ON att.user_id = b.user_id AND att.branch_name = s.branch_name
         AND att.class_start_time = s.start_time
         AND att.timestamp = (b.class_date + s.start_time) AT TIME ZONE '${TZ}' AT TIME ZONE 'UTC'
       WHERE b.user_id = $1 AND s.branch_name = $2 AND b.status = 'attended'
         AND ${CAIRO_NOW} BETWEEN b.class_date + s.start_time AND b.class_date + s.end_time + ${AFTER_CLASS}
         AND ($3::time IS NULL OR s.start_time = $3::time)
       ORDER BY s.start_time LIMIT 1
     ) v
     WHERE a.attendance_id = v.attendance_id
     RETURNING v.*, a.timestamp`,
    [userId, branchName, startTime]
  );
  return late.rows[0] || null;
}

/**
 * Saves booked classes that have started as attendance, dated at the class start. One statement,
 * and each booking changes status once, so running it twice or at the same time is safe.
 */
async function recordStartedBookings() {
  const { rowCount } = await pool.query(
    `WITH done AS (
       UPDATE class_bookings cb SET status = 'attended'
       FROM classes_schedule cs, user_subscriptions us
       WHERE cb.status = 'booked' AND cb.class_date >= '${COUNTS_FROM}'
         AND cb.class_date + cs.start_time <= ${CAIRO_NOW}
         AND cs.class_id = cb.class_id AND us.subscription_id = cb.subscription_id
       RETURNING cb.user_id, us.package_id, cs.branch_name, ${CLASS_LABEL} AS label, cs.start_time, cs.end_time,
                 (cb.class_date + cs.start_time) AT TIME ZONE '${TZ}' AT TIME ZONE 'UTC' AS started
     )
     INSERT INTO attendance (user_id, package_id, branch_name, class_name, class_start_time, class_end_time, timestamp)
     SELECT user_id, package_id, branch_name, label, start_time, end_time, started FROM done`
  );
  return rowCount;
}

// Who booked each class on a day (0 = today in Cairo, 1 = tomorrow), for the front desk.
async function bookingsForDay(branchName, dayOffset = 0) {
  const date = cairoNow().add(dayOffset, 'days').format('YYYY-MM-DD');
  const { rows } = await pool.query(
    `SELECT cs.class_id, cs.class_name, to_char(cs.start_time, 'HH12:MI AM') AS starts, to_char(cs.end_time, 'HH12:MI AM') AS ends,
            ($2::date + cs.end_time) < ${CAIRO_NOW} AS over,
            json_agg(json_build_object('userId', u.id, 'name', TRIM(CONCAT(u.first_name, ' ', u.last_name)), 'package', gp.name,
                                       'sessionsLeft', us.sessions_left, 'status', cb.status) ORDER BY u.first_name, u.last_name) AS members
     FROM class_bookings cb
     JOIN classes_schedule cs ON cs.class_id = cb.class_id
     JOIN users u ON u.id = cb.user_id
     JOIN user_subscriptions us ON us.subscription_id = cb.subscription_id
     JOIN gym_packages gp ON gp.package_id = us.package_id
     WHERE cs.branch_name = $1 AND cb.class_date = $2::date AND cb.status IN ('booked', 'attended')
     GROUP BY cs.class_id, cs.class_name, cs.start_time, cs.end_time
     ORDER BY cs.start_time, cs.class_name`,
    [branchName, date]
  );
  return { date, classes: rows };
}

module.exports = { CAIRO_NOW, cairoNow, classStartsAt, attendBookedClass, recordStartedBookings, bookingsForDay };
