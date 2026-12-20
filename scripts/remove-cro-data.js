#!/usr/bin/env node
// One-off cleanup: removes everything Cro AI left in MongoDB, and nothing else.
//   node scripts/remove-cro-data.js            -> dry run, only prints what would be removed
//   node scripts/remove-cro-data.js --apply    -> actually removes it
// Back up first (npm run backup).
require('dotenv').config();
const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');
const CRO_EMAIL = (process.env.CRO_AI_EMAIL || 'cro@crowdwide.ai').trim().toLowerCase();
const FIXED = ['crojobs', 'croactions', 'crostates', 'croconversations', 'crolearnedsources'];
const USER_ID_LISTS = ['following', 'followRequests', 'blockedUsers', 'mutedUsers', 'acceptedDmFrom', 'declinedDmFrom'];

async function main() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set.');
  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;
  console.log(`${APPLY ? 'APPLYING' : 'DRY RUN'} against database "${db.databaseName}"`);

  // 1. Cro's own collections (fixed names plus anything called cro_*).
  const existing = (await db.listCollections().toArray()).map((c) => c.name);
  const croCollections = existing.filter((n) => FIXED.includes(n) || n.startsWith('cro_'));
  for (const name of croCollections) {
    const count = await db.collection(name).estimatedDocumentCount();
    console.log(`collection ${name}: ${count} documents`);
    if (APPLY) await db.collection(name).drop();
  }
  if (!croCollections.length) console.log('no Cro collections found');

  // 2. Cro's account (bot account with Cro's email) and what it authored.
  const cro = await db.collection('users').findOne({ email: CRO_EMAIL, isBot: true }, { projection: { _id: 1 } });
  if (cro) {
    const id = cro._id;
    const posts = await db.collection('posts').find({ author: id }, { projection: { _id: 1 } }).toArray();
    const postIds = posts.map((p) => p._id);
    const plan = [
      ['comments by Cro', 'comments', { author: id }],
      ['comments on Cro posts', 'comments', { post: { $in: postIds } }],
      ['Cro posts', 'posts', { author: id }],
      ['notifications from/about Cro', 'notifications', { $or: [{ actor: id }, { recipient: id }, { type: 'cro' }] }],
      ['Cro account', 'users', { _id: id }]
    ];
    for (const [label, coll, filter] of plan) {
      const count = await db.collection(coll).countDocuments(filter);
      console.log(`${label}: ${count}`);
    }
    if (APPLY) {
      // Comments first so nothing is left pointing at a deleted post.
      for (const [, coll, filter] of plan) await db.collection(coll).deleteMany(filter);
      await db.collection('posts').updateMany({ likes: id }, { $pull: { likes: id } });
      await db.collection('comments').updateMany({ likes: id }, { $pull: { likes: id } });
      await db.collection('users').updateMany({}, { $pull: Object.fromEntries(USER_ID_LISTS.map((f) => [f, id])) });
    }
  } else {
    console.log('no Cro account found');
  }

  // 3. The opt-out flag Cro added to members.
  const flagged = await db.collection('users').countDocuments({ croAiOptOut: { $exists: true } });
  console.log(`members with the croAiOptOut flag: ${flagged}`);
  if (APPLY) await db.collection('users').updateMany({ croAiOptOut: { $exists: true } }, { $unset: { croAiOptOut: '' } });

  console.log(APPLY ? 'Done. Cro data removed.' : 'Dry run only. Re-run with --apply to remove it.');
  await mongoose.disconnect();
}

main().catch((error) => { console.error(error.message); process.exit(1); });
