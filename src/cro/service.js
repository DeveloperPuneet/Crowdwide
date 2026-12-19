'use strict';
// The Cro AI worker logic: answers pings, chats, drafts for members, learns from public posts, trains its
// small model and proposes its own content. Every output is a document in `croactions`; the website decides
// whether it publishes straight away (replies to a ping) or waits for a human (drafts, Cro's own posts).
const crypto = require('crypto');
const { classify } = require('./intent');
const { questionTopic } = require('./knowledge');
const { Writer } = require('./writer');
const { cleanForLearning, sanitizePublic, stripHandles, trimWords, wordCount, short } = require('./text');
const { oid } = require('./store');
const logger = require('../services/logger');

const HELP = 'I\'m Cro AI. Ask me a question (“@cro what is a cat?”), maths, or to “summarize”, “rephrase”, or “is this true?” on a post. I can also “write a post / article / poll about …” for you: you approve it before it goes live. I only know what people have posted on Crowdwide, and I say so when I don\'t know.';
const LEARN_REFUSED = "I can't be taught by messages, because anyone could then teach me wrong things. I learn from public posts.";
const LIMITS_NOTE = 'I could not find anything in this to work with.';
const REFERENCES = /\b(?:it|they|them|this|that|those|these|he|she|him|her)\b/i;
const IGNORED_TOPIC_WORDS = new Set(['it', 'its', 'itself', 'they', 'them', 'their', 'theirs', 'themselves', 'this', 'that', 'those', 'these', 'he', 'she', 'him', 'her', 'his', 'hers']);
const yieldLoop = () => new Promise((resolve) => setImmediate(resolve));
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const rep = (text, extra = {}) => ({ text, ok: true, kind: 'answer', confidence: 'unknown', ...extra });

class CroService {
  constructor({ cfg, store, brain }) {
    this.cfg = cfg; this.store = store; this.brain = brain;
    this.writer = new Writer(brain, store);
    this.started = new Date();
    this.backlog = true;
    this.lastLearnCheck = 0;
    this.awaitingCheckpoint = [];     // training examples trained in memory, saved with the next checkpoint
    this.activity = { phase: 'starting', label: 'Starting up', since: new Date() };
    this.recent = [];                 // timestamps of learned sources (throughput)
    this.lastError = null;
    this.paused = '';
    this.remaining = { posts: 0, comments: 0 };
    this.cursors = null;
    this.lastHousekeeping = 0;
    this.lastRebuildCheck = 0;
    this.rebuilding = false;
    this.lastAutopostCheck = 0;
    this.totals = { learned: 0, trained: 0, jobs: 0 };
  }

  setActivity(phase, label, extra = {}) { this.activity = { phase, label, since: new Date(), ...extra }; }
  setPaused(reason) { if (this.paused !== reason) { this.paused = reason; if (reason) this.setActivity('paused', `Background learning paused: ${reason}`); } }
  noteLearned() { const now = Date.now(); this.recent.push(now); this.totals.learned += 1; while (this.recent.length && now - this.recent[0] > 600000) this.recent.shift(); }
  throughputPerMin() { const now = Date.now(); return Math.round((this.recent.filter((t) => now - t < 600000).length / 10) * 10) / 10; }

  // ================================================================== jobs (people are waiting: never throttled)
  async processJobs(limit = 10) {
    const croId = await this.store.croUserId(this.cfg.croEmail);
    if (!croId) return 0;
    await this.store.failExhaustedJobs(this.cfg.maxJobAttempts);
    let done = 0;
    while (done < limit) {
      const job = await this.store.claimJob(this.cfg.maxJobAttempts);
      if (!job) break;
      this.setActivity('answering', `Answering a ${job.type === 'chat' ? 'chat message' : job.type === 'draft' ? 'draft request' : 'ping'}`);
      try { await this.processJob(job, croId); this.totals.jobs += 1; } catch (error) {
        logger.error(`Cro job ${job._id} failed`, error);
        this.lastError = { at: new Date(), message: `${error.name}: ${error.message}`.slice(0, 200) };
        await this.store.finishJob(job._id, (job.attempts || 1) >= this.cfg.maxJobAttempts ? 'failed' : 'pending', { error: error.name });
      }
      done += 1;
      await yieldLoop();
    }
    if (done) this.setActivity('idle', 'Waiting for work');
    return done;
  }

  async processJob(job, croId) {
    if (job.type === 'draft') return this.draftJob(job);
    if (job.type === 'chat') return this.chatJob(job);
    return this.mentionJob(job, croId);
  }

  // ------------------------------------------------------------------ private chat on /cro (remembers the last 3 exchanges)
  async chatJob(job) {
    const question = sanitizePublic(String(job.text || ''), 1800);
    if (!question) return this.store.finishJob(job._id, 'failed', { error: 'Please enter a message.' });
    const exchanges = await this.store.conversationContext(job.conversation, 3);
    let context = ''; let prompt = question;
    const continues = REFERENCES.test(question) || /^\s*(?:what|how)\s+about\b/i.test(question) || /^\s*(?:and|also)\b/i.test(question);
    if (exchanges.length && continues) context = exchanges.map((e) => `User: ${e.question}\nCro: ${e.answer}`).join('\n');
    if (exchanges.length && REFERENCES.test(question)) {
      let prior = '';
      for (const e of [...exchanges].reverse()) { const c = questionTopic(e.question); if (c && !c.split(' ').some((w) => IGNORED_TOPIC_WORDS.has(w))) { prior = c; break; } }
      if (prior) prompt = question.replace(REFERENCES, prior);
    }
    const reply = await this.brain.converse(prompt, { context });
    const answer = reply.text || "I don't know that yet. I can answer questions supported by what people have posted on Crowdwide.";
    await this.store.appendAssistantMessage(job.conversation, answer, reply.confidence, job._id);
    await this.store.finishJob(job._id, 'done');
  }

  // ------------------------------------------------------------------ "write me a post/article/poll" from the /cro page
  async draftJob(job) {
    const req = job.request || {};
    const draft = await this.writer.draft(String(req.kind || 'post'), String(req.topic || ''));
    if (!draft.ok) return this.store.finishJob(job._id, 'failed', { error: draft.error });
    const actionId = await this.store.insertAction(this.draftAction(draft, job.requestedBy, job, req.community));
    return this.store.finishJob(job._id, 'done', { actionId });
  }

  draftAction(draft, requester, job, community = null) {
    const payload = { body: draft.body };
    if (draft.kind === 'poll') { payload.pollQuestion = draft.pollQuestion; payload.pollOptions = draft.pollOptions; }
    if (community) payload.community = community;
    return { kind: draft.kind, mode: 'for_user', origin: 'draft_request', actor: requester, requestedBy: requester, approver: requester,
      job: job ? job._id : null, target: {}, payload, note: draft.note, confidence: 'draft' };
  }

  // ------------------------------------------------------------------ a ping in a post or comment
  async mentionJob(job, croId) {
    const post = await this.store.getPost(job.post);
    const comment = job.comment ? await this.store.getComment(job.comment) : null;
    if (!post) return this.store.finishJob(job._id, 'skipped', { error: 'The post is gone.' });
    const command = stripHandles(job.text || '');
    const intent = classify(command);
    const postText = cleanForLearning(post.body || '', { minChars: 1 }) || post.body || '';
    const requester = job.requestedBy;
    if (intent.name === 'draft') return this.draftFromPing(job, intent, requester, post, comment, croId);
    if (intent.name === 'thanks') {
      const action = this.baseAction('like', croId, requester, job, post, comment);
      return this.finish(job, action);
    }
    const reply = await this.answer(intent, command, postText);
    let body = reply.text || HELP;
    let delivery = intent.delivery;
    if (delivery === 'quote_post' && !reply.ok) delivery = 'comment'; // never repost a non-answer
    if (delivery === 'quote_post' || delivery === 'reply_post') body = trimWords(body, (await this.store.wordLimits()).post);
    else body = sanitizePublic(body, this.cfg.maxReplyChars);
    const action = this.baseAction(delivery, croId, requester, job, post, comment);
    action.payload = { body }; action.note = intent.name; action.confidence = reply.confidence;
    return this.finish(job, action);
  }

  async draftFromPing(job, intent, requester, post, comment, croId) {
    const draft = await this.writer.draft(intent.draftKind, intent.topic);
    if (draft.ok) return this.finish(job, this.draftAction(draft, requester, job, post?.community));
    const action = this.baseAction('comment', croId, requester, job, post, comment);
    action.payload = { body: sanitizePublic(`I couldn't draft that. ${draft.error}`, this.cfg.maxReplyChars) };
    action.note = 'draft_failed'; action.confidence = 'unknown';
    return this.finish(job, action);
  }

  baseAction(kind, croId, requester, job, post, comment) {
    const target = { post: post._id }; if (comment) target.comment = comment._id;
    return { kind, mode: 'self', origin: 'ping', actor: croId, requestedBy: requester, approver: null, job: job._id, target, payload: {}, note: '', confidence: '' };
  }

  async finish(job, action) {
    const actionId = await this.store.insertAction(action);
    await this.store.finishJob(job._id, 'done', { actionId });
  }

  async answer(intent, command, postText) {
    const brain = this.brain;
    const context = wordCount(intent.text) >= 6 ? intent.text : postText;
    if (intent.name === 'empty' || intent.name === 'summarize') return wordCount(context) < 6 ? rep(HELP, { ok: false, kind: 'help' }) : brain.summarize(context);
    if (intent.name === 'rephrase') return wordCount(context) >= 3 ? brain.rephrase(context) : rep(LIMITS_NOTE, { ok: false });
    if (intent.name === 'check') return wordCount(context) >= 3 ? brain.checkClaims(context) : rep(LIMITS_NOTE, { ok: false });
    if (intent.name === 'greeting') return rep(`Hi! ${HELP}`, { kind: 'greeting', confidence: 'stated' });
    if (intent.name === 'refuse_learn') return rep(LEARN_REFUSED, { kind: 'refuse', confidence: 'stated' });
    if (intent.name === 'ask') {
      const r = await brain.converse(intent.question || intent.topic);
      if (!r.text) return rep(HELP, { ok: false, kind: 'help' });
      if (!r.ok) return rep(this.dontKnow(r.text, intent.topic), { ok: false, kind: r.kind });
      return r;
    }
    return rep(HELP, { ok: false, kind: 'help' });
  }

  dontKnow(text) {
    text = String(text).trim();
    if (/^(i don't know|i do not know|i can't|i couldn't|i need to know)/i.test(text)) return text;
    return `I don't know that yet. I only say what I can prove, compute or look up. ${short(text, 200)}`.trim();
  }

  // ================================================================== learning (slow, paced, resumable)
  async learnOne(kind, row) {
    this.setActivity('learning', `Reading a ${kind === 'comments' ? 'comment' : row.type || 'post'} and extracting facts`, { sourceType: kind, sourceId: String(row._id) });
    await this.store.setLearningStage(kind, row, 'extracting-concepts-and-claims');
    const text = cleanForLearning(row.body || '');
    if (!text) { await this.store.finishLearningJob(kind, row._id, 'skipped'); return false; }
    try {
      const result = await this.store.knowledge.extract(text, kind, row._id, row.author, 'user-generated');
      await this.store.recordLearnedSource(kind, row);
      if (kind === 'posts' && !result.duplicate) await this.store.queueTrainingExample(kind, row._id, row.author, text);
      await this.store.finishLearningJob(kind, row._id, 'done', result);
      this.noteLearned();
      return true;
    } catch (error) {
      const status = await this.store.retryLearningJob(kind, row._id, { maxAttempts: this.cfg.learningJobAttempts, error: `${error.name}: ${error.message}` });
      logger.warn(`Cro learning ${kind} ${row._id} ended in ${status}: ${error.message}`);
      this.lastError = { at: new Date(), message: `${error.name}: ${error.message}`.slice(0, 200) };
      return false;
    }
  }

  async processLearningRetries() {
    for (const job of await this.store.dueLearningRetries(3)) {
      const kind = String(job.sourceType || '');
      const row = await this.store.sourceIsEligible(kind, job.sourceId);
      if (!row) {
        await this.store.knowledge.markUnavailable(kind, job.sourceId);
        await this.store.finishLearningJob(kind, job.sourceId, 'obsolete');
        await this.store.requestRebuild('source-became-ineligible');
        continue;
      }
      await this.learnOne(kind, row);
    }
  }

  async overCaps() {
    const c = await this.store.counts();
    this.counts = c;
    return c.facts >= this.cfg.maxFacts || c.passages >= this.cfg.maxPassages || c.concepts >= this.cfg.maxConcepts;
  }

  // One slice of new public content. Returns true while there is more to learn.
  async learnStep() {
    const started = Date.now();
    await this.processLearningRetries();
    if (await this.overCaps()) { this.setActivity('idle', 'Knowledge size limit reached (raise CRO_AI_MAX_FACTS / _PASSAGES to learn more)'); this.backlog = false; return false; }
    if (!this.cursors) this.cursors = await this.store.initCursors(this.cfg.learnColdStartMax);
    for (const kind of ['posts', 'comments']) {
      const cursor = (await this.store.getCursor(kind)) || this.cursors[kind];
      const raw = await this.store.rawSlice(kind, cursor, this.cfg.learnSlice);
      if (!raw.length) { this.remaining[kind] = 0; continue; }
      const eligible = new Set((await this.store.filterEligible(kind, raw)).map((r) => String(r._id)));
      let last = null; let learned = 0;
      for (const row of raw) {
        if (eligible.has(String(row._id))) { if (await this.learnOne(kind, row)) learned += 1; await yieldLoop(); }
        last = row;
        if (Date.now() - started > this.cfg.sliceBudgetMs) break;
      }
      await this.store.setCursor(kind, { createdAt: last.createdAt, sourceId: last._id, done: Number(cursor.done || 0) + raw.indexOf(last) + 1, total: cursor.total || 0 });
      this.remaining[kind] = Math.max(0, await this.store.remainingEstimate(kind, { createdAt: last.createdAt, sourceId: last._id }));
      this.backlog = true;
      return true;
    }
    const posts = await this.store.getCursor('posts');
    if (posts?.createdAt) {
      const { rows, advance } = await this.store.editedPostsSlice(posts.createdAt, this.cfg.learnSlice);
      for (const row of rows) { const ok = (await this.store.filterEligible('posts', [row])).length; if (ok) await this.learnOne('posts', row); await yieldLoop(); }
      await advance();
      if (rows.length) { this.backlog = true; return true; }
    }
    await this.store.reconcileMissingSources(25);
    this.backlog = false;
    this.setActivity('idle', 'Caught up with new public content');
    return false;
  }

  // ================================================================== neural model training (bounded batches)
  async trainStep() {
    const lock = this.cfg.checkpointMinutes * 60 + 180;
    const examples = await this.store.claimTrainingExamples(this.cfg.trainBatchSize, this.cfg.learningJobAttempts, lock);
    if (!examples.length) return false;
    this.setActivity('training', `Training the language model on ${examples.length} post${examples.length > 1 ? 's' : ''}`);
    const ids = examples.map((e) => e.sourceId);
    const rows = await this.store.c('posts').find({ _id: { $in: ids }, status: 'published', body: { $type: 'string', $ne: '' } }, { projection: { body: 1, author: 1, community: 1, type: 1, status: 1, revision: 1 } }).toArray();
    const eligible = new Map((await this.store.filterEligible('posts', rows)).map((r) => [String(r._id), r]));
    const texts = []; const valid = [];
    for (const ex of examples) {
      const row = eligible.get(String(ex.sourceId));
      if (!row) { await this.store.knowledge.markUnavailable(ex.sourceType, ex.sourceId); await this.store.finishTrainingExample(ex._id, 'obsolete'); await this.store.requestRebuild('source-became-ineligible'); continue; }
      const text = cleanForLearning(row.body || '');
      if (!text) { await this.store.finishTrainingExample(ex._id, 'skipped'); continue; }
      if (sha(text) !== ex.contentHash) { await this.store.queueTrainingExample(ex.sourceType, ex.sourceId, row.author, text); continue; }
      texts.push(text); valid.push(ex);
    }
    if (!valid.length) return true;
    const batchId = sha(valid.map((r) => `${r.sourceType}:${r.sourceId}:${r.contentHash}`).join('|'));
    try {
      const result = this.brain.trainBatch(texts, batchId);
      if (result.accepted) { this.awaitingCheckpoint.push(...valid.map((e) => e._id)); this.totals.trained += valid.length; }
      else { for (const ex of valid) await this.store.finishTrainingExample(ex._id, 'rejected'); logger.info(`Cro model candidate rejected: ${result.reason || 'validation'}`); }
    } catch (error) {
      logger.error('Cro training batch failed', error);
      for (const ex of valid) await this.store.finishTrainingExample(ex._id, 'retry', { maxAttempts: this.cfg.learningJobAttempts, error: `${error.name}: ${error.message}` });
    }
    return true;
  }

  async checkpointIfDue({ force = false } = {}) {
    if (!this.brain.dirty && !force) return;
    const last = this.brain.lastCheckpointAt ? new Date(this.brain.lastCheckpointAt).getTime() : 0;
    if (!force && Date.now() - last < this.cfg.checkpointMinutes * 60000) return;
    this.setActivity('saving', 'Saving the language model to MongoDB');
    await this.brain.checkpoint({ force });
    const ids = this.awaitingCheckpoint.splice(0);
    for (const id of ids) await this.store.finishTrainingExample(id, 'trained');
  }

  // ================================================================== rebuild after a member opts out / deletes content
  async rebuildStep() {
    if (Date.now() - this.lastRebuildCheck < 60000 && !this.rebuilding) return false;
    this.lastRebuildCheck = Date.now();
    if (!this.rebuilding && !(await this.store.rebuildState())) return false;
    if (!this.rebuilding) { this.rebuilding = true; await this.store.c('cro_learning_checkpoints').deleteOne({ kind: 'reconcile' }); }
    this.setActivity('rebuilding', 'Privacy rebuild: removing knowledge from sources that are no longer eligible');
    const { done } = await this.store.reconcileMissingSources(100, { silent: true });
    if (!done) return true;
    this.brain.resetModel();
    const requeued = await this.store.requeueAllTraining();
    this.awaitingCheckpoint = [];
    await this.brain.checkpoint({ force: true });
    await this.store.clearRebuild();
    this.rebuilding = false;
    logger.info(`Cro privacy rebuild finished; ${requeued} posts re-queued for a fresh model.`);
    return true;
  }

  // ================================================================== Cro's own initiative
  async autopostStep() {
    const hours = this.cfg.autopostHours;
    if (!hours || Date.now() - this.lastAutopostCheck < 5 * 60000) return false;
    this.lastAutopostCheck = Date.now();
    const croId = await this.store.croUserId(this.cfg.croEmail);
    if (!croId || await this.store.hasOpenAction({ origin: 'autonomous' })) return false;
    const last = await this.store.lastActionTime({ origin: 'autonomous' });
    if (last && Date.now() - new Date(last).getTime() < hours * 3600000) return false;
    this.setActivity('writing', 'Thinking of something to post');
    const articleDue = (await this.store.c('croactions').countDocuments({ origin: 'autonomous' })) % 3 === 2;
    const draft = await this.writer.autonomous(new Date(), { allowArticle: articleDue });
    if (!draft || !draft.ok) return false;
    const payload = { body: draft.body };
    if (draft.kind === 'poll') { payload.pollQuestion = draft.pollQuestion; payload.pollOptions = draft.pollOptions; }
    await this.store.insertAction({ kind: draft.kind, mode: 'self', origin: 'autonomous', actor: croId, requestedBy: null, approver: null, job: null, target: {}, payload, note: draft.note, confidence: 'draft' });
    return true;
  }

  // ================================================================== one background step (learn, train, save, write, tidy)
  async backgroundStep() {
    if (await this.rebuildStep()) return true;
    const due = Date.now() - this.lastLearnCheck >= this.cfg.learnEveryMinutes * 60000;
    let more = false;
    if (this.backlog || due) { this.lastLearnCheck = Date.now(); more = await this.learnStep(); }
    const trained = await this.trainStep();
    await this.checkpointIfDue();
    if (!more && !trained) {
      await this.autopostStep();
      if (Date.now() - this.lastHousekeeping > 6 * 3600000) { this.lastHousekeeping = Date.now(); await this.store.housekeeping(); }
      if (this.activity.phase !== 'idle' && this.activity.phase !== 'paused') this.setActivity('idle', this.backlog ? 'Waiting for the next slice' : 'Caught up. Watching for new public content');
    }
    return more || trained;
  }

  // ================================================================== status for the admin
  async liveStatus(governor) {
    const stats = await this.brain.stats();
    const counts = this.counts || (await this.store.counts());
    return {
      phase: this.activity.phase, activity: this.activity.label, activitySince: this.activity.since,
      sourceType: this.activity.sourceType || '', sourceId: this.activity.sourceId || '',
      paused: Boolean(this.paused), pauseReason: this.paused, backlog: this.backlog, remaining: this.remaining,
      throughputPerMin: this.throughputPerMin(), totals: this.totals, rebuilding: this.rebuilding,
      lastError: this.lastError, startedAt: this.started,
      governor: governor ? governor.snapshot() : null,
      model: { version: stats.version, vocabulary: stats.vocabulary, parameters: stats.parameters, documents: stats.documents, tokens: stats.tokensSeen,
        loss: stats.loss, dirty: this.brain.dirty, lastCheckpointAt: this.brain.lastCheckpointAt, awaitingCheckpoint: this.awaitingCheckpoint.length },
      knowledge: counts,
      limits: { facts: this.cfg.maxFacts, passages: this.cfg.maxPassages, concepts: this.cfg.maxConcepts },
      pacing: { slice: this.cfg.learnSlice, pauseMs: this.cfg.stepPauseMs, coldStart: this.cfg.learnColdStartMax, trainBatch: this.cfg.trainBatchSize }
    };
  }

  async heartbeat(governor) {
    const live = await this.liveStatus(governor);
    const [learnedPosts, learnedComments, pending, events] = await Promise.all([
      this.store.learnedSourceCount('posts'), this.store.learnedSourceCount('comments'), this.store.pendingJobCount(),
      this.store.c('cro_learning_events').estimatedDocumentCount()]);
    await this.store.heartbeat({
      version: '3-node', startedAt: this.started, modelVersion: live.model.version, modelParameters: live.model.parameters,
      processCpuSeconds: Math.round(process.cpuUsage().user / 1e4) / 100, processMemoryMb: Math.round(process.memoryUsage().rss / 10485.76) / 100,
      learnedPosts, learnedComments, sentences: live.model.tokens, facts: live.knowledge.facts, documents: learnedPosts + learnedComments,
      languageBatches: live.model.documents, vocabulary: live.model.vocabulary, wordOccurrences: live.model.tokens, grammarPatterns: 0, categoryHypotheses: 0,
      learningEvents: events, catchingUp: this.backlog, queue: pending, research: false, webLookup: false, engine: live });
  }
}

module.exports = { CroService, HELP, oid };
