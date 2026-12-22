const pool = require('../../db');
const { sendPushToUser } = require('./pushNotifications');
const { PackageError, getPackageOnSale, createSubscriptions } = require('./packageRules');

// How the member paid. Finance adds up sales by these names.
const PAYMENT_METHODS = ['Cash', 'Instapay', 'Visa'];

// Approve a package request from the app: creates the subscription and closes the
// request together, so a double click can't activate it twice. Refused if the package
// has ended since the member asked for it.
async function approveRequest(requestId, paymentMethod) {
  const client = await pool.connect();
  let done;
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT * FROM package_requests WHERE id = $1 FOR UPDATE', [requestId]);
    const request = rows[0];
    if (!request) throw new PackageError('Request not found', 404);
    if (request.status !== 'pending') { await client.query('ROLLBACK'); return { alreadyHandled: true }; }

    const pkg = await getPackageOnSale(request.package_id, client);
    const { partnerId } = await createSubscriptions(client, {
      pkg,
      userId: request.user_id,
      partnerUserId: request.partner_user_id,
      paymentMethod: PAYMENT_METHODS.includes(paymentMethod) ? paymentMethod : 'app_manual',
    });
    await client.query("UPDATE package_requests SET status = 'approved' WHERE id = $1", [request.id]);
    await client.query('COMMIT');
    done = { pkg, userId: request.user_id, partnerId };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  for (const id of [done.userId, done.partnerId].filter(Boolean)) {
    sendPushToUser(id, {
      title: 'Package activated! 🎉',
      body: `Your ${done.pkg.name} package is now active.`,
      data: { type: 'package_request' },
    }).catch((e) => console.error('Push error:', e));
  }
  return { approved: true };
}

module.exports = { approveRequest, PAYMENT_METHODS };
