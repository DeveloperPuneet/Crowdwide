const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const User = require('../src/models/User');
const { saveDmContactPair } = require('../src/services/dmContacts');

test('saving a DM contact persists the relationship for both people', async (t) => {
  const viewerId = new mongoose.Types.ObjectId();
  const personId = new mongoose.Types.ObjectId();
  const calls = [];
  t.mock.method(User, 'updateOne', async (filter, update) => {
    calls.push({ filter, update });
    return { matchedCount: filter['dmContacts.person']?.$ne ? 1 : 0 };
  });

  await saveDmContactPair(viewerId, personId, new Date('2026-12-01T00:00:00Z'));

  assert.equal(calls.length, 4);
  assert.deepEqual(new Set(calls.filter((call) => call.filter['dmContacts.person']?.$ne).map((call) => String(call.filter._id))), new Set([String(viewerId), String(personId)]));
  assert.deepEqual(new Set(calls.filter((call) => call.filter['dmContacts.person']?.$ne).map((call) => String(call.update.$push.dmContacts.person))), new Set([String(viewerId), String(personId)]));
});

test('saving a DM contact updates existing records without creating duplicates', async (t) => {
  const viewerId = new mongoose.Types.ObjectId();
  const personId = new mongoose.Types.ObjectId();
  const calls = [];
  t.mock.method(User, 'updateOne', async (filter, update) => { calls.push({ filter, update }); return { matchedCount: 1 }; });

  await saveDmContactPair(viewerId, personId);

  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.update.$max['dmContacts.$.lastMessagedAt'] instanceof Date));
});