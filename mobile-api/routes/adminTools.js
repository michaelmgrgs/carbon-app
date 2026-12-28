const express = require('express');
const router = express.Router();
const { authenticate, checkRole } = require('../../components/authMiddleware/authMiddleware');
const {
  runInactivityCheck, getRecentReminders, INACTIVE_AFTER_DAYS, REMIND_COOLDOWN_DAYS,
} = require('../services/inactivityReminders');

const superadminOnly = [authenticate, checkRole(['superadmin'])];

async function renderPage(res, justSent) {
  const recent = await getRecentReminders();
  res.render('mobileHub/inactivity', { justSent, recent, INACTIVE_AFTER_DAYS, REMIND_COOLDOWN_DAYS });
}

// GET /admin-tools/inactivity — who got an inactivity reminder recently.
router.get('/inactivity', superadminOnly, async (req, res) => {
  try {
    await renderPage(res, null);
  } catch (err) {
    console.error('Inactivity page failed:', err);
    res.status(500).send('Something went wrong loading reminders.');
  }
});

// POST /admin-tools/run-inactivity-check — runs the same check the daily 9am job
// runs, right now. Safe to repeat: the cooldown still applies.
router.post('/run-inactivity-check', superadminOnly, async (req, res) => {
  try {
    const sent = await runInactivityCheck();
    await renderPage(res, sent);
  } catch (err) {
    console.error('Manual inactivity check failed:', err);
    res.status(500).send('Something went wrong running the check.');
  }
});

// Old link (used to run the check on page load) — now just opens the page.
router.get('/run-inactivity-check', superadminOnly, (req, res) => res.redirect('/admin-tools/inactivity'));

// GET/POST /admin-tools/email-test — send a test email and show the mail server's answer.
const { sendTestEmail } = require('../services/mailer');
router.get('/email-test', superadminOnly, (req, res) => res.render('mobileHub/emailTest', { result: null, to: '' }));
router.post('/email-test', superadminOnly, async (req, res) => {
  const to = String(req.body.to || '').trim();
  const result = to ? await sendTestEmail(to) : { ok: false, step: 'input', error: 'Enter an email address.', settings: null };
  res.render('mobileHub/emailTest', { result, to });
});

// GET/POST /admin-tools/payments — who can pay online, and every online payment.
const paymob = require('../services/paymob');
router.get('/payments', superadminOnly, async (req, res) => {
  try {
    res.render('mobileHub/payments', {
      settings: await paymob.getSettings(), configured: paymob.isConfigured(), diag: paymob.diagnostics(),
      mode: process.env.PAYMOB_MODE || 'test', payments: await paymob.recentPayments(), saved: req.query.saved,
    });
  } catch (err) {
    console.error('Payments page error:', err);
    // Staff-only page: show the reason so problems can be fixed without server logs.
    res.status(500).send(`Could not load payments: ${String(err && err.message).replace(/[<>&]/g, '')}`);
  }
});
router.post('/payments', superadminOnly, async (req, res) => {
  try {
    await paymob.saveSettings({ mode: req.body.mode, testerEmails: String(req.body.testerEmails || '').split(/[\s,]+/) });
    res.redirect('/admin-tools/payments?saved=1');
  } catch (err) {
    console.error('Saving payment settings failed:', err);
    res.status(500).send('Could not save settings.');
  }
});

// GET/POST /admin-tools/transfers — session transfers between members (settings, list, undo).
const transfers = require('../services/transfers');
async function renderTransfers(res, extra = {}) {
  res.render('mobileHub/transfers', {
    settings: await transfers.getSettings(), list: await transfers.recentTransfers(), top: await transfers.topSendersThisMonth(),
    resellers: await transfers.possibleResellers(), resellerDays: transfers.RESELLER_DAYS, maxRecipients: transfers.MAX_RECIPIENTS,
    saved: null, message: null, error: null, ...extra,
  });
}
router.get('/transfers', superadminOnly, async (req, res) => {
  try {
    await renderTransfers(res, { saved: req.query.saved });
  } catch (err) {
    console.error('Transfers page error:', err);
    res.status(500).send(`Could not load transfers: ${String(err && err.message).replace(/[<>&]/g, '')}`);
  }
});
router.post('/transfers/settings', superadminOnly, async (req, res) => {
  try {
    await transfers.saveSettings({ enabled: req.body.enabled === 'on', monthlyLimit: req.body.monthlyLimit });
    res.redirect('/admin-tools/transfers?saved=1');
  } catch (err) {
    console.error('Saving transfer settings failed:', err);
    res.status(500).send('Could not save settings.');
  }
});
router.post('/transfers/:id/undo', superadminOnly, async (req, res) => {
  try {
    const r = await transfers.reverseTransfer(parseInt(req.params.id, 10));
    await renderTransfers(res, {
      message: `Transfer #${req.params.id} undone: ${r.returned} session(s) returned to the sender` + (r.used ? `, ${r.used} already used by the recipient.` : '.'),
    });
  } catch (err) {
    const msg = err instanceof transfers.TransferError ? err.message : 'Could not undo this transfer.';
    if (!(err instanceof transfers.TransferError)) console.error('Undo transfer failed:', err);
    await renderTransfers(res, { error: msg }).catch(() => res.status(500).send(msg));
  }
});

// GET/POST /admin-tools/closed-accounts — accounts closed from the app, and reopening them.
const closedAccounts = require('../services/closedAccounts');
router.get('/closed-accounts', superadminOnly, async (req, res) => {
  try {
    res.render('mobileHub/closedAccounts', { list: await closedAccounts.listClosed(), reopened: req.query.reopened });
  } catch (err) {
    console.error('Closed accounts page error:', err);
    res.status(500).send('Something went wrong loading closed accounts.');
  }
});
router.post('/closed-accounts/:userId/reopen', superadminOnly, async (req, res) => {
  try {
    await closedAccounts.reopenAccount(parseInt(req.params.userId, 10));
    res.redirect('/admin-tools/closed-accounts?reopened=1');
  } catch (err) {
    console.error('Reopen account error:', err);
    res.status(500).send('Something went wrong reopening the account.');
  }
});

module.exports = router;
