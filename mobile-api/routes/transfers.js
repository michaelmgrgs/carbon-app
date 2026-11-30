const express = require('express');
const router = express.Router();
const bcrypt = require('bcrypt');
const pool = require('../../db');
const { authenticateMobile } = require('../middleware/mobileAuth');
const transfers = require('../services/transfers');

// Wrong Member ID / name guesses: at most 10 per member every 15 minutes, so the
// form can't be used to find out who is a member.
const WINDOW_MS = 15 * 60 * 1000;
const MAX_MISSES = 10;
const misses = new Map(); // userId -> [timestamps]
function tooManyMisses(userId) {
  const now = Date.now();
  const list = (misses.get(userId) || []).filter((t) => now - t < WINDOW_MS);
  misses.set(userId, list);
  return list.length >= MAX_MISSES;
}
const noteMiss = (userId) => misses.set(userId, [...(misses.get(userId) || []), Date.now()]);

function sendError(res, err, fallback) {
  if (err instanceof transfers.TransferError) return res.status(err.status).json({ error: err.message });
  console.error(fallback, err);
  return res.status(500).json({ error: 'Something went wrong. Please try again.' });
}

// GET /api/mobile/transfers — what this member can send, plus their Member ID.
router.get('/', authenticateMobile, async (req, res) => {
  try {
    const settings = await transfers.getSettings();
    const bundles = settings.enabled ? await transfers.eligibleBundles(req.mobileUser.id) : [];
    const sent = settings.monthlyLimit ? await transfers.sentThisMonth(req.mobileUser.id) : 0;
    res.json({
      enabled: settings.enabled,
      memberId: req.mobileUser.id,
      bundles,
      monthlyLimit: settings.monthlyLimit || null,
      remainingThisMonth: settings.monthlyLimit ? Math.max(settings.monthlyLimit - sent, 0) : null,
    });
  } catch (err) {
    sendError(res, err, 'Transfers overview error:');
  }
});

// POST /api/mobile/transfers/check { memberId, name } — confirm the recipient before sending.
router.post('/check', authenticateMobile, async (req, res) => {
  const userId = req.mobileUser.id;
  if (tooManyMisses(userId)) {
    return res.status(429).json({ error: 'Too many attempts. Please wait 15 minutes and try again.' });
  }
  try {
    const recipient = await transfers.checkRecipient(userId, req.body.memberId, req.body.name);
    res.json({ recipient });
  } catch (err) {
    if (err instanceof transfers.TransferError && err.status === 404) noteMiss(userId);
    sendError(res, err, 'Transfer check error:');
  }
});

// POST /api/mobile/transfers { subscriptionId, memberId, name, sessions, password? }
// The app confirms with Face ID / fingerprint; phones without it send the password.
router.post('/', authenticateMobile, async (req, res) => {
  const userId = req.mobileUser.id;
  if (tooManyMisses(userId)) {
    return res.status(429).json({ error: 'Too many attempts. Please wait 15 minutes and try again.' });
  }
  try {
    const { rows } = await pool.query('SELECT id, first_name, last_name, password FROM users WHERE id = $1', [userId]);
    const sender = rows[0];
    if (!sender) return res.status(404).json({ error: 'Account not found' });

    if (req.body.password !== undefined) {
      const ok = await bcrypt.compare(String(req.body.password), sender.password);
      if (!ok) return res.status(401).json({ error: 'Wrong password.' });
    }

    const result = await transfers.createTransfer(sender, req.body);
    res.status(201).json(result);
  } catch (err) {
    if (err instanceof transfers.TransferError && err.status === 404) noteMiss(userId);
    sendError(res, err, 'Transfer error:');
  }
});

// GET /api/mobile/transfers/history — sent and received.
router.get('/history', authenticateMobile, async (req, res) => {
  try {
    res.json({ transfers: await transfers.historyFor(req.mobileUser.id) });
  } catch (err) {
    sendError(res, err, 'Transfer history error:');
  }
});

module.exports = router;
