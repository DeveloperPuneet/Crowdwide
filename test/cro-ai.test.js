const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const mongoose = require('mongoose');
const ejs = require('ejs');
const { icon } = require('../src/utils/icons');
const CroAction = require('../src/models/CroAction');
const CroJob = require('../src/models/CroJob');
const CroConversation = require('../src/models/CroConversation');
const User = require('../src/models/User');
const croController = require('../src/controllers/croController');
const settingsController = require('../src/controllers/settingsController');
const croAi = require('../src/services/croAi');
const samples = require('./fixtures/cro-action-samples.json');

// These tests need no database (the repo's e2e suite covers the real-Mongo path).
const oid = () => new mongoose.Types.ObjectId();
const revive = (value) => {
  if (Array.isArray(value)) return value.map(revive);
  if (value && typeof value === 'object') {
    if ('$oid' in value) return value.$oid;
    if ('$date' in value) return new Date(value.$date);
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, revive(v)]));
  }
  return value;
};

test('pings: only a real @cro handle counts', () => {
  for (const yes of ['@cro hi', 'hey @Cro, what is a cat?', '@croai summarize', 'x (@cro_ai)']) assert.ok(croAi.hasPing(yes), yes);
  for (const no of ['mail@cro.com', '@crowd', '@croissant', 'cro', 'no ping here', '@@cro']) assert.ok(!croAi.hasPing(no), no);
});

test('approval policy: members approve their own drafts, admins approve Cro\'s own posts, pings publish by themselves', () => {
  const prev = process.env.CRO_AI_REPLY_APPROVAL;
  delete process.env.CRO_AI_REPLY_APPROVAL;
  try {
    const member = oid(); const other = oid();
    const forUser = { mode: 'for_user', kind: 'post', origin: 'draft_request', approver: member };
    assert.equal(croAi.approverRole(forUser), 'requester');
    assert.ok(croAi.canDecide(forUser, { id: String(member), role: 'user' }));
    assert.ok(!croAi.canDecide(forUser, { id: String(other), role: 'user' }));
    assert.ok(!croAi.canDecide(forUser, { id: String(other), role: 'admin' }), 'an admin cannot approve a member\'s draft');
    const reply = { mode: 'self', kind: 'comment', origin: 'ping' };
    assert.equal(croAi.approverRole(reply), 'none');
    assert.ok(!croAi.canDecide(reply, { id: String(member), role: 'admin' }));
    const own = { mode: 'self', kind: 'poll', origin: 'autonomous' };
    assert.equal(croAi.approverRole(own), 'admin');
    assert.ok(croAi.canDecide(own, { id: String(member), role: 'admin' }));
    assert.ok(!croAi.canDecide(own, { id: String(member), role: 'user' }));
    assert.equal(croAi.approverRole({ mode: 'self', kind: 'post', origin: 'ping' }), 'admin');
    process.env.CRO_AI_REPLY_APPROVAL = 'on';
    assert.equal(croAi.approverRole(reply), 'admin');
    assert.equal(croAi.approverRole(forUser), 'requester', 'member approval can never be switched off');
  } finally {
    if (prev === undefined) delete process.env.CRO_AI_REPLY_APPROVAL; else process.env.CRO_AI_REPLY_APPROVAL = prev;
  }
});

test('integrity check refuses actions whose fields do not match their mode', async (t) => {
  const cro = oid(); const alice = String(oid()); const mallory = String(oid());
  t.mock.method(User, 'findOne', () => ({ select: () => ({ lean: async () => ({ _id: cro, isBot: true }) }) }));
  croAi._resetForTests();
  assert.equal(await croAi.ensureCroUser(), String(cro));
  assert.equal(await croAi.integrityProblem({ mode: 'self', actor: cro }), '');
  assert.ok(await croAi.integrityProblem({ mode: 'self', actor: alice }), 'Cro-mode action posting as a member');
  assert.equal(await croAi.integrityProblem({ mode: 'for_user', actor: alice, requestedBy: alice, approver: alice }), '');
  assert.ok(await croAi.integrityProblem({ mode: 'for_user', actor: mallory, requestedBy: alice, approver: alice }), 'posting as someone else');
  assert.ok(await croAi.integrityProblem({ mode: 'for_user', actor: alice, requestedBy: alice, approver: mallory }), 'someone else approving');
  croAi._resetForTests();
});

test('trimWords cuts on a sentence when it can', () => {
  assert.equal(croAi.trimWords('one two three', 5), 'one two three');
  const out = croAi.trimWords('Cats sleep. Cats eat fish. Cats play all day long with string', 5);
  assert.ok(out.split(/\s+/).length <= 6);
  assert.ok(out.endsWith('.') || out.endsWith('…'));
});

test('actions written by the Python brain are valid CroAction documents', () => {
  assert.ok(samples.actions.length >= 4);
  const kinds = new Set();
  for (const raw of samples.actions) {
    const doc = revive(raw);
    delete doc._id;
    const action = new CroAction(doc);
    const error = action.validateSync();
    assert.equal(error, undefined, `${doc.kind}: ${error && error.message}`);
    kinds.add(doc.kind);
    assert.equal(doc.status, 'proposed');
    if (doc.mode === 'for_user') {
      assert.equal(String(doc.actor), String(doc.requestedBy));
      assert.equal(String(doc.approver), String(doc.requestedBy));
      assert.equal(croAi.approverRole(doc), 'requester');
    } else {
      assert.equal(String(doc.actor), samples.cro);
    }
  }
  assert.ok(kinds.has('comment') && kinds.has('poll') && kinds.has('post'));
});

test('CroAction and CroJob reject bad values and accept private chat jobs', () => {
  assert.ok(new CroAction({ kind: 'delete_account', mode: 'self', status: 'proposed' }).validateSync());
  assert.ok(new CroAction({ kind: 'comment', mode: 'self', status: 'proposed', actor: oid(), origin: 'ping', payload: { body: 'hi' } }).validateSync() === undefined);
  assert.ok(new CroJob({ type: 'nope', requestedBy: oid() }).validateSync());
  assert.equal(new CroJob({ type: 'chat', requestedBy: oid(), text: 'What is 2 + 2?' }).validateSync(), undefined);
  assert.equal(new CroConversation({ user: oid(), messages: [{ role: 'user', content: 'Hello Cro' }] }).validateSync(), undefined);
});

test('completed Cro actions use a three-hour TTL while proposals remain unexpired by that index', () => {
  const index = CroAction.schema.indexes().find(([keys]) => keys.expiresAt === 1);
  assert.ok(index);
  assert.equal(index[1].expireAfterSeconds, 0);
});

test('Cro dashboard only returns active draft jobs and recent terminal actions', async (t) => {
  const actionQueries = [];
  const jobQueries = [];
  const chain = (query) => ({
    sort() { return this; },
    limit() { return this; },
    lean: async () => { query.result = []; return []; }
  });
  t.mock.method(CroAction, 'find', (query) => { actionQueries.push(query); return chain(query); });
  t.mock.method(CroJob, 'find', (query) => { jobQueries.push(query); return chain(query); });
  t.mock.method(require('../src/models/CroState'), 'findById', () => ({ lean: async () => null }));

  await croAi.getDashboard({ id: String(oid()), role: 'user' });

  assert.deepEqual(actionQueries[0].status, 'proposed');
  assert.deepEqual(actionQueries[1].status.$in, ['published', 'rejected', 'failed', 'expired']);
  assert.ok(actionQueries[1].$and.some((clause) => clause.$or?.some((condition) => condition.expiresAt?.$gt)));
  assert.deepEqual(jobQueries[0].status.$in, ['pending', 'processing']);
  assert.equal(jobQueries[1].status, 'failed');
  assert.ok(jobQueries[1].updatedAt.$gte instanceof Date);
});

test('admins can read Cro training documents and extracted facts', async (t) => {
  const sourceId = oid();
  const legacySourceId = oid();
  const authorId = oid();
  const findResult = (rows) => ({
    sort() { return this; },
    limit() { return this; },
    project() { return this; },
    toArray: async () => rows,
  });
  const nativeDb = {
    collection(name) {
      if (name === 'cro_sources') {
        return { find: () => findResult([{
          sourceType: 'posts',
          sourceId,
          status: 'processed',
          processedAt: new Date('2026-12-18T11:00:00Z'),
        }]) };
      }
      if (name === 'crolearnedsources') {
        return { find: () => findResult([{
          kind: 'posts',
          sourceId: legacySourceId,
          sourceCreatedAt: new Date('2026-12-17T10:00:00Z'),
          learnedAt: new Date('2026-12-18T10:30:00Z'),
        }]) };
      }
      if (name === 'cro_facts') {
        return { find: () => findResult([{
          statement: 'Cats are mammals.',
          subjectKey: 'cats',
          predicate: 'is',
          object: 'mammals',
          confidence: 0.35,
          evidence: 'user-generated',
          sourceIds: [sourceId],
        }]) };
      }
      throw new Error(`Unexpected collection ${name}`);
    }
  };
  const previousReadyState = mongoose.connection.readyState;
  const previousDb = mongoose.connection.db;
  mongoose.connection.readyState = 1;
  mongoose.connection.db = nativeDb;
  t.after(() => {
    mongoose.connection.readyState = previousReadyState;
    mongoose.connection.db = previousDb;
  });

  t.mock.method(require('../src/models/Post'), 'find', () => ({
    select() { return this; },
    lean: async () => [
      { _id: sourceId, author: authorId, body: 'Cats are mammals.', createdAt: new Date('2026-12-18T10:00:00Z') },
      { _id: legacySourceId, author: authorId, body: 'Dogs are mammals.', createdAt: new Date('2026-12-17T10:00:00Z') },
    ],
  }));
  t.mock.method(require('../src/models/Comment'), 'find', () => ({
    select() { return this; },
    lean: async () => [],
  }));
  t.mock.method(User, 'find', () => ({
    select() { return this; },
    lean: async () => [{ _id: authorId, name: 'Alice' }],
  }));

  const firstPage = await croAi.getAdminTrainingDocuments(1, 0);
  const secondPage = await croAi.getAdminTrainingDocuments(1, 1);
  assert.equal(firstPage.documents.length, 1);
  assert.equal(firstPage.hasMore, true);
  assert.equal(secondPage.documents.length, 1);
  assert.equal(secondPage.hasMore, false);
  const current = firstPage.documents[0];
  const legacy = secondPage.documents[0];
  assert.equal(current.kind, 'posts');
  assert.equal(current.body, 'Cats are mammals.');
  assert.equal(current.authorName, 'Alice');
  assert.equal(current.facts[0].statement, 'Cats are mammals.');
  assert.equal(legacy.body, 'Dogs are mammals.');
});

test('admin learning monitor reports persisted counts and only eligible source text', async (t) => {
  const sourceId = oid();
  const authorId = oid();
  const nativeDb = {
    collection(name) {
      if (name === 'cro_learning_jobs') {
        return {
          aggregate: () => ({ toArray: async () => [{ _id: 'processing', count: 1 }] }),
          find: () => ({
            sort() { return this; },
            limit() { return this; },
            toArray: async () => [{
              sourceType: 'posts', sourceId, status: 'processing', stage: 'extracting-concepts-and-claims',
              authorId, createdAt: new Date('2026-12-18T10:00:00Z'),
              sourceCreatedAt: new Date('2026-12-18T09:00:00Z'), result: { concepts: 1, facts: 2 },
            }],
          })
        };
      }
      if (name === 'cro_training_examples') {
        return {
          aggregate: () => ({ toArray: async () => [{ _id: 'queued', count: 2 }] }),
          find: () => ({
            project() { return this; },
            limit() { return this; },
            toArray: async () => [{ sourceId, status: 'queued', attempts: 0 }],
          })
        };
      }
      if (name === 'crolearnedsources') {
        return { countDocuments: async (filter) => filter.kind === 'posts' ? 5 : 3 };
      }
      if (['cro_facts', 'cro_concepts', 'cro_relationships'].includes(name)) {
        return {
          countDocuments: async () => ({ cro_facts: 12, cro_concepts: 9, cro_relationships: 4 })[name],
          find: () => ({
            project() { return this; },
            limit() { return this; },
            toArray: async () => name === 'cro_facts' ? [{
              statement: 'A cat is a domesticated mammal.', subjectKey: 'cat', object: 'domesticated mammal',
              confidence: 0.35, evidence: 'user-generated', claimStatus: 'unverified', sourceIds: [sourceId],
            }] : name === 'cro_relationships' ? [{
              subjectKey: 'cat', predicate: 'is', objectKey: 'domesticated mammal', sourceIds: [sourceId],
            }] : [{ key: 'cat', name: 'Cat' }, { key: 'domesticated mammal', name: 'Domesticated mammal' }],
          })
        };
      }
      if (name === 'cro_learning_events') {
        return { find: () => ({
          sort() { return this; },
          limit() { return this; },
          toArray: async () => [{ kind: 'processed', sourceId, sourceType: 'posts', facts: 2 }],
        }) };
      }
      if (name === 'cro_passages') return { estimatedDocumentCount: async () => 7 };
      throw new Error(`Unexpected collection ${name}`);
    }
  };
  const previousReadyState = mongoose.connection.readyState;
  const previousDb = mongoose.connection.db;
  mongoose.connection.readyState = 1;
  mongoose.connection.db = nativeDb;
  t.after(() => {
    mongoose.connection.readyState = previousReadyState;
    mongoose.connection.db = previousDb;
  });
  const modelQuery = (result) => ({ select() { return this; }, lean: async () => result });
  t.mock.method(require('../src/models/Post'), 'find', () => modelQuery([{
    _id: sourceId, body: 'A cat is a domesticated mammal.', author: authorId,
    createdAt: new Date('2026-12-18T09:00:00Z'),
  }]));
  t.mock.method(require('../src/models/Comment'), 'find', () => modelQuery([]));
  t.mock.method(User, 'find', () => modelQuery([{ _id: authorId, name: 'Alice' }]));
  t.mock.method(require('../src/models/Community'), 'find', () => modelQuery([]));

  const monitor = await croAi.getAdminLearningMonitor();
  assert.equal(monitor.available, true);
  assert.equal(monitor.statistics.posts, 5);
  assert.equal(monitor.statistics.comments, 3);
  assert.equal(monitor.statistics.facts, 12);
  assert.equal(monitor.statistics.pendingTraining, 2);
  assert.equal(monitor.operations[0].body, 'A cat is a domesticated mammal.');
  assert.equal(monitor.operations[0].author, 'Alice');
  assert.equal(monitor.operations[0].stage, 'extracting-concepts-and-claims');
  assert.equal(monitor.operations[0].facts[0].claimStatus, 'unverified');
  assert.deepEqual(monitor.operations[0].concepts, ['Cat', 'Domesticated mammal']);
  assert.equal(monitor.operations[0].languageExample.status, 'queued');
  assert.equal(monitor.events[0].facts, 2);
  assert.equal(monitor.statistics.passages, 7);
});

test('admin learning status endpoint checks role authorization', async (t) => {
  t.mock.method(croAi, 'getAdminLearningMonitor', async () => ({ available: true, operations: [] }));
  const controller = require('../src/controllers/croController');
  const denied = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await controller.adminLearningStatus({ session: { user: { role: 'user' } } }, denied);
  assert.equal(denied.statusCode, 403);
  const authorized = {
    json(body) { this.body = body; return this; },
  };
  await controller.adminLearningStatus({ session: { user: { role: 'admin' } } }, authorized);
  assert.deepEqual(authorized.body, { ok: true, available: true, operations: [] });
});

test('clearing Cro chat removes the conversation and all saved chat jobs', async (t) => {
  const operations = [];
  t.mock.method(CroConversation, 'deleteOne', async (query) => { operations.push(['conversation', query]); return { deletedCount: 1 }; });
  t.mock.method(CroJob, 'deleteMany', async (query) => { operations.push(['jobs', query]); return { deletedCount: 1 }; });
  const response = { json(data) { this.data = data; return this; } };
  await croController.clearChat({
    session: { user: { id: 'member-id' } },
    xhr: true
  }, response);

  assert.deepEqual(response.data, { ok: true });
  assert.deepEqual(operations, [
    ['conversation', { user: 'member-id' }],
    ['jobs', { requestedBy: 'member-id', type: 'chat' }]
  ]);
});

test('Cro learning preference is saved through Settings and returns to Privacy', async (t) => {
  const saved = [];
  t.mock.method(croAi, 'setOptOut', async (userId, optOut) => { saved.push([userId, optOut]); });
  const req = { body: { optOut: 'on' }, session: { user: { id: 'member-id' } } };
  const response = { redirect(path) { this.path = path; } };
  await settingsController.setCroLearningOptOut(req, response);

  assert.deepEqual(saved, [['member-id', true]]);
  assert.deepEqual(req.session.flash, { type: 'success', message: 'Cro will no longer learn from your posts.' });
  assert.equal(response.path, '/settings/privacy');
});

test('bot flag and opt-out default to false; Cro handles are reserved usernames', () => {
  const user = new User({ name: 'A', email: 'a@b.co', password: 'x' });
  assert.equal(user.isBot, false);
  assert.equal(user.croAiOptOut, false);
  const { validateUsername } = require('../src/services/username');
  for (const name of ['cro', 'croai', 'cro_ai']) assert.notEqual(validateUsername(name).ok === true, true, name);
});

test('the /cro page renders for a member and shows the admin queue only to admins', async () => {
  const views = path.join(__dirname, '..', 'src', 'views');
  const draft = { _id: oid(), kind: 'poll', note: 'Cro wrote this.', payload: { body: 'Pick one.', pollQuestion: 'Coffee or tea?', pollOptions: ['coffee', 'tea'] } };
  const base = {
    title: 'Cro AI', pagePath: '/cro', noIndex: true, icon, csrfToken: 'tok', flash: null,
    currentUser: { id: 'u1', name: 'Test', role: 'user', wavesBalance: 0 },
    mine: [draft], history: [{ kind: 'post', status: 'published' }], jobs: [], adminQueue: [{ _id: oid(), kind: 'post', origin: 'autonomous', payload: { body: 'Hello' } }],
    online: true, enabled: true, optOut: false, replyNeedsApproval: false, communities: [], isAdmin: false
  };
  const render = (data) => ejs.renderFile(path.join(views, 'pages', 'cro.ejs'), data, { views: [views] });
  const member = await render(base);
  assert.match(member, /Approve and publish/);
  assert.match(member, /Talk to Cro/);
  assert.match(member, /Coffee or tea\?/);
  assert.doesNotMatch(member, /id="admin"/);
  assert.doesNotMatch(member, /Learning and privacy/);
  const admin = await render({ ...base, isAdmin: true, currentUser: { ...base.currentUser, role: 'admin' } });
  assert.match(admin, /id="admin"/);
  assert.match(admin, /id="admin-live-learning"/);
  assert.match(admin, /data-cro-learning-monitor/);
  assert.match(admin, /\/cro\/admin\/learning\/status/);
  assert.doesNotMatch(member, /id="admin-live-learning"/);
  const withChat = await render({ ...base, chatConversation: { messages: [] }, jobs: [{ _id: oid(), request: { kind: 'post', topic: 'A topic' }, status: 'processing', createdAt: new Date() }] });
  assert.match(withChat, /Clear chat/);
  assert.match(withChat, /data-cro-job-id=/);
  const withFailure = await render({ ...base, failedJobs: [{ request: { kind: 'post', topic: 'A topic' }, error: 'Worker unavailable', updatedAt: new Date() }] });
  assert.match(withFailure, /Couldn't finish/);
  assert.match(withFailure, /Worker unavailable/);
});
