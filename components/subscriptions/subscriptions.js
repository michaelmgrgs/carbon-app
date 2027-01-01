const express = require('express');
const router = express.Router();
const pool = require('../../db');
const moment = require('moment');
const { authenticate, checkRole } = require('../authMiddleware/authMiddleware');
const rules = require('../../mobile-api/services/packageRules');
const { activeCoaches, assignCoach } = require('../coaches/ptService');


// Common function to fetch packages based on branch
async function getBranchPackages(branchName) {
    try {
        await rules.ready;
        const packagesQuery = `
            SELECT package_id, name, price, validity_period, session_count, category, people,
                   TO_CHAR(end_date - 1, 'YYYY-MM-DD') AS last_start
            FROM gym_packages
            WHERE branch_name = $1 AND ${rules.onSaleSql()}
            ORDER BY array_position(ARRAY['class','bundle','pt','online_facility','online_plan'], category), package_id`;
        const packagesResult = await pool.query(packagesQuery, [branchName]);
        return packagesResult.rows;
    } catch (error) {
        console.error('Error fetching branch packages:', error);
        throw error; // Rethrow the error to handle it at a higher level
    }
}

// Display the subscription form for a branch
router.get('/branch/:branchName', authenticate, checkRole(['superadmin', 'admin', 'sales']), async (req, res) => {
    try {
        let branchName = req.params.branchName || 'defaultBranch'; // Use a default branch if not provided
        let branchPackages;

        if (branchName === 'Sheraton' || branchName === 'CFC') {
            branchPackages = await getBranchPackages(branchName);

            if (branchPackages.length === 0) {
                // Handle the case when no packages are found for the specified branch
                res.status(404).send('No packages found for the branch');
                return;
            }
        } else {
            // Handle other branches or provide an error response
            res.status(404).send('Branch not found');
            return;
        }

        const loggedInUser = req.session.user;
        const validityPeriod = branchPackages[0].validity_period;
        const endDate = new Date();
        const endDateFormatted = endDate.toLocaleDateString('en-GB');

        res.render(`subscriptions/subscriptionsView`, { branchName, branchPackages, endDate, validityPeriod, endDateFormatted, loggedInUser, categories: rules.CATEGORIES, coaches: await activeCoaches() });
    } catch (error) {
        console.error(`Error fetching ${branchName} packages:`, error);
        res.status(500).send('Internal Server Error');
    }
});


// Handler for submitting the subscription form
router.post('/branch/:branchName', authenticate, checkRole(['superadmin', 'admin', 'sales']), async (req, res) => {
    const branchName = req.params.branchName;
    const loggedInUser = req.session.user;

    const show = async (status, messages) => {
        const branchPackages = await getBranchPackages(branchName);
        if (!branchPackages.length) return res.status(404).send(messages.errorMessage || 'No packages found for the branch');
        res.status(status).render('subscriptions/subscriptionsView', {
            branchName, branchPackages, loggedInUser, categories: rules.CATEGORIES, coaches: await activeCoaches(),
            successMessage: null, errorMessage: null, ...messages,
        });
    };

    const client = await pool.connect();
    try {
        const { userId, packageId, startDate, paymentMethod, discount, partnerUserId, ptCoachId } = req.body;

        const start = moment(startDate, 'DD-MM-YYYY', true);
        if (!start.isValid()) throw new rules.PackageError('Choose a start date.');
        if (!userId) throw new rules.PackageError('Choose the member from the list.');

        await client.query('BEGIN');
        const pkg = await rules.getPackageOnSale(packageId, client);
        if (pkg.branch_name !== branchName) throw new rules.PackageError('This package belongs to another branch.');
        // A package can't start after it stops being sold (no January starts at 2026 prices).
        if (pkg.end_date && !start.isBefore(moment(pkg.end_date), 'day')) {
            const last = moment(pkg.end_date).subtract(1, 'day').format('DD-MM-YYYY');
            throw new rules.PackageError(`"${pkg.name}" must start on or before ${last}. Not saved.`);
        }

        const { subscription } = await rules.createSubscriptions(client, {
            pkg, userId, partnerUserId, startDate: start.format('YYYY-MM-DD'), paymentMethod, discount: discount || 0,
        });
        let note = '';
        if (pkg.category === 'pt') {
            // Only the owner and the front desk choose PT coaches, not sales.
            const canAssign = ['superadmin', 'admin'].includes(loggedInUser.role);
            const coachId = (canAssign && parseInt(ptCoachId, 10)) || null;
            const problem = coachId && await assignCoach(client, {
                subscriptionId: subscription.subscription_id, branchName, coachId, staffId: loggedInUser.id,
            });
            if (problem) note = ` The coach was not saved: ${problem}`;
            else if (!coachId) note = canAssign ? ' No coach yet: choose one in PT Clients.' : ' The front desk will choose the coach.';
        }
        await client.query('COMMIT');
        await show(200, { successMessage: `Package assigned successfully!${note}` });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error instanceof rules.PackageError) return show(error.status, { errorMessage: error.message });
        console.error(`Error handling ${branchName} subscription form submission:`, error);
        res.status(500).send('An error occurred while assigning the package. Please go back and try again.');
    } finally {
        client.release();
    }
});


// Add a new route to fetch validity period based on the selected package
router.get('/getValidityPeriod/:packageId', authenticate, checkRole(['superadmin', 'admin', 'sales']), async (req, res) => {
    try {
        const { packageId } = req.params;

        // Simulate fetching the validity period from the database
        const validityPeriod = getValidityPeriodFromDatabase(packageId);

        // Check if validityPeriod is not undefined before sending the response
        if (validityPeriod !== undefined) {
            // Send the validity period as a response
            res.send(validityPeriod);
        } else {
            res.status(404).send('Validity period not found');
        }
    } catch (error) {
        console.error('Error fetching validity period:', error);
        res.status(500).send('Internal Server Error');
    }
});


// Fetch all users from the database
router.get('/:branchName/allUsers', authenticate, checkRole(['superadmin', 'admin', 'sales']), async (req, res) => {
    try {
        const branchName = req.params.branchName;
        // Query the database to get all users
        const query = 'SELECT id, first_name, last_name FROM users';
        const result = await pool.query(query);
        const users = result.rows;

        // Send the list of users as a JSON response
        res.json(users);
    } catch (error) {
        console.error('Error fetching all users:', error);
        res.status(500).send('Internal Server Error');
    }
});

module.exports = router;
