const express = require('express');
const router = express.Router();
const pool = require('../../db');
const moment = require('moment-timezone');
const { authenticate, checkRole } = require('../authMiddleware/authMiddleware');
const { PT_FROM, ptSales, activeCoaches, assignCoach } = require('./ptService');

// The month's PT sales, and the coach of each. Front desk and owner; no percentages or coach pay here.
router.get('/:branchName', authenticate, checkRole(['superadmin', 'admin']), async (req, res) => {
    try {
        const { branchName } = req.params;
        const first = moment(PT_FROM);
        let shown = moment(String(req.query.month || ''), 'YYYY-MM', true);
        if (!shown.isValid()) shown = moment.tz('Africa/Cairo');
        if (shown.isBefore(first, 'month')) shown = first.clone();

        const [sales, coaches] = await Promise.all([
            ptSales(pool, { branchName, year: shown.year(), month: shown.month() + 1 }),
            activeCoaches(),
        ]);
        res.render('coaches/ptClientsView', {
            branchName, loggedInUser: req.session.user, moment, coaches,
            clients: sales.map(({ percent, amount, ...s }) => s),
            monthLabel: shown.format('MMMM YYYY'),
            previous: shown.isAfter(first, 'month') ? shown.clone().subtract(1, 'month').format('YYYY-MM') : null,
            next: shown.clone().add(1, 'month').format('YYYY-MM'),
        });
    } catch (error) {
        console.error('Error loading PT clients:', error);
        res.status(500).send('Internal Server Error');
    }
});

router.put('/:branchName/:subscriptionId', authenticate, checkRole(['superadmin', 'admin']), async (req, res) => {
    const subscriptionId = parseInt(req.params.subscriptionId, 10);
    const coachId = req.body.coach_id ? parseInt(req.body.coach_id, 10) : null;
    if (!Number.isInteger(subscriptionId) || Number.isNaN(coachId)) return res.status(400).json({ success: false, message: 'Choose a coach from the list.' });
    try {
        const problem = await assignCoach(pool, { subscriptionId, branchName: req.params.branchName, coachId, staffId: req.session.user.id });
        if (problem) return res.status(409).json({ success: false, message: problem });
        res.json({ success: true });
    } catch (error) {
        console.error('Error assigning PT coach:', error);
        res.status(500).json({ success: false, message: 'Not saved. Please try again.' });
    }
});

module.exports = router;
