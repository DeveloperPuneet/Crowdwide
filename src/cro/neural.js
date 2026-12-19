'use strict';
// A small trainable CBOW next-token model in plain JavaScript (typed arrays, no native modules).
// It is deliberately tiny (<= 768 tokens x 16 dims) so it costs almost no RAM/CPU on a free host. It is NOT a
// large language model: its embeddings help similarity search, and it is never used to state facts.
const crypto = require('crypto');

const TOKEN_RE = /[a-z0-9]+(?:['’][a-z0-9]+)?/gi;
const UNKNOWN = '<unk>';
const DIM = 16;
const MAX_VOCAB = 768;
const WINDOW = 4;
const MAX_TOKENS_PER_DOC = 160;
const NEGATIVES = 3;
const LR = 0.035;

const tokenize = (text) => (String(text || '').match(TOKEN_RE) || []).map((t) => t.toLowerCase().replace(/’/g, "'"));

// Small deterministic PRNG (mulberry32) seeded from any string.
function rngFrom(seed) {
  let a = crypto.createHash('sha256').update(String(seed)).digest().readUInt32LE(0);
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const sigmoid = (v) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, v))));

class CompactLanguageModel {
  constructor() {
    this.vocabulary = [UNKNOWN];
    this.tokenIds = new Map([[UNKNOWN, 0]]);
    this.capacity = 0;
    this.embeddings = new Float32Array(0);
    this.outputWeights = new Float32Array(0);
    this.outputBias = new Float32Array(0);
    this.documentsSeen = 0;
    this.tokensSeen = 0;
    this.version = 'cro-cbow-untrained';
    this.lastLoss = null;
    this._grow(1);
    this._initVector(UNKNOWN, 0);
  }

  get size() { return this.vocabulary.length; }

  _grow(size) {
    if (size <= this.capacity) return;
    const cap = Math.min(MAX_VOCAB, Math.max(size, 64, this.capacity * 2));
    const e = new Float32Array(cap * DIM); e.set(this.embeddings);
    const o = new Float32Array(cap * DIM); o.set(this.outputWeights);
    const b = new Float32Array(cap); b.set(this.outputBias);
    this.embeddings = e; this.outputWeights = o; this.outputBias = b; this.capacity = cap;
  }

  _initVector(token, index) {
    const rng = rngFrom(`cro-cbow:${index}:${token}`);
    const scale = 0.1 / Math.sqrt(DIM);
    for (let d = 0; d < DIM; d += 1) this.embeddings[index * DIM + d] = (rng() * 2 - 1) * scale;
  }

  clone() {
    const c = new CompactLanguageModel();
    c.vocabulary = this.vocabulary.slice();
    c.tokenIds = new Map(this.tokenIds);
    c.capacity = this.capacity;
    c.embeddings = this.embeddings.slice();
    c.outputWeights = this.outputWeights.slice();
    c.outputBias = this.outputBias.slice();
    c.documentsSeen = this.documentsSeen; c.tokensSeen = this.tokensSeen;
    c.version = this.version; c.lastLoss = this.lastLoss;
    return c;
  }

  _addVocabulary(documents) {
    const counts = new Map();
    for (const doc of documents) for (const t of doc) counts.set(t, (counts.get(t) || 0) + 1);
    const additions = [...counts.keys()].filter((t) => !this.tokenIds.has(t))
      .sort((a, b) => counts.get(b) - counts.get(a) || (a < b ? -1 : 1));
    for (const token of additions.slice(0, Math.max(0, MAX_VOCAB - this.size))) {
      const index = this.size;
      this._grow(index + 1);
      this.tokenIds.set(token, index);
      this.vocabulary.push(token);
      this._initVector(token, index);
    }
  }

  _hidden(ids, target, out) {
    const start = Math.max(0, target - WINDOW);
    const ctx = start === target ? [0] : ids.slice(start, target);
    out.fill(0);
    for (const id of ctx) for (let d = 0; d < DIM; d += 1) out[d] += this.embeddings[id * DIM + d];
    for (let d = 0; d < DIM; d += 1) out[d] /= ctx.length;
    return ctx;
  }

  _trainTarget(ids, target, rng, hidden, grad) {
    const ctx = this._hidden(ids, target, hidden);
    const positive = ids[target];
    const targets = [[positive, 1]];
    for (let n = 0; n < NEGATIVES; n += 1) {
      let neg = 1 + Math.floor(rng() * (this.size - 1));
      let guard = 0;
      while (neg === positive && this.size > 2 && guard++ < 8) neg = 1 + Math.floor(rng() * (this.size - 1));
      if (neg !== positive) targets.push([neg, 0]);
    }
    grad.fill(0);
    for (const [id, expected] of targets) {
      let score = this.outputBias[id];
      for (let d = 0; d < DIM; d += 1) score += hidden[d] * this.outputWeights[id * DIM + d];
      const error = expected - sigmoid(score);
      for (let d = 0; d < DIM; d += 1) {
        const w = this.outputWeights[id * DIM + d];
        grad[d] += error * w;
        this.outputWeights[id * DIM + d] = w + LR * error * hidden[d];
      }
      this.outputBias[id] += LR * error;
    }
    const scale = LR / ctx.length;
    for (const id of ctx) for (let d = 0; d < DIM; d += 1) this.embeddings[id * DIM + d] += scale * grad[d];
  }

  _windows(tokenized) {
    const windows = [];
    for (const words of tokenized) {
      const ids = words.map((w) => this.tokenIds.get(w) || 0);
      if (ids.length < 3) continue;
      for (let i = 2; i < ids.length; i += 1) windows.push([ids, i]);
    }
    return windows;
  }

  _loss(windows) {
    if (!windows.length) return 0;
    const hidden = new Float32Array(DIM);
    let total = 0;
    for (const [ids, target] of windows) {
      this._hidden(ids, target, hidden);
      let max = -Infinity; const scores = new Float64Array(this.size);
      for (let i = 0; i < this.size; i += 1) {
        let s = this.outputBias[i];
        for (let d = 0; d < DIM; d += 1) s += hidden[d] * this.outputWeights[i * DIM + d];
        scores[i] = s; if (s > max) max = s;
      }
      let norm = 0;
      for (let i = 0; i < this.size; i += 1) norm += Math.exp(scores[i] - max);
      total += Math.log(norm) + max - scores[ids[target]];
    }
    return total / windows.length;
  }

  // Train a copy and report validation loss; the caller only publishes the copy when `accepted` is true.
  trainCandidate(texts, batchId) {
    const documents = texts.map((t) => tokenize(t).slice(0, MAX_TOKENS_PER_DOC)).filter((d) => d.length >= 3);
    if (!documents.length) return { candidate: this.clone(), metrics: { accepted: false, reason: 'no-trainable-text', tokens: 0 } };
    const candidate = this.clone();
    candidate._addVocabulary(documents);
    const windows = candidate._windows(documents);
    let validation = windows.filter((_, i) => i % 5 === 4);
    let training = windows.filter((_, i) => i % 5 !== 4);
    if (!validation.length && windows.length > 1) { validation = [windows[windows.length - 1]]; training = windows.slice(0, -1); }
    if (!training.length || !validation.length) return { candidate, metrics: { accepted: false, reason: 'insufficient-validation-data', tokens: 0 } };
    const before = candidate._loss(validation);
    const rng = rngFrom(batchId);
    const hidden = new Float32Array(DIM); const grad = new Float32Array(DIM);
    for (let epoch = 0; epoch < 3; epoch += 1) {
      for (let i = training.length - 1; i > 0; i -= 1) { const j = Math.floor(rng() * (i + 1)); [training[i], training[j]] = [training[j], training[i]]; }
      for (const [ids, target] of training) candidate._trainTarget(ids, target, rng, hidden, grad);
    }
    const after = candidate._loss(validation);
    const tokens = documents.reduce((n, d) => n + d.length, 0);
    const accepted = Number.isFinite(before) && Number.isFinite(after) && after <= before + 0.4;
    const metrics = { accepted, reason: accepted ? '' : 'validation-regression', validationLossBefore: before, validationLossAfter: after,
      examples: documents.length, tokens, trainingWindows: training.length, validationWindows: validation.length, batchId };
    if (accepted) { candidate.documentsSeen += documents.length; candidate.tokensSeen += tokens; candidate.version = 'cro-cbow-v1'; candidate.lastLoss = after; }
    return { candidate, metrics };
  }

  vector(text) {
    const out = new Float32Array(DIM);
    const ids = tokenize(text).map((t) => this.tokenIds.get(t)).filter((id) => id !== undefined && id !== 0);
    if (!ids.length) return out;
    for (const id of ids) for (let d = 0; d < DIM; d += 1) out[d] += this.embeddings[id * DIM + d];
    for (let d = 0; d < DIM; d += 1) out[d] /= ids.length;
    return out;
  }

  similarity(left, right) {
    const a = this.vector(left); const b = this.vector(right);
    let na = 0; let nb = 0; let dot = 0;
    for (let d = 0; d < DIM; d += 1) { na += a[d] * a[d]; nb += b[d] * b[d]; dot += a[d] * b[d]; }
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
  }

  neighbors(text, limit = 8) {
    const q = this.vector(text);
    let nq = 0; for (let d = 0; d < DIM; d += 1) nq += q[d] * q[d];
    if (!nq) return [];
    nq = Math.sqrt(nq);
    const results = [];
    for (let i = 1; i < this.size; i += 1) {
      let n = 0; let dot = 0;
      for (let d = 0; d < DIM; d += 1) { const v = this.embeddings[i * DIM + d]; n += v * v; dot += q[d] * v; }
      if (!n) continue;
      results.push([dot / (nq * Math.sqrt(n)), this.vocabulary[i]]);
    }
    results.sort((x, y) => y[0] - x[0]);
    return results.slice(0, Math.max(0, limit)).filter(([s]) => s > 0.15).map(([, t]) => t);
  }

  // Compact storage: float32 little-endian buffers (about 100 KB for a full 768-token model).
  toDocument() {
    const n = this.size;
    const buf = (arr, len) => Buffer.from(arr.buffer, arr.byteOffset, len * 4);
    return {
      version: this.version,
      config: { embeddingSize: DIM, maxVocabulary: MAX_VOCAB, contextWindow: WINDOW, encoding: 'float32le' },
      vocabulary: this.vocabulary.slice(),
      embeddings: buf(this.embeddings, n * DIM), outputWeights: buf(this.outputWeights, n * DIM), outputBias: buf(this.outputBias, n),
      documentsSeen: this.documentsSeen, tokensSeen: this.tokensSeen, lastLoss: this.lastLoss
    };
  }

  restore(doc) {
    try {
      if (!doc || doc.config?.embeddingSize !== DIM) return false;
      const vocabulary = doc.vocabulary;
      const n = vocabulary.length;
      if (!(n > 1 && n <= MAX_VOCAB)) return false;
      const toF32 = (b, len) => {
        const raw = b && typeof b.position === 'number' && b.buffer ? Buffer.from(b.buffer.subarray(0, b.position)) : Buffer.from(b);
        if (raw.length !== len * 4) throw new Error('bad length');
        return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
      };
      const e = toF32(doc.embeddings, n * DIM); const o = toF32(doc.outputWeights, n * DIM); const b = toF32(doc.outputBias, n);
      for (const arr of [e, o, b]) for (let i = 0; i < arr.length; i += 1) if (!Number.isFinite(arr[i])) return false;
      this.vocabulary = vocabulary.map(String);
      this.tokenIds = new Map(this.vocabulary.map((t, i) => [t, i]));
      this.capacity = n; this.embeddings = e; this.outputWeights = o; this.outputBias = b;
      this._grow(n);
      this.documentsSeen = Number(doc.documentsSeen) || 0; this.tokensSeen = Number(doc.tokensSeen) || 0;
      this.version = String(doc.version || 'cro-cbow-v1'); this.lastLoss = doc.lastLoss ?? null;
      return true;
    } catch { return false; }
  }
}

module.exports = { CompactLanguageModel, tokenize, DIM, MAX_VOCAB };
