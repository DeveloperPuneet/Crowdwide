'use strict';
// Everything Cro AI reads from and writes to Crowdwide's MongoDB (through the app's existing connection).
//
// Reads: public posts and comments (to learn from and to give context), the Cro AI account, site word limits.
// Writes: only its own collections: crojobs, croactions, crostates, croconversations, cro_*.
// Cro never writes posts or comments directly; src/services/croAi.js publishes approved actions through the
// normal code so counts, notifications and search all stay correct.
const crypto = require('crypto');
const { ObjectId } = require('mongoose').mongo;
const { short } = require('./text');
const { KnowledgeEngine } = require('./knowledge');

const DEFAULT_POST_WORDS = 60;
const DEFAULT_ARTICLE_WORDS = 300;
const SOURCE_FIELDS = { body: 1, createdAt: 1, updatedAt: 1, revision: 1, hashtags: 1, type: 1, poll: 1, author: 1, post: 1, community: 1, status: 1 };
const POST_TYPES = ['post', 'article', 'poll'];
const CACHE_MS = 60 * 1000;

const oid = (value) => {
  if (value instanceof ObjectId) return value;
  try { return value && ObjectId.isValid(String(value)) ? new ObjectId(String(value)) : null; } catch { return null; }
};
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const sleepless = () => new Date();

class Store {
  constructor(db) {
    this.db = db;
    this.c = (n) => db.collection(n);
    this.knowledge = new KnowledgeEngine(db);
    this.croId = null;
    this.authorCache = new Map();    // id -> { ok, at }
    this.communityCache = new Map(); // id -> { priv, at }
  }

  async init() {
    await Promise.all([
      this.c('crolearnedsources').createIndex({ kind: 1, sourceId: 1 }, { unique: true }).catch(() => {}),
      this.c('crolearnedsources').createIndex({ learnedAt: -1 }).catch(() => {}),
      this.c('cro_learning_checkpoints').createIndex({ kind: 1 }, { unique: true }).catch(() => {}),
      this.c('crojobs').createIndex({ status: 1, createdAt: 1 }).catch(() => {})
    ]);
    await this.knowledge.ensureIndexes();
    await this.knowledge.seedIdentity();
  }

  // ------------------------------------------------------------------ the Cro AI account
  async croUserId(email) {
    if (this.croId) return this.croId;
    const user = await this.c('users').findOne({ email: String(email).toLowerCase(), isBot: true }, { projection: { _id: 1 } });
    if (user) this.croId = user._id;
    return this.croId;
  }

  // ------------------------------------------------------------------ job queue
  async claimJob(maxAttempts = 3, lockSeconds = 180) {
    const now = new Date();
    return this.c('crojobs').findOneAndUpdate(
      { attempts: { $lt: maxAttempts }, $or: [{ status: 'pending' }, { status: 'processing', lockedUntil: { $lt: now } }] },
      { $set: { status: 'processing', lockedUntil: new Date(now.getTime() + lockSeconds * 1000), updatedAt: now }, $inc: { attempts: 1 } },
      { sort: { createdAt: 1 }, returnDocument: 'after' });
  }

  async finishJob(jobId, status, { actionId = null, error = '' } = {}) {
    const set = { status, updatedAt: new Date(), lockedUntil: null };
    if (actionId) set.action = actionId;
    if (error) set.error = String(error).slice(0, 500);
    await this.c('crojobs').updateOne({ _id: jobId }, { $set: set });
  }

  async failExhaustedJobs(maxAttempts = 3) {
    const now = new Date();
    const r = await this.c('crojobs').updateMany({ status: 'processing', attempts: { $gte: maxAttempts }, lockedUntil: { $lt: now } },
      { $set: { status: 'failed', error: 'Cro AI could not finish this request.', updatedAt: now } });
    return r.modifiedCount || 0;
  }

  pendingJobCount() { return this.c('crojobs').countDocuments({ status: { $in: ['pending', 'processing'] } }); }

  // ------------------------------------------------------------------ actions
  async insertAction(doc) {
    const now = new Date();
    const r = await this.c('croactions').insertOne({ ...doc, status: doc.status || 'proposed', createdAt: now, updatedAt: now, __v: 0 });
    return r.insertedId;
  }
  async hasOpenAction({ origin, mode = 'self' }) {
    return (await this.c('croactions').countDocuments({ origin, mode, status: { $in: ['proposed', 'approved', 'publishing'] } }, { limit: 1 })) > 0;
  }
  async lastActionTime({ origin }) {
    const d = await this.c('croactions').findOne({ origin }, { projection: { createdAt: 1 }, sort: { createdAt: -1 } });
    return d ? d.createdAt : null;
  }

  // ------------------------------------------------------------------ reading content for replies
  async getPost(id) {
    const pid = oid(id); if (!pid) return null;
    const post = await this.c('posts').findOne({ _id: pid });
    if (post) post._authorName = await this.name(post.author);
    return post;
  }
  async getComment(id) {
    const cid = oid(id); if (!cid) return null;
    const c = await this.c('comments').findOne({ _id: cid });
    if (c) c._authorName = await this.name(c.author);
    return c;
  }
  async name(userId) {
    const u = userId ? await this.c('users').findOne({ _id: userId }, { projection: { name: 1 } }) : null;
    return (u && u.name) || 'a member';
  }

  // ------------------------------------------------------------------ chat history (the last N finished question/answer pairs)
  async conversationContext(conversationId, limit = 3) {
    const cid = oid(conversationId); if (!cid) return [];
    const row = (await this.c('croconversations').findOne({ _id: cid }, { projection: { messages: 1 } })) || {};
    const usersByJob = new Map(); const legacy = []; const pairs = [];
    for (const m of row.messages || []) {
      const jobId = m.job ? String(m.job) : '';
      if (m.role === 'user') { if (jobId) usersByJob.set(jobId, m); else legacy.push(m); continue; }
      if (m.role !== 'assistant') continue;
      let q;
      if (jobId) { q = usersByJob.get(jobId); usersByJob.delete(jobId); } else q = legacy.shift();
      if (q && q.content && m.content) pairs.push({ question: short(q.content, 300), answer: short(m.content, 500) });
    }
    const n = Math.max(0, Math.floor(limit));
    return n ? pairs.slice(-n) : [];
  }

  async appendAssistantMessage(conversationId, text, confidence = '', jobId = null) {
    const cid = oid(conversationId); if (!cid) return;
    const message = { _id: new ObjectId(), role: 'assistant', content: String(text).slice(0, 4000), confidence: String(confidence).slice(0, 60), createdAt: new Date() };
    const j = oid(jobId); if (j) message.job = j;
    await this.c('croconversations').updateOne({ _id: cid }, { $push: { messages: { $each: [message], $slice: -200 } }, $set: { updatedAt: new Date() } });
  }

  // ------------------------------------------------------------------ what Cro may learn from
  async _authorsOk(ids) {
    const now = Date.now(); const need = [];
    for (const id of ids) { const hit = this.authorCache.get(String(id)); if (!hit || now - hit.at > CACHE_MS) need.push(id); }
    if (need.length) {
      const rows = await this.c('users').find({ _id: { $in: need } }, { projection: { isBot: 1, privacy: 1, croAiOptOut: 1 } }).toArray();
      const found = new Map(rows.map((r) => [String(r._id), r]));
      for (const id of need) {
        const u = found.get(String(id));
        this.authorCache.set(String(id), { at: now, ok: Boolean(u) && !u.isBot && !u.croAiOptOut && u.privacy !== 'followers' });
      }
      if (this.authorCache.size > 5000) this.authorCache.clear();
    }
    return new Set(ids.filter((id) => this.authorCache.get(String(id))?.ok).map(String));
  }

  async _communitiesPublic(ids) {
    const uniq = [...new Set(ids.filter(Boolean).map(String))];
    const now = Date.now(); const need = uniq.filter((id) => { const h = this.communityCache.get(id); return !h || now - h.at > CACHE_MS; });
    if (need.length) {
      const rows = await this.c('communities').find({ _id: { $in: need.map(oid).filter(Boolean) }, isPrivate: true }, { projection: { _id: 1 } }).toArray();
      const priv = new Set(rows.map((r) => String(r._id)));
      for (const id of need) this.communityCache.set(id, { at: now, priv: priv.has(id) });
      if (this.communityCache.size > 5000) this.communityCache.clear();
    }
    return new Set(uniq.filter((id) => !this.communityCache.get(id)?.priv));
  }

  // Keep only rows Cro is allowed to learn from (public, published, author not opted out / bot / followers-only).
  async filterEligible(kind, rows) {
    if (!rows.length) return [];
    const posts = kind === 'posts' ? rows : (await this.c('posts').find({ _id: { $in: [...new Set(rows.map((r) => String(r.post)))].map(oid).filter(Boolean) }, status: 'published' },
      { projection: { author: 1, community: 1 } }).toArray());
    const postMap = new Map(posts.map((p) => [String(p._id), p]));
    const authors = await this._authorsOk([...new Set([...rows.map((r) => r.author), ...(kind === 'comments' ? posts.map((p) => p.author) : [])].filter(Boolean))]);
    const publicCommunities = await this._communitiesPublic(posts.map((p) => p.community));
    return rows.filter((row) => {
      if (!row.author || !authors.has(String(row.author)) || typeof row.body !== 'string' || !row.body) return false;
      const parent = kind === 'posts' ? row : postMap.get(String(row.post));
      if (!parent || !authors.has(String(parent.author))) return false;
      if (kind === 'posts' && (row.status && row.status !== 'published')) return false;
      return !parent.community || publicCommunities.has(String(parent.community));
    });
  }

  // Recheck visibility and opt-out immediately before a source is used.
  async sourceIsEligible(kind, sourceId) {
    this.authorCache.clear(); this.communityCache.clear(); // never act on a stale privacy answer
    let row;
    if (kind === 'posts') row = await this.c('posts').findOne({ _id: sourceId, status: 'published', type: { $in: POST_TYPES }, body: { $type: 'string', $ne: '' } });
    else if (kind === 'comments') row = await this.c('comments').findOne({ _id: sourceId, body: { $type: 'string', $ne: '' } });
    if (!row) return null;
    return (await this.filterEligible(kind, [row])).length ? row : null;
  }

  _cursorQuery(cursor) {
    if (!cursor?.createdAt) return {};
    return cursor.sourceId
      ? { $or: [{ createdAt: { $gt: cursor.createdAt } }, { createdAt: cursor.createdAt, _id: { $gt: cursor.sourceId } }] }
      : { createdAt: { $gt: cursor.createdAt } };
  }

  async getCursor(kind) { return this.c('cro_learning_checkpoints').findOne({ kind: `cursor-${kind}` }); }
  async setCursor(kind, fields) {
    await this.c('cro_learning_checkpoints').updateOne({ kind: `cursor-${kind}` }, { $set: { kind: `cursor-${kind}`, ...fields, updatedAt: new Date() } }, { upsert: true });
  }

  // First run: learn from the newest N posts forward (not all history). Migrates an older watermark if one exists.
  async initCursors(maxPosts) {
    let posts = await this.getCursor('posts');
    if (!posts) {
      const legacy = await this.c('cro_learning_checkpoints').findOne({ kind: 'watermark-posts' });
      let floor = legacy?.createdAt;
      if (!floor) {
        const base = { status: 'published', type: { $in: POST_TYPES } };
        if (maxPosts > 0) {
          const nth = await this.c('posts').find(base, { projection: { createdAt: 1 } }).sort({ createdAt: -1 }).skip(maxPosts - 1).limit(1).toArray();
          floor = nth[0] ? new Date(nth[0].createdAt.getTime() - 1) : new Date(0);
        } else floor = new Date();
      }
      const total = await this.c('posts').countDocuments({ status: 'published', type: { $in: POST_TYPES }, createdAt: { $gt: floor } });
      await this.setCursor('posts', { createdAt: floor, sourceId: null, total, done: 0, floor });
      posts = await this.getCursor('posts');
    }
    let comments = await this.getCursor('comments');
    if (!comments) {
      const legacy = await this.c('cro_learning_checkpoints').findOne({ kind: 'watermark-comments' });
      const floor = legacy?.createdAt || posts.floor || posts.createdAt;
      const total = await this.c('comments').countDocuments({ createdAt: { $gt: floor } });
      await this.setCursor('comments', { createdAt: floor, sourceId: null, total, done: 0, floor });
      comments = await this.getCursor('comments');
    }
    return { posts, comments };
  }

  // The next raw rows after the cursor (eligibility is applied by the caller; the cursor always moves past every raw row).
  async rawSlice(kind, cursor, limit) {
    const base = kind === 'posts' ? { status: 'published', type: { $in: POST_TYPES }, body: { $type: 'string', $ne: '' } } : { body: { $type: 'string', $ne: '' } };
    const query = { ...base, ...this._cursorQuery(cursor) };
    return this.c(kind).find(query, { projection: SOURCE_FIELDS }).sort({ createdAt: 1, _id: 1 }).limit(limit).toArray();
  }

  async remainingEstimate(kind, cursor) {
    const base = kind === 'posts' ? { status: 'published', type: { $in: POST_TYPES } } : {};
    return this.c(kind).countDocuments({ ...base, ...this._cursorQuery(cursor) }, { limit: 100000 });
  }

  async editedPostsSlice(cursorAtLimit, limit) {
    let cp = await this.c('cro_learning_checkpoints').findOne({ kind: 'posts-edits' });
    if (!cp) {
      cp = { kind: 'posts-edits', cursorAt: new Date(), sourceId: null, updatedAt: new Date() };
      await this.c('cro_learning_checkpoints').updateOne({ kind: 'posts-edits' }, { $setOnInsert: cp }, { upsert: true });
    }
    const query = { status: 'published', type: { $in: POST_TYPES }, body: { $type: 'string', $ne: '' }, createdAt: { $lte: cursorAtLimit },
      ...(cp.sourceId ? { $or: [{ updatedAt: { $gt: cp.cursorAt } }, { updatedAt: cp.cursorAt, _id: { $gt: cp.sourceId } }] } : { updatedAt: { $gt: cp.cursorAt } }) };
    const rows = await this.c('posts').find(query, { projection: SOURCE_FIELDS }).sort({ updatedAt: 1, _id: 1 }).limit(limit).toArray();
    if (!rows.length) return { rows: [], advance: async () => {} };
    const learned = await this.c('crolearnedsources').find({ kind: 'posts', sourceId: { $in: rows.map((r) => r._id) } }, { projection: { sourceId: 1, revision: 1 } }).toArray();
    const seen = new Map(learned.map((l) => [String(l.sourceId), l]));
    // Likes/views also bump updatedAt; only a changed revision (an actual edit) is worth re-reading.
    const edited = rows.filter((r) => { const l = seen.get(String(r._id)); return l && Number(l.revision || 0) !== Number(r.revision || 0); });
    const last = rows[rows.length - 1];
    return { rows: edited, advance: () => this.c('cro_learning_checkpoints').updateOne({ kind: 'posts-edits' },
      { $set: { cursorAt: last.updatedAt || last.createdAt, sourceId: last._id, updatedAt: new Date() } }, { upsert: true }) };
  }

  learnedSourceCount(kind) { return this.c('crolearnedsources').countDocuments({ kind }); }

  async recordLearnedSource(kind, row) {
    await this.c('crolearnedsources').updateOne({ kind, sourceId: row._id },
      { $set: { kind, sourceId: row._id, author: row.author, postId: kind === 'comments' ? row.post : row._id, sourceCreatedAt: row.createdAt,
        revision: row.revision || 0, learnedAt: new Date() } }, { upsert: true });
  }

  async trendingHashtags({ days = 7, limit = 8, minUses = 2 } = {}) {
    const since = new Date(Date.now() - days * 86400000);
    const rows = await this.c('posts').aggregate([
      { $match: { status: 'published', createdAt: { $gte: since }, hashtags: { $exists: true, $ne: [] } } },
      { $project: { author: 1, community: 1, hashtags: 1 } }, { $limit: 3000 }
    ]).toArray();
    const ok = await this._authorsOk([...new Set(rows.map((r) => r.author).filter(Boolean))]);
    const pub = await this._communitiesPublic(rows.map((r) => r.community));
    const counts = new Map();
    for (const r of rows) {
      if (!ok.has(String(r.author)) || (r.community && !pub.has(String(r.community)))) continue;
      for (const t of new Set(r.hashtags || [])) counts.set(t, (counts.get(t) || 0) + 1);
    }
    return [...counts.entries()].filter(([, n]) => n >= minUses).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, limit);
  }

  async wordLimits() {
    const doc = (await this.c('sitesettings').findOne({})) || {};
    return { post: Number(doc.postWordLimit) || DEFAULT_POST_WORDS, article: Number(doc.articleWordLimit) || DEFAULT_ARTICLE_WORDS };
  }

  // ------------------------------------------------------------------ learning jobs (what the admin watches)
  async setLearningStage(sourceType, row, stage) {
    const now = new Date();
    await this.c('cro_learning_jobs').updateOne({ sourceType, sourceId: row._id }, {
      $set: { sourceType, sourceId: row._id, status: 'processing', stage, stageStartedAt: now, updatedAt: now, authorId: row.author,
        postId: sourceType === 'comments' ? row.post : row._id, sourceCreatedAt: row.createdAt, sourceUpdatedAt: row.updatedAt,
        contentType: row.type || (sourceType === 'comments' ? 'comment' : 'post'), error: '' },
      $setOnInsert: { attempts: 0, createdAt: now } }, { upsert: true });
  }
  async finishLearningJob(sourceType, sourceId, status, result = {}) {
    const now = new Date();
    await this.c('cro_learning_jobs').updateOne({ sourceType, sourceId },
      { $set: { status, stage: status, result, processedAt: now, updatedAt: now, stageStartedAt: now } }, { upsert: status !== 'done' ? true : false });
  }
  async retryLearningJob(sourceType, sourceId, { maxAttempts = 3, error = '' } = {}) {
    const now = new Date();
    const job = (await this.c('cro_learning_jobs').findOne({ sourceType, sourceId }, { projection: { attempts: 1 } })) || {};
    const attempts = Number(job.attempts || 0) + 1;
    const status = attempts >= maxAttempts ? 'failed' : 'retry';
    const retryAt = status === 'failed' ? null : new Date(now.getTime() + Math.min(15, 2 ** Math.max(0, attempts - 1)) * 60000);
    await this.c('cro_learning_jobs').updateOne({ sourceType, sourceId }, { $set: { status, attempts, retryAt, error: String(error).slice(0, 500), updatedAt: now } });
    return status;
  }
  dueLearningRetries(limit = 3, staleSeconds = 180) {
    const now = new Date();
    return this.c('cro_learning_jobs').find({ $or: [
      { status: 'retry', $or: [{ retryAt: { $lte: now } }, { retryAt: null }] },
      { status: 'processing', updatedAt: { $lte: new Date(now.getTime() - staleSeconds * 1000) } }] }).sort({ retryAt: 1 }).limit(limit).toArray();
  }

  // Remove knowledge whose source post/comment was deleted or is no longer eligible (a bounded slice per call).
  async reconcileMissingSources(limit = 50, { silent = false } = {}) {
    let changed = 0;
    const cp = await this.c('cro_learning_checkpoints').findOne({ kind: 'reconcile' });
    const query = { status: { $in: ['processed', 'duplicate'] }, ...(cp?.lastId ? { _id: { $gt: cp.lastId } } : {}) };
    const sources = await this.c('cro_sources').find(query).sort({ _id: 1 }).limit(limit).toArray();
    for (const s of sources) {
      if (await this.sourceIsEligible(s.sourceType, s.sourceId)) continue;
      await this.knowledge.markUnavailable(s.sourceType, s.sourceId);
      const now = new Date();
      await this.c('cro_learning_jobs').updateOne({ sourceType: s.sourceType, sourceId: s.sourceId }, { $set: { status: 'obsolete', updatedAt: now } });
      await this.c('cro_training_examples').updateOne({ sourceType: s.sourceType, sourceId: s.sourceId }, { $set: { status: 'obsolete', updatedAt: now }, $unset: { text: '' } });
      if (!silent) await this.requestRebuild('source-became-ineligible');
      changed += 1;
    }
    const done = sources.length < limit;
    await this.c('cro_learning_checkpoints').updateOne({ kind: 'reconcile' },
      { $set: { kind: 'reconcile', lastId: done ? null : sources[sources.length - 1]._id, updatedAt: new Date() } }, { upsert: true });
    return { changed, done };
  }

  // ------------------------------------------------------------------ neural-model training queue
  async queueTrainingExample(kind, sourceId, author, text) {
    const digest = sha(text);
    const existing = await this.c('cro_training_examples').findOne({ sourceType: kind, sourceId });
    if (existing && existing.contentHash === digest) return false;
    if (existing && ['trained', 'processing'].includes(existing.status)) await this.requestRebuild('source-updated-after-training');
    const now = new Date();
    await this.c('cro_training_examples').updateOne({ sourceType: kind, sourceId }, {
      $set: { sourceType: kind, sourceId, authorId: author, contentHash: digest, text, status: 'queued', attempts: 0, retryAt: null, lockUntil: null, updatedAt: now },
      $setOnInsert: { createdAt: now } }, { upsert: true });
    return true;
  }

  async claimTrainingExamples(limit = 4, maxAttempts = 3, lockSeconds = 180) {
    const now = new Date(); const col = this.c('cro_training_examples');
    await col.updateMany({ status: 'processing', attempts: { $gte: maxAttempts }, lockUntil: { $lt: now } },
      { $set: { status: 'failed', error: 'Cro could not finish this training batch.', updatedAt: now }, $unset: { text: '' } });
    const claimed = [];
    while (claimed.length < limit) {
      const row = await col.findOneAndUpdate({ attempts: { $lt: maxAttempts }, $or: [
        { status: 'queued', $or: [{ retryAt: null }, { retryAt: { $lte: now } }] }, { status: 'processing', lockUntil: { $lt: now } }] },
      { $set: { status: 'processing', lockUntil: new Date(now.getTime() + lockSeconds * 1000), updatedAt: now }, $inc: { attempts: 1 } },
      { sort: { createdAt: 1 }, returnDocument: 'after' });
      if (!row) break;
      claimed.push(row);
    }
    return claimed;
  }

  async finishTrainingExample(id, status, { maxAttempts = 3, error = '' } = {}) {
    const col = this.c('cro_training_examples');
    const row = (await col.findOne({ _id: id }, { projection: { attempts: 1 } })) || {};
    const attempts = Number(row.attempts || 0); const now = new Date();
    if (status === 'retry' && attempts < maxAttempts) {
      await col.updateOne({ _id: id }, { $set: { status: 'queued', retryAt: new Date(now.getTime() + Math.min(15, 2 ** Math.max(0, attempts - 1)) * 60000), lockUntil: null, error: String(error).slice(0, 500), updatedAt: now } });
      return 'queued';
    }
    const terminal = status === 'retry' ? 'failed' : status;
    await col.updateOne({ _id: id }, { $set: { status: terminal, lockUntil: null, retryAt: null, updatedAt: now, ...(error ? { error: String(error).slice(0, 500) } : {}) }, $unset: { text: '' } });
    return terminal;
  }

  // ------------------------------------------------------------------ heartbeat, rebuild flag, housekeeping
  async heartbeat(fields) {
    const now = new Date();
    await this.c('crostates').updateOne({ _id: 'status' }, { $set: { ...fields, heartbeatAt: now, updatedAt: now } }, { upsert: true });
  }
  async requestRebuild(reason) {
    const now = new Date();
    await this.c('crostates').updateOne({ _id: 'status' }, { $set: { rebuildRequired: true, rebuildReason: String(reason).slice(0, 120), rebuildRequestedAt: now, updatedAt: now } }, { upsert: true });
  }
  async clearRebuild() {
    await this.c('crostates').updateOne({ _id: 'status' }, { $set: { rebuildRequired: false, rebuildReason: '', updatedAt: new Date() } }, { upsert: true });
  }
  async rebuildState() {
    const s = await this.c('crostates').findOne({ _id: 'status' }, { projection: { rebuildRequired: 1, rebuildReason: 1 } });
    return Boolean(s?.rebuildRequired);
  }
  // Re-queue every already-trained example so a fresh model learns only from what is still eligible.
  async requeueAllTraining() {
    const r = await this.c('cro_training_examples').updateMany({ status: { $in: ['trained', 'rejected', 'skipped', 'failed'] } },
      { $set: { status: 'queued', attempts: 0, retryAt: null, lockUntil: null, updatedAt: new Date() } });
    return r.modifiedCount || 0;
  }

  async housekeeping() {
    const cutoff = new Date(Date.now() - 14 * 86400000);
    const jobs = await this.c('cro_learning_jobs').deleteMany({ status: { $in: ['done', 'skipped', 'obsolete'] }, updatedAt: { $lt: cutoff } });
    const examples = await this.c('cro_training_examples').deleteMany({ status: { $in: ['obsolete', 'failed'] }, updatedAt: { $lt: cutoff } });
    const keep = await this.c('cro_model_state').findOne({ _id: 'language' });
    const models = await this.c('cro_neural_models').find({ name: 'cro-language' }, { projection: { _id: 1 } }).sort({ createdAt: -1, _id: -1 }).toArray();
    const drop = models.slice(3).map((m) => m._id).filter((id) => !keep || String(id) !== String(keep.modelId));
    if (drop.length) await this.c('cro_neural_models').deleteMany({ _id: { $in: drop } });
    return { jobs: jobs.deletedCount || 0, examples: examples.deletedCount || 0, models: drop.length };
  }

  async counts() {
    const est = (n) => this.c(n).estimatedDocumentCount();
    const [facts, passages, concepts, relationships] = await Promise.all([est('cro_facts'), est('cro_passages'), est('cro_concepts'), est('cro_relationships')]);
    return { facts, passages, concepts, relationships };
  }
}

module.exports = { Store, oid, ObjectId, sleepless };
