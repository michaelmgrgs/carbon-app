/**
 * Booking a class already used a session, so arriving for it must not use another.
 * Marks the member's booking for right now as attended and returns it, or null when
 * there is none (then the check-in uses a session as usual).
 *
 * "Right now" = from 90 minutes before the class until 1 hour after it ends, Cairo
 * time. Outside that, the visit is for something else (PT in the morning, a class at
 * night). startTime ('HH:mm') limits it to the class the front desk picked.
 */
async function attendBookedClass(db, { userId, branchName, startTime = null }) {
  const { rows } = await db.query(
    `UPDATE class_bookings cb SET status = 'attended'
     FROM classes_schedule cs, user_subscriptions us, gym_packages gp
     WHERE cb.id = (
         SELECT b.id FROM class_bookings b
         JOIN classes_schedule s ON s.class_id = b.class_id
         WHERE b.user_id = $1 AND s.branch_name = $2 AND b.status = 'booked'
           AND NOW() AT TIME ZONE 'Africa/Cairo'
               BETWEEN b.class_date + s.start_time - INTERVAL '90 minutes'
                   AND b.class_date + s.end_time + INTERVAL '1 hour'
           AND ($3::time IS NULL OR s.start_time = $3::time)
         ORDER BY s.start_time LIMIT 1 FOR UPDATE OF b)
       AND cb.status = 'booked'
       AND cs.class_id = cb.class_id
       AND us.subscription_id = cb.subscription_id AND gp.package_id = us.package_id
     RETURNING cb.id, cs.class_name, us.package_id, us.sessions_left, gp.name AS package_name`,
    [userId, branchName, startTime]
  );
  return rows[0] || null;
}

module.exports = { attendBookedClass };
