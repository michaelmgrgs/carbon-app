// Wrong Member ID / name guesses: at most 10 per member every 15 minutes, so forms
// that look up another member can't be used to find out who is a member.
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
const TOO_MANY = 'Too many attempts. Please wait 15 minutes and try again.';

module.exports = { tooManyMisses, noteMiss, TOO_MANY };
