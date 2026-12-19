const test = require('node:test');
const assert = require('node:assert/strict');
const { FakeDb, ObjectId } = require('./helpers/fakeMongo');
const { load } = require('../src/cro/config');
const { Store } = require('../src/cro/store');
const { CroBrain, calculate } = require('../src/cro/brain');
const { CroService } = require('../src/cro/service');
const { CroEngine } = require('../src/cro/engine');
const { Governor } = require('../src/cro/governor');
const { CompactLanguageModel } = require('../src/cro/neural');
const { classify, splitOptions } = require('../src/cro/intent');
const text = require('../src/cro/text');

const T0 = Date.now() - 3 * 3600 * 1000;
let tick = 0;
const at = () => new Date(T0 + (tick += 1000));

async function world({ cfg = {} } = {}) {
  const db = new FakeDb();
  const config = { ...load(), learnSlice: 5, learnColdStartMax: 100, trainBatchSize: 4, checkpointMinutes: 1, autopostHours: 24, ...cfg };
  const store = new Store(db); await store.init();
  const brain = new CroBrain(db);
  const service = new CroService({ cfg: config, store, brain });
  const cro = new ObjectId(); const alice = new ObjectId(); const bob = new ObjectId();
  await db.collection('users').insertMany([
    { _id: cro, email: config.croEmail, isBot: true, name: 'Cro AI' },
    { _id: alice, name: 'Alice', privacy: 'public' }, { _id: bob, name: 'Bob', privacy: 'public' }]);
  const addPost = async (body, extra = {}) => { const _id = new ObjectId(); await db.collection('posts').insertOne({ _id, author: alice, body, status: 'published', type: 'post', createdAt: at(), updatedAt: at(), hashtags: [], ...extra }); return _id; };
  const addComment = async (post, body, author = bob) => { const _id = new ObjectId(); await db.collection('comments').insertOne({ _id, post, author, body, createdAt: at() }); return _id; };
  const learnAll = async () => { for (let i = 0; i < 50; i += 1) if (!(await service.learnStep())) break; };
  return { db, config, store, brain, service, cro, alice, bob, addPost, addComment, learnAll };
}

test('text: cleaning removes links, mentions and blocked words; publishing is sanitised', () => {
  const cleaned = text.cleanForLearning('Cats are small animals that purr loudly. Visit https://x.com or mail a@b.com @bob #cats');
  assert.ok(cleaned.includes('Cats are small animals'));
  assert.ok(!/https?:|@/.test(cleaned));
  assert.equal(text.cleanForLearning('This is shit and more words here today.'), null);
  assert.equal(text.cleanForLearning('Это просто русский текст который не нужно изучать'), null);
  assert.equal(text.sanitizePublic('Hello @alice see https://x.com now'), 'Hello alice see now');
  assert.equal(text.stripHandles('@cro what is a cat?'), 'what is a cat?');
});

test('intent: questions, drafts, polls and delivery are recognised', () => {
  assert.equal(classify('what is a cat?').name, 'ask');
  const d = classify('write an article about coffee');
  assert.deepEqual([d.name, d.draftKind, d.topic], ['draft', 'article', 'coffee']);
  assert.equal(classify('make a poll: coffee or tea').draftKind, 'poll');
  assert.equal(classify('summarize this and repost').delivery, 'quote_post');
  assert.equal(classify('thanks!').name, 'thanks');
  assert.deepEqual(splitOptions('cats, dogs or birds'), ['cats', 'dogs', 'birds']);
});

test('calculator is exact, bounded and never evaluates code', () => {
  assert.equal(calculate('what is 2 + 3 * 4?'), '14');
  assert.equal(calculate('(2+3)^2'), '25');
  assert.equal(calculate('10/4'), '2.5');
  assert.equal(calculate('1/0'), null);
  assert.equal(calculate('2**99'), null);
  assert.equal(calculate('process.exit(1)'), null);
});

test('neural model trains, rejects regressions, and round-trips through compact storage', () => {
  const docs = ['Cats are small animals that purr loudly and sleep a lot.', 'Dogs are loyal animals that bark and love long walks outside.', 'Cats and dogs are popular pets in many homes around the world.'];
  let model = new CompactLanguageModel();
  for (let i = 0; i < 20; i += 1) { const r = model.trainCandidate(docs, `b${i}`); if (r.metrics.accepted) model = r.candidate; }
  assert.ok(model.documentsSeen > 0 && model.size > 10);
  const doc = model.toDocument();
  assert.ok(doc.embeddings.length < 200 * 1024, 'weights stay small enough for a free MongoDB cluster');
  const copy = new CompactLanguageModel();
  assert.ok(copy.restore(doc));
  assert.equal(copy.similarity('cats purr', 'dogs bark'), model.similarity('cats purr', 'dogs bark'));
  const broken = { ...doc, embeddings: Buffer.alloc(4) };
  assert.equal(new CompactLanguageModel().restore(broken), false);
});

test('learning: public posts become sourced facts; private, opted-out, bot and followers-only content is never learned', async () => {
  const w = await world();
  const secretCommunity = new ObjectId();
  await w.db.collection('communities').insertOne({ _id: secretCommunity, isPrivate: true, name: 'Secret' });
  const optedOut = new ObjectId(); const followersOnly = new ObjectId();
  await w.db.collection('users').insertMany([{ _id: optedOut, name: 'Opt', croAiOptOut: true }, { _id: followersOnly, name: 'Fol', privacy: 'followers' }]);
  const pub = await w.addPost('A cat is a small furry animal. Cats have sharp claws and purr when happy.');
  await w.addPost('Zebras are striped african animals that run fast.', { community: secretCommunity });
  await w.addPost('Wolves are wild canine animals that hunt in packs.', { author: optedOut });
  await w.addPost('Eagles are large birds that hunt from the sky.', { author: followersOnly });
  await w.addPost('Draft idea about pandas being rare bears today.', { status: 'draft' });
  await w.addComment(pub, 'Kittens are baby cats that sleep most of the day.');
  await w.learnAll();
  const keys = (await w.db.collection('cro_facts').find({}).toArray()).map((f) => f.subjectKey);
  assert.ok(keys.includes('cat') && keys.includes('kittens'));
  for (const hidden of ['zebras', 'wolves', 'eagles', 'pandas']) assert.ok(!keys.includes(hidden), hidden);
  const facts = await w.db.collection('cro_facts').find({ subjectKey: 'cat' }).toArray();
  assert.ok(facts[0].sourceIds.some((id) => String(id) === String(pub)), 'facts keep their source id');
  assert.ok((await w.db.collection('cro_passages').countDocuments({})) > 0);
  assert.ok((await w.db.collection('cro_learning_jobs').countDocuments({ status: 'done' })) >= 2, 'admin can see the learning jobs');
  const cursor = await w.store.getCursor('posts');
  assert.ok(cursor.createdAt && cursor.sourceId, 'progress is persisted in MongoDB');
  await w.learnAll(); // nothing new: must not redo work
  assert.equal(await w.db.collection('cro_learning_events').countDocuments({ kind: 'processed' }), 2);
});

test('learning stays bounded: a fresh database only learns the newest posts and each step is a small slice', async () => {
  const w = await world({ cfg: { learnColdStartMax: 6, learnSlice: 2 } });
  for (let i = 0; i < 20; i += 1) await w.addPost(`Topic${i} is a fun subject that people enjoy discussing number ${i}.`);
  assert.equal(await w.service.learnStep(), true);
  assert.equal(await w.db.collection('cro_learning_jobs').countDocuments({ status: 'done' }), 2, 'one slice = at most learnSlice sources');
  await w.learnAll();
  assert.equal(await w.db.collection('cro_learning_jobs').countDocuments({ status: 'done' }), 6, 'cold start limit respected');
});

test('edits are re-learned and removed or privatised content is forgotten', async () => {
  const w = await world();
  const id = await w.addPost('Mangoes are sweet yellow fruits that grow in summer.');
  await w.learnAll();
  assert.ok(await w.db.collection('cro_facts').findOne({ subjectKey: 'mangoes' }));
  await w.db.collection('posts').updateOne({ _id: id }, { $set: { body: 'Mangoes are sour green fruits that grow in winter.', revision: 1, updatedAt: new Date(Date.now() + 60000) } });
  await w.learnAll();
  const rows = await w.db.collection('cro_facts').find({ subjectKey: 'mangoes' }).toArray();
  assert.equal(rows.length, 1);
  assert.ok(/sour/.test(rows[0].statement), 'old claim replaced by the edited one');
  await w.db.collection('users').updateOne({ _id: w.alice }, { $set: { croAiOptOut: true } });
  await w.store.reconcileMissingSources(50);
  assert.equal(await w.db.collection('cro_facts').countDocuments({ subjectKey: 'mangoes' }), 0, 'opting out removes what Cro learned');
  assert.equal(await w.db.collection('cro_passages').countDocuments({}), 0);
});

test('conflicting claims are marked and answered with an honest warning', async () => {
  const w = await world();
  await w.addPost('Pluto is a planet in our solar system.');
  await w.addPost('Pluto is a dwarf planet far from the sun.');
  await w.learnAll();
  const rows = await w.db.collection('cro_facts').find({ subjectKey: 'pluto' }).toArray();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.claimStatus === 'conflicting'));
  const reply = await w.brain.converse('what is pluto?');
  assert.equal(reply.confidence, 'uncertain');
  assert.match(reply.text, /conflicting, unverified/);
});

test('chat: answers from learned posts, keeps the last 3 exchanges, resolves "it", and admits what it does not know', async () => {
  const w = await world();
  await w.addPost('A cat is a small furry animal. Cats have sharp claws and purr when happy.');
  await w.addPost('Tea is a hot drink made from dried leaves that many people enjoy.');
  await w.learnAll();
  const user = new ObjectId();
  const conv = new ObjectId();
  const messages = [];
  const ask = async (q) => {
    const job = new ObjectId();
    messages.push({ _id: new ObjectId(), role: 'user', content: q, job });
    await w.db.collection('croconversations').updateOne({ _id: conv }, { $set: { user, messages: messages.slice() } }, { upsert: true });
    await w.db.collection('crojobs').insertOne({ _id: job, type: 'chat', status: 'pending', attempts: 0, requestedBy: user, conversation: conv, text: q, createdAt: at() });
    assert.equal(await w.service.processJobs(), 1);
    const doc = await w.db.collection('croconversations').findOne({ _id: conv });
    const last = doc.messages.at(-1); messages.splice(0, messages.length, ...doc.messages);
    return last.content;
  };
  assert.match(await ask('what is a cat?'), /small furry animal/);
  assert.match(await ask('what is tea?'), /hot drink/);
  assert.match(await ask('what is 12 * 12?'), /144/);
  assert.match(await ask('who is zorblax?'), /don't have enough sourced information/);
  assert.match(await ask('what about cats?'), /Cats/);
  const ctx = await w.store.conversationContext(conv, 3);
  assert.equal(ctx.length, 3, 'only the last three exchanges are remembered');
  assert.match(ctx[0].question, /zorblax|12|tea/);
  const pronoun = await ask('where does it live?'); // "it" resolves to the most recent subject topic, not an error
  assert.ok(pronoun.length > 5);
  const job = await w.db.collection('crojobs').findOne({ type: 'chat' });
  assert.equal(job.status, 'done');
});

test('drafts: post, article and poll are written from learned evidence, or refused honestly', async () => {
  const w = await world();
  for (const b of ['A cat is a small furry animal that people keep as a pet.', 'Cats have sharp claws and purr when they are happy.', 'Cats sleep for most of the day in warm places.']) await w.addPost(b);
  await w.learnAll();
  const post = await w.service.writer.draft('post', 'about cats');
  assert.ok(post.ok); assert.ok(text.wordCount(post.body) <= 60);
  assert.match(post.note, /unverified/);
  const article = await w.service.writer.draft('article', 'cats');
  assert.ok(article.ok, article.error); assert.match(article.body, /^# Cats/); assert.match(article.body, /not been independently verified/);
  const poll = await w.service.writer.draft('poll', 'coffee or tea');
  assert.deepEqual(poll.pollOptions, ['coffee', 'tea']);
  const unknown = await w.service.writer.draft('article', 'quantum basket weaving');
  assert.equal(unknown.ok, false); assert.match(unknown.error, /don't know enough/);
  assert.equal((await w.service.writer.draft('post', 'shit')).ok, false);
});

test('draft jobs and @cro pings produce proposed actions with the right mode and approver', async () => {
  const w = await world();
  const post = await w.addPost('Cats are small furry animals that purr when they are happy and calm.');
  await w.learnAll();
  const requester = w.bob;
  const mk = (extra) => w.db.collection('crojobs').insertOne({ _id: new ObjectId(), status: 'pending', attempts: 0, requestedBy: requester, createdAt: at(), ...extra });
  await mk({ type: 'draft', request: { kind: 'poll', topic: 'coffee or tea' } });
  await mk({ type: 'mention', post, text: '@cro what are cats?' });
  await mk({ type: 'mention', post, text: '@cro thanks!' });
  await mk({ type: 'mention', post, text: '@cro summarize this and repost' });
  assert.equal(await w.service.processJobs(), 4);
  const actions = await w.db.collection('croactions').find({}).toArray();
  const draft = actions.find((a) => a.origin === 'draft_request');
  assert.equal(draft.mode, 'for_user'); assert.equal(String(draft.approver), String(requester)); assert.equal(String(draft.actor), String(requester));
  const pings = actions.filter((a) => a.origin === 'ping');
  assert.ok(pings.every((a) => a.mode === 'self' && String(a.actor) === String(w.cro) && a.status === 'proposed'));
  assert.ok(pings.some((a) => a.kind === 'like') && pings.some((a) => a.kind === 'comment') && pings.some((a) => a.kind === 'quote_post'));
  assert.ok(pings.find((a) => a.kind === 'comment').payload.body.length > 10);
  assert.equal((await w.db.collection('crojobs').find({ status: 'done' }).toArray()).length, 4);
});

test('Cro proposes its own post or poll about once a day and never stacks proposals', async () => {
  const w = await world();
  for (const tag of ['coffee', 'coffee', 'tea', 'tea', 'books', 'books', 'rain', 'rain']) await w.addPost(`Today I enjoyed some ${tag} with friends in town.`, { hashtags: [tag] });
  await w.learnAll();
  assert.equal(await w.service.autopostStep(), true);
  const action = await w.db.collection('croactions').findOne({ origin: 'autonomous' });
  assert.equal(action.mode, 'self'); assert.equal(String(action.actor), String(w.cro)); assert.equal(action.status, 'proposed');
  w.service.lastAutopostCheck = 0;
  assert.equal(await w.service.autopostStep(), false, 'one open proposal at a time');
  assert.equal(await w.db.collection('croactions').countDocuments({ origin: 'autonomous' }), 1);
});

test('model training: batches are validated, saved as one compact document, old versions pruned, examples marked after the save', async () => {
  const w = await world();
  for (let i = 0; i < 12; i += 1) await w.addPost(`Cats and dogs number ${i} are friendly animals that people keep as pets at home.`);
  await w.learnAll();
  assert.equal(await w.db.collection('cro_training_examples').countDocuments({ status: 'queued' }), 12);
  while (await w.service.trainStep()) { /* train every queued batch */ }
  assert.ok(w.brain.dirty);
  assert.equal(await w.db.collection('cro_neural_models').countDocuments({}), 0, 'weights are not written on every batch');
  assert.equal(await w.db.collection('cro_training_examples').countDocuments({ status: 'trained' }), 0, 'not marked trained before they are saved');
  await w.service.checkpointIfDue({ force: true });
  assert.equal(await w.db.collection('cro_neural_models').countDocuments({}), 1);
  assert.equal(await w.db.collection('cro_training_examples').countDocuments({ status: 'trained' }), 12);
  const pointer = await w.db.collection('cro_model_state').findOne({ _id: 'language' });
  assert.ok(pointer.modelId);
  // a restart restores the saved model
  const fresh = new CroBrain(w.db);
  assert.equal(await fresh.restoreActiveModel(), true);
  assert.equal(fresh.model.size, w.brain.model.size);
  for (let i = 0; i < 5; i += 1) { w.brain.dirty = true; await w.brain.checkpoint({ force: true }); }
  await w.store.housekeeping();
  assert.ok((await w.db.collection('cro_neural_models').countDocuments({})) <= 3, 'old model versions are pruned');
  assert.equal(await new CroBrain(w.db).restoreActiveModel(), true);
});

test('privacy rebuild: opting out resets the model and retrains only on what is still eligible', async () => {
  const w = await world();
  const carol = new ObjectId(); await w.db.collection('users').insertOne({ _id: carol, name: 'Carol' });
  for (let i = 0; i < 4; i += 1) await w.addPost(`Bananas number ${i} are yellow fruits that monkeys love to eat daily.`);
  for (let i = 0; i < 4; i += 1) await w.addPost(`Pears number ${i} are green fruits that grow on tall orchard trees.`, { author: carol });
  await w.learnAll();
  while (await w.service.trainStep()) { /* train */ }
  await w.service.checkpointIfDue({ force: true });
  assert.ok(w.brain.model.tokensSeen > 0);
  await w.db.collection('users').updateOne({ _id: carol }, { $set: { croAiOptOut: true } });
  await w.store.requestRebuild('member-opt-out');
  for (let i = 0; i < 6; i += 1) { await w.service.rebuildStep(); w.service.lastRebuildCheck = 0; if (!w.service.rebuilding) break; }
  assert.equal(await w.store.rebuildState(), false, 'flag cleared when finished');
  assert.equal(await w.db.collection('cro_facts').countDocuments({ subjectKey: /pears/ }), 0);
  assert.equal(w.brain.model.tokensSeen, 0, 'fresh model');
  assert.equal(await w.db.collection('cro_training_examples').countDocuments({ status: 'queued' }), 4, 'only the still-eligible posts are queued again');
});

test('governor pauses background work for load, memory and busy servers but never blocks answering', async () => {
  const g = new Governor({ memoryLimitMb: 100000, maxLagMs: 100000, maxInflight: 2 });
  assert.equal(g.check().ok, true);
  g.inflight = 5;
  assert.match(g.check().reason, /visitors/);
  const tiny = new Governor({ memoryLimitMb: 1, maxLagMs: 100000, maxInflight: 100 });
  assert.match(tiny.check().reason, /memory/);
  // the middleware counts and releases in-flight requests
  const mw = new Governor({}).middleware(); const gg = new Governor({}); const handlers = {};
  const res = { once: (e, f) => { handlers[e] = f; } };
  gg.middleware()(null, res, () => {}); assert.equal(gg.inflight, 1); handlers.finish(); handlers.close(); assert.equal(gg.inflight, 0);
  void mw;
});

test('engine loop: answers jobs at once, learns in paced steps, saves on stop, and survives errors', async () => {
  const db = new FakeDb();
  const cfg = { ...load(), pollSeconds: 1, stepPauseMs: 100, heartbeatSeconds: 5, learnSlice: 3, autopostHours: 0 };
  const cro = new ObjectId(); const alice = new ObjectId();
  await db.collection('users').insertMany([{ _id: cro, email: cfg.croEmail, isBot: true }, { _id: alice, name: 'Alice' }]);
  for (let i = 0; i < 5; i += 1) await db.collection('posts').insertOne({ _id: new ObjectId(), author: alice, body: `Owls number ${i} are nocturnal birds that hunt small mammals at night.`, status: 'published', type: 'post', createdAt: at(), updatedAt: at() });
  const engine = new CroEngine({ db, cfg });
  await engine.start();
  const conv = new ObjectId(); const job = new ObjectId();
  await db.collection('croconversations').insertOne({ _id: conv, user: alice, messages: [{ _id: new ObjectId(), role: 'user', content: 'what is 2+2?', job }] });
  await db.collection('crojobs').insertOne({ _id: job, type: 'chat', status: 'pending', attempts: 0, requestedBy: alice, conversation: conv, text: 'what is 2+2?', createdAt: at() });
  engine.wake();
  for (let i = 0; i < 80; i += 1) { await new Promise((r) => setTimeout(r, 50)); if ((await db.collection('crojobs').findOne({ _id: job })).status === 'done') break; }
  assert.equal((await db.collection('crojobs').findOne({ _id: job })).status, 'done');
  for (let i = 0; i < 100; i += 1) { await new Promise((r) => setTimeout(r, 100)); if (await db.collection('cro_learning_jobs').countDocuments({ status: 'done' }) >= 5) break; }
  assert.equal(await db.collection('cro_learning_jobs').countDocuments({ status: 'done' }), 5);
  const live = await engine.liveStatus();
  assert.ok(live.knowledge.facts >= 1 && live.pacing.slice === 3);
  await engine.stop();
  const beat = await db.collection('crostates').findOne({ _id: 'status' });
  assert.ok(beat.heartbeatAt && beat.engine.model && beat.learnedPosts === 5, 'admin heartbeat is stored in MongoDB');
  assert.ok(await db.collection('cro_neural_models').countDocuments({}) >= 1, 'model saved on shutdown');
});
