// Finds accounts that have no password of their own: created with Google or GitHub, where the stored
// password is a random placeholder nobody knows. New social accounts are marked passwordSet:false at
// creation; this catches accounts from before that flag existed.
//
// An account is marked only when ALL of these hold, so nobody who really chose a password is touched:
//   - it has a connected Google/GitHub login
//   - the passwordSet field was never written (an old record)
//   - its history shows no password ever being set or changed
const User = require('../models/User');
const AccountEvent = require('../models/AccountEvent');
const logger = require('./logger');

async function flagPasswordlessAccounts() {
  const candidates = await User.find({ 'socialLogins.0': { $exists: true }, passwordSet: { $exists: false } }).select('_id').lean();
  if (!candidates.length) return { checked: 0, flagged: 0 };
  const ids = candidates.map((user) => user._id);
  const changed = new Set((await AccountEvent.distinct('user', { user: { $in: ids }, type: 'password-changed' })).map(String));
  const toFlag = ids.filter((id) => !changed.has(String(id)));
  if (toFlag.length) await User.updateMany({ _id: { $in: toFlag } }, { $set: { passwordSet: false } });
  logger.info(`Password audit: ${toFlag.length} of ${candidates.length} older social sign-ups have no password yet.`);
  return { checked: candidates.length, flagged: toFlag.length };
}

// For the admin overview: who still has no password, staff first.
async function passwordlessSummary(limit = 25) {
  const filter = { passwordSet: false, isBot: { $ne: true } };
  const [total, staff, people] = await Promise.all([
    User.countDocuments(filter),
    User.countDocuments({ ...filter, role: { $in: ['admin', 'moderator'] } }),
    User.find(filter).select('name email role createdAt socialLogins.provider').sort({ createdAt: -1 }).limit(200).lean()
  ]);
  people.sort((a, b) => (['admin', 'moderator'].includes(b.role) ? 1 : 0) - (['admin', 'moderator'].includes(a.role) ? 1 : 0));
  return { total, staff, people: people.slice(0, limit) };
}

module.exports = { flagPasswordlessAccounts, passwordlessSummary };
