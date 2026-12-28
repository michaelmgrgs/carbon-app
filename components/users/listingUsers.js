const express = require('express');
const router = express.Router();
const pool = require('../../db');
const moment = require('moment');
const { authenticate, checkRole } = require('../authMiddleware/authMiddleware');



// User Listing Route
router.get('/:branchName', authenticate, checkRole(['superadmin' , 'admin', 'sales']), async (req, res) => {
    try {
        let branchName = req.params.branchName || 'defaultBranch'; // Use a default branch if not provided

        // Fetch all users from the database
        const query = 'SELECT * FROM users ORDER BY id ASC';
        const result = await pool.query(query);
        const users = result.rows;

        const loggedInUser = req.session.user;

        // Render the user listing view
        res.render('users/listingUsersView', { users, loggedInUser, branchName });
    } catch (error) {
        console.error('Error fetching users for listing:', error);
        res.status(500).send('Internal Server Error');
    }
});



router.get('/view/:userId/:branchName', authenticate, checkRole(['superadmin' , 'admin', 'sales']), async (req, res) => {
    try {
        let branchName = req.params.branchName || 'defaultBranch'; // Use a default branch if not provided
        const userId = req.params.userId;
        const loggedInUser = req.session.user;

        // Fetch user details from the database based on the user ID
        const userQuery = 'SELECT * FROM users WHERE id = $1';
        const userResult = await pool.query(userQuery, [userId]);

        if (userResult.rows.length === 0) {
            // User not found
            res.status(404).send('User not found');
            return;
        }

        const user = userResult.rows[0];

        // Format dates
        user.date_of_birth = moment(user.date_of_birth).format('DD-MM-YYYY'); // Format date of birth
        // Add formatting for other dates if needed

        // Fetch active packages
        const activePackagesQuery = `
            SELECT gp.*, us.*
            FROM gym_packages gp
            JOIN user_subscriptions us ON gp.package_id = us.package_id
            WHERE us.user_id = $1 AND us.end_date >= CURRENT_DATE
        `;
        const activePackagesResult = await pool.query(activePackagesQuery, [userId]);
        user.activePackages = activePackagesResult.rows;

        // Fetch package history
        const packageHistoryQuery = 'SELECT gp.*, us.* FROM gym_packages gp JOIN user_subscriptions us ON gp.package_id = us.package_id WHERE user_id = $1';
        const packageHistoryResult = await pool.query(packageHistoryQuery, [userId]);
        user.packageHistory = packageHistoryResult.rows;
        // console.log('Package History:', user.packageHistory);

        // Render the view page with user details
        res.render('users/viewUserView', { user, moment: moment, loggedInUser, branchName });
    } catch (error) {
        console.error('Error fetching user details:', error);
        res.status(500).send('Internal Server Error');
    }
});


// User Edit Route
router.get('/edit/:userId/:branchName', authenticate, checkRole(['superadmin' , 'admin', 'sales']), async (req, res) => {
    try {
        let branchName = req.params.branchName || 'defaultBranch'; // Use a default branch if not provided
        const userId = req.params.userId;
        const loggedInUser = req.session.user;

        // Fetch user details from the database based on the user ID
        const userQuery = 'SELECT * FROM users WHERE id = $1';
        const userResult = await pool.query(userQuery, [userId]);

        if (userResult.rows.length === 0) {
            // User not found
            res.status(404).send('User not found');
            return;
        }

        const user = userResult.rows[0];

        // Format dates
        user.date_of_birth = user.date_of_birth ? moment(user.date_of_birth).format('DD-MM-YYYY') : ''; // optional in the app's sign-up
        // Add formatting for other dates if needed

        // Render the edit page with user details
        res.render('users/editUserView', { user, loggedInUser, branchName, errorMessage: null });
    } catch (error) {
        console.error('Error fetching user details for edit:', error);
        res.status(500).send('Internal Server Error');
    }
});


// User Update Route
router.post('/update/:userId/:branchName', authenticate, checkRole(['superadmin', 'admin', 'sales']), async (req, res) => {
    try {
        let branchName = req.params.branchName || 'defaultBranch'; // Use a default branch if not provided
        const userId = req.params.userId;

        // Retrieve updated user details from the form submission
        const { first_name, last_name, phone_number, date_of_birth, gender, residential_area } = req.body;
        let email = String(req.body.email || '').trim();

        // Show the form again, with what was typed and the reason it wasn't saved
        const showError = (errorMessage) => res.status(400).render('users/editUserView', {
            user: { id: userId, first_name, last_name, phone_number, email, date_of_birth, gender, residential_area },
            loggedInUser: req.session.user, branchName, errorMessage,
        });

        const current = await pool.query('SELECT email FROM users WHERE id = $1', [userId]);
        if (current.rows.length === 0) return res.status(404).send('User not found');

        // Date of birth is optional: members who sign up in the app may not have one
        let formattedDateOfBirth = null;
        if (String(date_of_birth || '').trim()) {
            const parsed = moment(date_of_birth, 'DD-MM-YYYY');
            if (!parsed.isValid()) return showError('Not saved: the date of birth is not a valid date. Use day-month-year, or leave it empty.');
            formattedDateOfBirth = parsed.format('YYYY-MM-DD');
        }

        if (!email) return showError('Not saved: the email is empty.');
        if (email.toLowerCase() === current.rows[0].email.toLowerCase()) {
            email = current.rows[0].email; // not changed
        } else {
            email = email.toLowerCase();
            const taken = await pool.query('SELECT id, first_name, last_name FROM users WHERE LOWER(email) = $1 AND id <> $2 LIMIT 1', [email, userId]);
            if (taken.rows.length > 0) {
                const other = taken.rows[0];
                return showError(`Not saved: this email already belongs to another account, ${other.first_name.trim()} ${other.last_name.trim()} (ID ${other.id}).`);
            }
        }

        // Update user details in the database
        const updateQuery = `
            UPDATE users
            SET first_name = $2, last_name = $3, phone_number = $4, email = $5, date_of_birth = $6, gender = $7, residential_area = $8
            WHERE id = $1
        `;
        await pool.query(updateQuery, [userId, first_name, last_name, phone_number, email, formattedDateOfBirth, gender || '', residential_area]);

        // Redirect to the user details page after updating
        res.redirect(`/users/listing/view/${userId}/${branchName}?branch=${branchName}`);
    } catch (error) {
        console.error('Error updating user details:', error);
        res.status(500).send('Internal Server Error');
    }
});

// User Delete Route
router.delete('/delete/:userId', authenticate, checkRole(['superadmin']), async (req, res) => {
    console.log('Delete Function');
    const userId = req.params.userId;

    try {
        // Perform the deletion logic in the database
        const deleteQuery = 'DELETE FROM users WHERE id = $1';
        await pool.query(deleteQuery, [userId]);

        res.json({ success: true, message: 'User deleted successfully!' });
    } catch (error) {
        console.error('Error deleting user:', error);
        res.status(500).json({ success: false, message: 'Internal Server Error' });
    }
});


// Delete package
router.delete('/delete/:userId/:subscriptionId', authenticate, checkRole(['superadmin', 'admin']), async (req, res) => {
    try {
        const userId = req.params.userId;
        const subscriptionId = req.params.subscriptionId;

        // Delete the subscription from the database
        const deleteQuery = `
            DELETE FROM user_subscriptions 
            WHERE subscription_id = $1 AND user_id = $2
        `;
        await pool.query(deleteQuery, [subscriptionId, userId]);

        res.status(200).send('Subscription deleted successfully');
    } catch (error) {
        console.error('Error deleting subscription:', error);
        res.status(500).send('Internal server error');
    }
});


module.exports = router;