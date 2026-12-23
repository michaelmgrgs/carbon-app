const express = require('express');
const router = express.Router();
const pool = require('../../db');
const moment = require('moment-timezone');
const { recordStartedBookings } = require('../../mobile-api/services/bookedClass');
const { authenticate, checkRole } = require('../authMiddleware/authMiddleware');


router.get('/:branchName', authenticate, checkRole(['superadmin', 'admin']),  async (req, res) => {
    try {
        let branchName = req.params.branchName;
        const loggedInUser = req.session.user;
        const branch = req.query.branch;
  
      res.render('attendance/attendanceDetailsView', {branchName, loggedInUser, attendanceDetails: []});
    } catch (error) {
      console.error('Error rendering dashboard:', error);
      res.status(500).send('Internal Server Error');
    }
});

// Function to fetch attendance details by branch and date
async function getAttendanceDetailsByBranchAndDate(branch, date) {
    try {
        let query = `
            SELECT
                A.attendance_id,
                A.user_id,
                COALESCE(NULLIF(TRIM(CONCAT(M.first_name, ' ', M.last_name)), ''), U.user_name) AS user_name,
                A.package_id,
                P.name AS package_name,
                A.branch_name,
                A.timestamp,
                A.class_name
            FROM
                attendance A
            INNER JOIN
                users M ON A.user_id = M.id
            -- One row per check-in: a member's older packages can hold an older name.
            INNER JOIN LATERAL (
                SELECT user_name FROM user_subscriptions
                WHERE user_id = A.user_id ORDER BY subscription_id DESC LIMIT 1
            ) U ON TRUE
            INNER JOIN
                gym_packages P ON A.package_id = P.package_id
            WHERE
                ($1 = 'all' OR A.branch_name = $1)`;

        const values = [branch];

        if (date) {
            query += ` AND DATE(A.timestamp) = $${values.length + 1}`;
            const formattedDate = moment(date, 'DD-MM-YYYY').format('YYYY-MM-DD');
            values.push(formattedDate);
        }

        query += `
            ORDER BY
                A.timestamp DESC;`;

        // Log the query and values for debugging
        // console.log('Executing query:', query);
        // console.log('With values:', values);

        const result = await pool.query(query, values);

        // Format the timestamp in the result before returning
        const formattedResult = result.rows.map(row => ({
            ...row,
            timestamp: moment(row.timestamp).tz('Africa/Cairo').format('DD-MM-YYYY, h:mma')
        }));

        return formattedResult;
    } catch (error) {
        console.error('Error fetching attendance details:', error);
        throw error;
    }
}

router.get('/:branch/attendanceDetails', authenticate, checkRole(['superadmin', 'admin']), async (req, res) => {
    const branch = req.query.branch; // Retrieve branch from URL parameter
    const date = req.query.date; // Retrieve date from query parameter

    try {
        // Booked members don't scan: save their started classes first so they show here.
        await recordStartedBookings().catch((err) => console.error('Saving booked classes failed:', err));
        const attendanceDetails = await getAttendanceDetailsByBranchAndDate(branch, date);
        res.json(attendanceDetails);
    } catch (error) {
        res.status(500).json({ error: 'Internal Server Error' });
    }
});


// Function to get all branches
async function getAvailableBranches(branch) {
    const query = `
    SELECT branch_name FROM branches;
    `;

    const result = await pool.query(query);
    return result.rows;
}

// Express route for fetching all branches
router.get('/:branch/availableBranches', authenticate, checkRole(['superadmin', 'admin']), async (req, res) => {
    const branch = req.params.branch || 'all';

    try {
        const availableBranches = await getAvailableBranches(branch);
        res.json(availableBranches);
    } catch (error) {
        console.error('Error fetching total income data:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

// Delete attendance record
router.delete('/delete/:attendanceId', authenticate, checkRole(['superadmin', 'admin']), async (req, res) => {
    try {
        const { attendanceId } = req.params;

        const deleteQuery = `
            DELETE FROM attendance
            WHERE attendance_id = $1
        `;

        await pool.query(deleteQuery, [attendanceId]);

        res.json({ success: true, message: 'Attendance record deleted successfully' });
    } catch (error) {
        console.error('Error deleting attendance record:', error);
        res.status(500).json({ success: false, message: 'Internal Server Error' });
    }
});


module.exports = router;
