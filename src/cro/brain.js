'use strict';
// Cro's evidence-backed response engine plus its compact neural model.
const { ObjectId, Binary } = (() => { const m = require('mongoose').mongo; return { ObjectId: m.ObjectId, Binary: m.Binary }; })();
const { KnowledgeEngine, DEFINITION_RE, PROPERTY_RE, normalizeEntity, questionTopic } = require('./knowledge');
const { CompactLanguageModel, DIM } = require('./neural');
const { sanitizePublic, splitSentences } = require('./text');

const ANAPHORIC = new Set(['it', 'its', 'itself', 'they', 'them', 'their', 'theirs', 'themselves', 'this', 'that', 'those', 'these', 'he', 'she', 'him', 'her', 'his', 'hers']);
const PRONOUN_RE = /\b(?:it|they|them|that|this|those|these|he|she|him|her)\b/i;

const reply = (text, extra = {}) => ({ text, ok: true, kind: 'answer', confidence: 'unknown', reasoning: [], ...extra });

function contextTopic(context) {
  const lines = String(context || '').split(/\r?\n/).reverse();
  let candidates = lines.filter((l) => l.toLowerCase().startsWith('user:')).map((l) => l.split(':').slice(1).join(':').trim());
  if (!candidates.length) candidates = [context];
  for (const c of candidates) {
    const topic = questionTopic(c);
    if (topic && !topic.split(' ').some((w) => ANAPHORIC.has(w))) return topic;
  }
  return '';
}

// Safe arithmetic: a tiny recursive-descent parser. Never uses eval().
function calculate(text) {
  let expr = String(text).trim().replace(/^(?:what is|calculate|compute)\s+/i, '').replace(/\?+$/, '')
    .replace(/\^/g, '**').replace(/×/g, '*').replace(/÷/g, '/').replace(/(?<=\d)\s*[xX]\s*(?=\d)/g, '*');
  if (!/^[0-9\s.+*/()%-]+$/.test(expr) || !/[+*/%-]/.test(expr)) return null;
  const tokens = expr.match(/\*\*|\d+(?:\.\d+)?|\.\d+|[-+*/%()]/g);
  if (!tokens || tokens.join('').length < expr.replace(/\s+/g, '').length) return null;
  let pos = 0;
  const peek = () => tokens[pos];
  const fail = () => { throw new Error('bad'); };
  function primary() {
    const t = tokens[pos++];
    if (t === undefined) fail();
    if (t === '(') { const v = sum(); if (tokens[pos++] !== ')') fail(); return v; }
    if (t === '-') return -power();
    if (t === '+') return power();
    const n = Number(t); if (!Number.isFinite(n)) fail(); return n;
  }
  function power() { const base = primary(); if (peek() === '**') { pos++; const e = power(); if (Math.abs(e) > 10) fail(); return base ** e; } return base; }
  function product() {
    let v = power();
    while (['*', '/', '%'].includes(peek())) { const op = tokens[pos++]; const r = power(); if (op === '*') v *= r; else if (op === '/') { if (r === 0) fail(); v /= r; } else { if (r === 0) fail(); v %= r; } }
    return v;
  }
  function sum() { let v = product(); while (['+', '-'].includes(peek())) { const op = tokens[pos++]; const r = product(); v = op === '+' ? v + r : v - r; } return v; }
  try {
    const v = sum();
    if (pos !== tokens.length || !Number.isFinite(v) || Math.abs(v) > 1e15) return null;
    return String(Number.isInteger(v) ? v : Number(v.toPrecision(12)));
  } catch { return null; }
}

class CroBrain {
  constructor(db) {
    this.db = db;
    this.knowledge = new KnowledgeEngine(db);
    this.model = new CompactLanguageModel();
    this.activeVersion = this.model.version;
    this.lastBatchId = '';
    this.dirty = false;
    this.lastCheckpointAt = null;
    this.lastMetrics = null;
  }

  async restoreActiveModel() {
    const pointer = await this.db.collection('cro_model_state').findOne({ _id: 'language' });
    if (!pointer) return false;
    const doc = await this.db.collection('cro_neural_models').findOne({ _id: pointer.modelId });
    if (!doc || doc.name !== 'cro-language') return false; // missing weights: start fresh instead of crashing the app
    const model = new CompactLanguageModel();
    if (!model.restore(doc.weights || {})) return false;
    this.model = model; this.activeVersion = String(doc.version || model.version);
    this.lastBatchId = String(doc.trainingMetadata?.batchId || '');
    this.lastCheckpointAt = doc.createdAt || null;
    return true;
  }

  resetModel() { this.model = new CompactLanguageModel(); this.activeVersion = this.model.version; this.lastBatchId = ''; this.dirty = true; }

  // Train a candidate in memory; it replaces the live model only if validation did not regress.
  trainBatch(texts, batchId) {
    if (batchId && batchId === this.lastBatchId) return { accepted: true, alreadyPublished: true, batchId };
    const { candidate, metrics } = this.model.trainCandidate(texts, batchId);
    this.lastMetrics = metrics;
    if (!metrics.accepted) return metrics;
    this.model = candidate; this.lastBatchId = batchId; this.dirty = true;
    return metrics;
  }

  // Write the current weights to MongoDB (one compact document), keeping only a few old versions.
  async checkpoint({ force = false } = {}) {
    if (!this.dirty && !force) return null;
    const version = `cbow-${new ObjectId()}`; const modelId = new ObjectId(); const now = new Date();
    const w = this.model.toDocument();
    await this.db.collection('cro_neural_models').insertOne({
      _id: modelId, name: 'cro-language', version, architecture: 'cbow-negative-sampling',
      weights: { ...w, embeddings: new Binary(w.embeddings), outputWeights: new Binary(w.outputWeights), outputBias: new Binary(w.outputBias) },
      trainingMetadata: { ...(this.lastMetrics || {}), batchId: this.lastBatchId, trainedAt: now }, createdAt: now });
    await this.db.collection('cro_model_state').updateOne({ _id: 'language' }, { $set: { modelId, version, updatedAt: now } }, { upsert: true });
    if (this.lastBatchId) {
      await this.db.collection('cro_model_metrics').updateOne({ batchId: this.lastBatchId }, { $set: { batchId: this.lastBatchId, modelName: 'cro-language', version,
        metrics: this.lastMetrics, published: true, createdAt: now } }, { upsert: true });
    }
    this.activeVersion = version; this.dirty = false; this.lastCheckpointAt = now;
    return version;
  }

  async converse(text, { context = '' } = {}) {
    text = String(text || '').trim();
    if (!text) return reply('Please ask a question.', { ok: false, kind: 'empty' });
    const arithmetic = calculate(text);
    if (arithmetic !== null) return reply(`The answer is ${arithmetic}.`, { kind: 'computed', confidence: 'computed' });
    let topic = questionTopic(text); let resolved = text;
    if (context && PRONOUN_RE.test(text)) {
      const prev = contextTopic(context);
      if (prev) { resolved = text.replace(PRONOUN_RE, prev); topic = questionTopic(resolved); }
    }
    const aliases = { cro: 'name', 'cro ai': 'name', cro_ai: 'name', crowdwide: 'platform' };
    const identityKey = aliases[normalizeEntity(topic)];
    if (identityKey) {
      const identity = await this.db.collection('cro_identity').findOne({ key: identityKey });
      if (identity?.statement) return reply(sanitizePublic(identity.statement, 1900), { kind: 'identity', confidence: 'verified-platform' });
    }
    const answer = await this.knowledge.composeAnswer(resolved, topic, { similarity: (a, b) => this.model.similarity(a, b), relatedTerms: (t) => this.model.neighbors(t) });
    if (answer) return reply(answer.text, { ok: answer.ok, kind: answer.kind, confidence: answer.confidence, reasoning: answer.reasoning });
    return reply("I don't have enough sourced information to answer that yet.", { ok: false, kind: 'unknown', confidence: 'unknown' });
  }

  summarize(text) {
    const sentences = splitSentences(text);
    if (!sentences.length) return reply("I couldn't find anything to summarize.", { ok: false, kind: 'summary' });
    const counts = new Map(); for (const t of String(text).toLowerCase().match(/[a-z0-9]+/g) || []) counts.set(t, (counts.get(t) || 0) + 1);
    const score = (s) => (s.toLowerCase().match(/[a-z0-9]+/g) || []).reduce((n, t) => n + counts.get(t), 0);
    const ranked = sentences.map((s, i) => [i, s, score(s)]).sort((a, b) => b[2] - a[2] || a[0] - b[0]).slice(0, Math.min(3, sentences.length));
    let body = ranked.sort((a, b) => a[0] - b[0]).map((r) => r[1]).join(' ');
    const key = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t).filter((t) => t.length > 2).slice(0, 5);
    if (key.length) body += `\n\nKey terms: ${key.join(', ')}`;
    return reply(sanitizePublic(body), { kind: 'summary', confidence: 'extractive' });
  }

  rephrase(text) {
    const sentences = splitSentences(text);
    if (!sentences.length) return reply("I couldn't find anything to rephrase.", { ok: false, kind: 'rephrase' });
    return reply(`In simpler terms: ${sanitizePublic(sentences[0])}`, { kind: 'rephrase', confidence: 'extractive' });
  }

  async checkClaims(text) {
    const claims = [];
    for (const sentence of splitSentences(text)) { const m = DEFINITION_RE.exec(sentence) || PROPERTY_RE.exec(sentence); if (m) claims.push({ m, sentence, isDef: DEFINITION_RE.test(sentence) }); }
    if (!claims.length) return reply("I couldn't identify a simple factual claim to check.", { ok: false, kind: 'check' });
    const reported = []; const conflicting = []; let unknown = 0;
    for (const { m, sentence, isDef } of claims.slice(0, 8)) {
      const subject = normalizeEntity(m.groups.subject);
      let relation = isDef ? 'is' : normalizeEntity(m.groups.relation);
      const polarity = (m.groups.negation || relation === 'cannot') ? 'negative' : 'positive';
      if (relation === 'cannot') relation = 'can';
      const obj = normalizeEntity(m.groups.object);
      const rows = await this.db.collection('cro_facts').find({ subjectKey: subject, predicate: relation }, { projection: { object: 1, polarity: 1, claimStatus: 1 } }).limit(10).toArray();
      const same = rows.filter((r) => r.object === obj && (r.polarity || 'positive') === polarity);
      if (same.length && same.some((r) => r.claimStatus === 'conflicting')) conflicting.push(sentence);
      else if (same.length) reported.push(sentence);
      else if (rows.length) conflicting.push(sentence);
      else unknown += 1;
    }
    const lines = [];
    if (reported.length) lines.push(`Unverified public posts also report: ${reported.slice(0, 3).join(' ')}`);
    if (conflicting.length) lines.push(`This claim conflicts with other unverified reports: ${conflicting.slice(0, 3).join(' ')}`);
    if (unknown) lines.push(`I found no sourced information for ${unknown} claim(s).`);
    return reply(lines.join('\n'), { ok: Boolean(reported.length || conflicting.length), kind: 'check', confidence: reported.length ? 'reported' : conflicting.length ? 'uncertain' : 'unknown' });
  }

  _retrieveOpts() { return { similarity: (a, b) => this.model.similarity(a, b), relatedTerms: (t) => this.model.neighbors(t) }; }

  // Sentences Cro can write from: simple facts first, then passages people actually wrote.
  async describe(term, limit = 4) {
    const facts = await this.knowledge.retrieve(term, { limit: 8, ...this._retrieveOpts() });
    const out = facts.map((f) => String(f.statement || '')).filter(Boolean);
    if (out.length < 2) for (const p of await this.knowledge.retrievePassages(term, 4)) out.push(p.text);
    return [...new Set(out)].slice(0, limit);
  }

  async examples(term) {
    const facts = await this.knowledge.retrieve(term, { limit: 12 });
    return [...new Set(facts.map((f) => String(f.object || '')).filter(Boolean))];
  }
  async topics() { return this.db.collection('cro_facts').distinct('subjectKey'); }

  async stats() {
    const counts = await this.db.collection('cro_facts').estimatedDocumentCount();
    return { facts: counts, documents: this.model.documentsSeen, tokensSeen: this.model.tokensSeen, vocabulary: this.model.size - 1,
      parameters: this.model.size * (2 * DIM + 1), version: this.activeVersion, loss: this.model.lastLoss };
  }
}

module.exports = { CroBrain, calculate, contextTopic, PRONOUN_RE };
