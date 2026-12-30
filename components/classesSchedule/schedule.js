const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { authenticate, checkRole } = require('../authMiddleware/authMiddleware');

/* ======================================================
   HELPERS
====================================================== */

const CAIRO_TODAY = "(NOW() AT TIME ZONE 'Africa/Cairo')::date";

// Places and first/last day from the form. Empty = no limit. Returns { error } if they make no sense.
function parseLimits(body) {
    const date = (v) => (v ? String(v) : null);
    const limits = { capacity: null, from: date(body.active_from), until: date(body.active_until) };
    if (body.capacity !== undefined && body.capacity !== null && String(body.capacity).trim() !== '') {
        limits.capacity = Number(body.capacity);
        if (!Number.isInteger(limits.capacity) || limits.capacity < 1) return { error: 'Places must be a number, 1 or more. Leave it empty for no limit.' };
    }
    for (const d of [limits.from, limits.until]) {
        if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return { error: 'Enter a valid first and last day.' };
    }
    if (limits.from && limits.until && limits.until < limits.from) return { error: 'The last day is before the first day.' };
    return limits;
}

async function getAllBranches() {
    const branchesQuery = `SELECT branch_name FROM branches ORDER BY branch_name`;
    const branchesResult = await pool.query(branchesQuery);
    return branchesResult.rows;
}

// Returns classes for a branch, each with a `coaches` array (all assigned
// coaches) instead of a single coach — built via class_coaches.
async function getAllClasses(branchName) {
    const query = `
        SELECT cs.class_id,
               cs.class_name,
               cs.coach_id,
               cs.branch_name,
               cs.day_of_week,
               cs.start_time,
               cs.end_time,
               cs.capacity,
               cs.active_from::text AS active_from,
               cs.active_until::text AS active_until,
               COALESCE(
                 json_agg(
                   json_build_object('coach_id', c.coach_id, 'first_name', c.first_name, 'last_name', c.last_name)
                   ORDER BY c.first_name
                 ) FILTER (WHERE c.coach_id IS NOT NULL),
                 '[]'
               ) AS coaches
        FROM classes_schedule cs
        LEFT JOIN class_coaches cc ON cc.class_id = cs.class_id
        LEFT JOIN coaches c ON c.coach_id = cc.coach_id
        WHERE cs.branch_name = $1
          AND (cs.active_until IS NULL OR cs.active_until >= ${CAIRO_TODAY}) -- ended classes stay saved, just not listed
        GROUP BY cs.class_id
        ORDER BY
          CASE cs.day_of_week
            WHEN 'Sunday' THEN 1
            WHEN 'Monday' THEN 2
            WHEN 'Tuesday' THEN 3
            WHEN 'Wednesday' THEN 4
            WHEN 'Thursday' THEN 5
            WHEN 'Friday' THEN 6
            WHEN 'Saturday' THEN 7
          END,
          cs.start_time
    `;
    return (await pool.query(query, [branchName])).rows;
}

async function getAllCoaches() {
    return (await pool.query(`
        SELECT coach_id, first_name, last_name
        FROM coaches
        WHERE active = true
        ORDER BY first_name
    `)).rows;
}

// Normalizes the incoming coach_ids field — the form can send it as a single
// value (one checkbox checked) or an array (multiple checked).
function parseCoachIds(body) {
    let raw = body.coach_ids;
    if (raw === undefined || raw === null) {
        // Fallback for older single-select forms still sending `coach_id`
        raw = body.coach_id;
    }
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) raw = [raw];
    return raw.map((id) => parseInt(id, 10)).filter((id) => !isNaN(id));
}

/* ======================================================
   VIEW
====================================================== */
router.get('/:branchName', authenticate, checkRole(['superadmin','admin','coach']), async (req, res) => {
    const branchName = req.params.branchName;

    res.render('classesSchedule/scheduleView', {
        classes: await getAllClasses(branchName),
        branches: await getAllBranches(),
        coaches: await getAllCoaches(),
        loggedInUser: req.session.user,
        branchName
    });
});

/* ======================================================
   CREATE CLASS
====================================================== */
router.post('/:branchName', authenticate, checkRole(['superadmin','admin','coach']), async (req, res) => {
    const client = await pool.connect();
    try {
        const branchName = req.params.branchName;
        const { class_name, day_of_week, start_time, end_time } = req.body;
        const coachIds = parseCoachIds(req.body);

        if (coachIds.length === 0) {
            return res.status(400).json({ success: false, message: 'Select at least one coach' });
        }
        const limits = parseLimits(req.body);
        if (limits.error) return res.status(400).json({ success: false, message: limits.error });

        await client.query('BEGIN');

        // classes_schedule.coach_id stays populated with the first selected
        // coach as the "primary" coach — this keeps existing payment/payroll
        // logic elsewhere in the app working unchanged.
        const insertResult = await client.query(`
            INSERT INTO classes_schedule
            (class_name, coach_id, branch_name, day_of_week, start_time, end_time, capacity, active_from, active_until)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
            RETURNING class_id
        `, [class_name.trim(), coachIds[0], branchName, day_of_week, start_time, end_time, limits.capacity, limits.from, limits.until]);

        const classId = insertResult.rows[0].class_id;

        for (const coachId of coachIds) {
            await client.query(
                `INSERT INTO class_coaches (class_id, coach_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
                [classId, coachId]
            );
        }

        await client.query('COMMIT');
        res.json({ success: true });
    } catch (err) {
        await client.query('ROLLBACK');
        console.error(err);
        res.status(500).json({ success: false });
    } finally {
        client.release();
    }
});

/* ======================================================
   UPDATE CLASS
====================================================== */
router.put('/:branchName/:id', authenticate, checkRole(['superadmin','admin','coach']), async (req, res) => {
    const client = await pool.connect();
    try {
        const { class_name, day_of_week, start_time, end_time } = req.body;
        const coachIds = parseCoachIds(req.body);

        if (coachIds.length === 0) {
            return res.status(400).json({ success: false, message: 'Select at least one coach' });
        }
        const limits = parseLimits(req.body);
        if (limits.error) return res.status(400).json({ success: false, message: limits.error });

        await client.query('BEGIN');

        await client.query(`
            UPDATE classes_schedule
            SET class_name=$1,
                coach_id=$2,
                day_of_week=$3,
                start_time=$4,
                end_time=$5,
                capacity=$7,
                active_from=$8,
                active_until=$9,
                updated_at=CURRENT_TIMESTAMP
            WHERE class_id=$6
        `, [class_name.trim(), coachIds[0], day_of_week, start_time, end_time, req.params.id, limits.capacity, limits.from, limits.until]);

        // Simplest correct approach for a small join table: wipe and re-insert
        // the coach set for this class rather than diffing old vs new.
        await client.query(`DELETE FROM class_coaches WHERE class_id = $1`, [req.params.id]);
        for (const coachId of coachIds) {
            await client.query(
                `INSERT INTO class_coaches (class_id, coach_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
                [req.params.id, coachId]
            );
        }

        await client.query('COMMIT');
        res.json({ success: true });
    } catch (err) {
        await client.query('ROLLBACK');
        console.error(err);
        res.status(500).json({ success: false });
    } finally {
        client.release();
    }
});

/* ======================================================
   DELETE CLASS
====================================================== */
router.delete('/:branchName/:id', authenticate, checkRole(['superadmin','admin','coach']), async (req, res) => {
    // Deleting a class also deletes its members' bookings, so a class anyone ever booked
    // is ended instead: today is its last day, and its bookings stay.
    try {
        const { rows } = await pool.query(
            `SELECT COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE status = 'booked' AND class_date > ${CAIRO_TODAY})::int AS upcoming
             FROM class_bookings WHERE class_id = $1`,
            [req.params.id]
        );
        if (rows[0].upcoming > 0) {
            return res.status(409).json({ success: false, message: `${rows[0].upcoming} upcoming booking(s) on this class. Cancel them first, or use Edit to set a later last day.` });
        }
        if (rows[0].total > 0) {
            await pool.query(
                `UPDATE classes_schedule SET active_until = ${CAIRO_TODAY}, updated_at = CURRENT_TIMESTAMP WHERE class_id = $1`,
                [req.params.id]
            );
            return res.json({ success: true, message: 'Members booked this class before, so it was ended, not deleted. Today is its last day and all bookings are kept.' });
        }
        await pool.query(`DELETE FROM classes_schedule WHERE class_id=$1`, [req.params.id]);
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false });
    }
});

module.exports = router;
