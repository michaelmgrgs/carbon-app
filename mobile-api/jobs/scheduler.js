const cron = require('node-cron');
const { runInactivityCheck } = require('../services/inactivityReminders');
const { recordFinishedBookings } = require('../services/bookedClass');

/**
 * Starts the daily background job. Call start() once when your server boots
 * (see app.js wiring instructions in the README).
 *
 * Runs every day at 09:00 server time — adjust the cron expression below if
 * you'd rather it run at a different hour. Cron format: minute hour * * *
 */
function start() {
  cron.schedule('0 9 * * *', async () => {
    console.log('[scheduler] Running daily inactivity check...');
    try {
      await runInactivityCheck();
    } catch (err) {
      console.error('[scheduler] Inactivity check failed:', err);
    }
  });

  // The day's last class ends at 10 PM; one hour later every booking can be saved as
  // attendance. Again in the morning in case the server was restarting. Few runs on
  // purpose: each one wakes the database. The attendance report also runs it when opened.
  for (const time of ['20 23 * * *', '30 8 * * *']) {
    cron.schedule(time, () => {
      recordFinishedBookings()
        .then((n) => console.log(`[scheduler] ${n} booked class(es) saved as attendance.`))
        .catch((err) => console.error('[scheduler] Saving booked classes failed:', err));
    }, { timezone: 'Africa/Cairo' });
  }

  console.log('[scheduler] Inactivity reminder job scheduled for 9:00 AM daily.');
}

module.exports = { start };
