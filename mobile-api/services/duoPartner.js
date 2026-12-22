const { PackageError } = require('./packageRules');
const { TransferError, checkRecipient } = require('./transfers');
const { tooManyMisses, noteMiss, TOO_MANY } = require('./lookupLimit');

// The second person of a Duo package, entered in the app as Member ID + name (both
// must match, same rule as session transfers). Returns their id, or null for
// packages for one person.
async function resolvePartner(pkg, buyerId, { partnerMemberId, partnerName } = {}) {
  if (!(pkg.people > 1)) return null;
  if (!partnerMemberId || !partnerName) {
    throw new PackageError("This package is for 2 people. Add your partner's Member ID and name. If you don't see these boxes, close the app and open it again to update.", 400, 'PARTNER_REQUIRED');
  }
  if (tooManyMisses(buyerId)) throw new PackageError(TOO_MANY, 429);
  try {
    return (await checkRecipient(buyerId, partnerMemberId, partnerName)).id;
  } catch (err) {
    if (!(err instanceof TransferError)) throw err;
    if (err.status === 404) noteMiss(buyerId);
    const message = parseInt(partnerMemberId, 10) === buyerId ? 'Your partner must be a different member.' : err.message;
    throw new PackageError(message, err.status, 'PARTNER_REQUIRED');
  }
}

module.exports = { resolvePartner };
