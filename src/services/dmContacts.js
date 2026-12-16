const mongoose = require('mongoose');
const User = require('../models/User');

async function saveForUser(userId, personId, lastMessagedAt) {
  const updated = await User.updateOne(
    { _id: userId, 'dmContacts.person': personId },
    { $max: { 'dmContacts.$.lastMessagedAt': lastMessagedAt } }
  );
  if (updated?.matchedCount) return;
  await User.updateOne(
    { _id: userId, 'dmContacts.person': { $ne: personId } },
    { $push: { dmContacts: { person: personId, lastMessagedAt } } }
  );
}

async function saveDmContactForUser(userId, personId, lastMessagedAt = new Date()) {
  if (!mongoose.isValidObjectId(userId) || !mongoose.isValidObjectId(personId) || String(userId) === String(personId)) return;
  await saveForUser(userId, personId, lastMessagedAt);
}

async function saveDmContactPair(userId, personId, lastMessagedAt = new Date()) {
  if (!mongoose.isValidObjectId(userId) || !mongoose.isValidObjectId(personId) || String(userId) === String(personId)) return;
  await Promise.all([
    saveForUser(userId, personId, lastMessagedAt),
    saveForUser(personId, userId, lastMessagedAt)
  ]);
}

module.exports = { saveDmContactForUser, saveDmContactPair };
