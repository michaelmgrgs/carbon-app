const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { authenticate, checkRole } = require('../authMiddleware/authMiddleware');
const rules = require('../../mobile-api/services/packageRules');

// Has anyone ever bought or used this package? If so its name, price and type are
// locked: past sales reports read them from here.
async function hasHistory(packageId) {
  const { rows } = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM user_subscriptions WHERE package_id = $1)
         OR EXISTS (SELECT 1 FROM attendance WHERE package_id = $1)
         OR EXISTS (SELECT 1 FROM package_requests WHERE package_id = $1) AS used`,
    [packageId]
  );
  return rows[0].used;
}


// Display the list of gym packages
router.get('/:branchName', authenticate, checkRole(['superadmin']), async (req, res) => {
try {
    const branchName = req.params.branchName;
    const loggedInUser = req.session.user;

    // Fetch gym packages from the database
    await rules.ready;
    const queryPackages = `
      SELECT package_id, name, package_type, branch_name, price, transferable, category, people,
             TO_CHAR(start_date, 'DD Mon YYYY') AS starts, TO_CHAR(end_date - 1, 'DD Mon YYYY') AS last_day,
             CASE WHEN end_date IS NOT NULL AND end_date <= ${rules.CAIRO_TODAY} THEN 'ended'
                  WHEN start_date > ${rules.CAIRO_TODAY} THEN 'upcoming'
                  ELSE 'on_sale' END AS status
      FROM gym_packages`;
    const resultPackages = await pool.query(queryPackages);

    // Fetch branch names from the database
    const queryBranches = 'SELECT branch_id, branch_name FROM branches';
    const resultBranches = await pool.query(queryBranches);
    const branches = resultBranches.rows || [];

    // Pass gym packages and branches to the view
    res.render('packages/packagesView', { packages: resultPackages.rows, branches, branchName, loggedInUser, categories: rules.CATEGORIES, error: req.query.error });
} catch (error) {
    console.error('Error fetching gym packages:', error);
    res.status(500).send('Internal Server Error');
}
});

// Display the edit form for a specific gym package
router.get('/edit/:packageId/:branchName', authenticate, checkRole(['superadmin']), async (req, res) => {
  const { packageId } = req.params;
  const branchName = req.params.branchName;
  const loggedInUser = req.session.user;

  try {
    // Fetch the gym package details from the database
    await rules.ready;
    const query = "SELECT *, TO_CHAR(start_date, 'YYYY-MM-DD') AS start_input, TO_CHAR(end_date, 'YYYY-MM-DD') AS end_input FROM gym_packages WHERE package_id = $1";
    const result = await pool.query(query, [packageId]);

    // Pass gym package details to the edit view
    res.render('packages/editPackageView', { package: result.rows[0], branchName, loggedInUser, locked: await hasHistory(packageId), categories: rules.CATEGORIES });
  } catch (error) {
    console.error('Error fetching gym package details:', error);
    res.status(500).send('Internal Server Error');
  }
});

// Handle the form submission to update a gym package
router.post('/edit/:packageId/:branchName', authenticate, checkRole(['superadmin']), async (req, res) => {
  const { packageId } = req.params;
  const { name, packageType, price, startDate, endDate, transferable } = req.body;

  const branchName = req.params.branchName;

  try {
    if (await hasHistory(packageId)) {
      // Sold before: only the sale dates and sharing can change.
      await pool.query(
        `UPDATE gym_packages SET start_date = $2, end_date = $3, transferable = (package_type = 'session' AND $4)
         WHERE package_id = $1`,
        [packageId, startDate || null, endDate || null, transferable === 'on']
      );
    } else {
      const { category, people, sessionCount, validityPeriod } = req.body;
      await pool.query(
        `UPDATE gym_packages
         SET name = $2, package_type = $3, price = $4, start_date = $5, end_date = $6, transferable = $7,
             category = $8, people = $9, session_count = $10, validity_period = $11
         WHERE package_id = $1`,
        [packageId, name, packageType, price, startDate || null, endDate || null, packageType === 'session' && transferable === 'on',
          rules.CATEGORY_KEYS.includes(category) ? category : 'class', people === '2' ? 2 : 1, sessionCount || 0, validityPeriod]
      );
    }

    // Redirect to the packages listing page
    res.redirect(`/packages/${branchName}?branch=${branchName}`);
  } catch (error) {
    console.error('Error updating gym package:', error);
    res.status(500).send('Internal Server Error');
  }
});

// Handle the form submission to delete a gym package
router.post('/delete/:packageId/:branchName', authenticate, checkRole(['superadmin']), async (req, res) => {
  const { packageId } = req.params;
  const branchName = req.params.branchName;
  try {
    // Sold packages stay forever: members and past reports still use them.
    if (await hasHistory(packageId)) {
      return res.redirect(`/packages/${branchName}?branch=${branchName}&error=has_history`);
    }

    // Delete the gym package from the database
    const query = 'DELETE FROM gym_packages WHERE package_id = $1';
    await pool.query(query, [packageId]);

    // Redirect to the packages listing page
    res.redirect(`/packages/${branchName}?branch=${branchName}`);
  } catch (error) {
    console.error('Error deleting gym package:', error);
    res.status(500).send('Internal Server Error');
  }
});

module.exports = router;
