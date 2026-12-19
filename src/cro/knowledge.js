'use strict';
// MongoDB knowledge extraction and evidence-backed answer composition.
//
// Cro learns two kinds of evidence from eligible public posts/comments, always with the source id attached:
//   * facts   - simple "X is Y" / "X has Y" claims (cro_facts, cro_concepts, cro_relationships), conflicts marked;
//   * passages - short informative sentences indexed by their key terms (cro_passages), so Cro can answer from
//     what people actually wrote even when a sentence is not a simple definition.
// Nothing here is ever presented as verified: answers say they come from unverified public posts.
const crypto = require('crypto');
const { cleanForLearning, sanitizePublic } = require('./text');

const ENTITY_STOP = new Set(['a', 'an', 'and', 'are', 'about', 'can', 'could', 'did', 'do', 'does', 'for', 'how', 'into', 'is', 'it', 'me',
  'of', 'on', 'or', 'the', 'that', 'this', 'to', 'was', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will', 'would']);
const TERM_STOP = new Set([...ENTITY_STOP, 'i', 'you', 'we', 'they', 'he', 'she', 'my', 'your', 'our', 'their', 'in', 'at', 'by', 'with',
  'as', 'be', 'been', 'am', 'have', 'has', 'had', 'but', 'if', 'so', 'not', 'no', 'just', 'than', 'then', 'there', 'them', 'its', 'from',
  'up', 'out', 'all', 'any', 'some', 'more', 'most', 'very', 'also', 'too', 'only', 'one', 'get', 'got', 'like', 'really', 'tell', 'know',
  'please', 'thing', 'things', 'much', 'many', 'these', 'those', 'his', 'her', 'him', 'us', 'much', 'over', 'own']);
const QUESTION_SENTENCE_RE = /^\s*(?:what|who|where|when|why|how|which|can|could|would|will|do|does|did|is|are|was|were)\b/i;
const DEFINITION_RE = /^\s*(?<subject>[A-Za-z][A-Za-z0-9 _-]{1,79})\s+(?<relation>is|are|means|refers to)\s+(?<negation>not\s+)?(?<object>[^.!?]{3,240})[.!?]?$/i;
const PROPERTY_RE = /^\s*(?<subject>[A-Za-z][A-Za-z0-9 _-]{1,79})\s+(?<relation>has|have|uses|can|cannot|contain[s]?|eat[s]?|live[s]?|communicate[s]?|work[s]?)\s+(?<negation>not\s+)?(?<object>[^.!?]{3,240})[.!?]?$/i;
const PASSAGE_MAX = 6;

const normalizeEntity = (value) => String(value || '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ')
  .replace(/^[ ?!.]+|[ ?!.]+$/g, '').replace(/^(?:the|a|an)\s+/i, '').toLowerCase();

function stem(value) {
  if (value.length > 5 && value.endsWith('ies')) return `${value.slice(0, -3)}y`;
  if (value.length > 5 && value.endsWith('ing')) { const s = value.slice(0, -3); return s.length > 2 && s.at(-1) === s.at(-2) ? s.slice(0, -1) : s; }
  if (value.length > 4 && value.endsWith('ed')) return value.slice(0, -2);
  if (value.length > 3 && value.endsWith('s') && !/(?:ss|us|is)$/.test(value)) return value.slice(0, -1);
  return value;
}
const displayEntity = (value) => normalizeEntity(value).split(' ').filter(Boolean).map((w) => (w.length > 1 ? w[0].toUpperCase() + w.slice(1) : w.toUpperCase())).join(' ');

function questionTopic(text) {
  let t = String(text || '').replace(/^(?:what about|and|also)\b\s*/i, '');
  t = t.replace(/^(?:please\s+)?(?:what\s+(?:is|are|does|do|did)|who\s+(?:is|are)|where\s+(?:is|are|does|do|did)|when\s+(?:did|was|is)|why\s+(?:can|could|do|does|did|is|are|will|would)|how\s+(?:do|does|did|is|are|can|could|will|would)|can\s+you|could\s+you|would\s+you|define|explain|tell\s+me\s+(?:all\s+)?about)\b/i, '');
  t = t.replace(/^(?:me\s+)?(?:what\s+you\s+know\s+about)\b/i, '');
  return normalizeEntity(t);
}

function questionKind(text) {
  const t = String(text || '').trim().toLowerCase();
  if (/^(?:what is|what are|define)/.test(t)) return 'define';
  for (const k of ['who', 'where', 'when', 'why', 'how']) if (t.startsWith(`${k} `)) return k;
  if (t.startsWith('compare ') || ` ${t} `.includes(' compare ')) return 'compare';
  if (t.startsWith('tell me about') || t.startsWith('explain')) return 'explain';
  return 'general';
}

// Key terms of a text (stemmed, stop words removed): used to index and search passages.
const keyTerms = (text, max = 24) => [...new Set((String(text || '').toLowerCase().match(/[a-z0-9]+/g) || [])
  .filter((t) => t.length > 2 && !TERM_STOP.has(t)).map(stem))].slice(0, max);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

class KnowledgeEngine {
  constructor(db) { this.db = db; this.c = (name) => db.collection(name); }

  async ensureIndexes() {
    const idx = (name, spec, opts) => this.c(name).createIndex(spec, opts).catch(() => {});
    await Promise.all([
      idx('cro_concepts', { key: 1 }, { unique: true }), idx('cro_concepts', { aliases: 1 }),
      idx('cro_facts', { key: 1 }, { unique: true }), idx('cro_facts', { subjectKey: 1, confidence: -1, updatedAt: -1 }),
      idx('cro_facts', { sourceIds: 1 }), idx('cro_facts', { claimStatus: 1, conflictGroup: 1 }), idx('cro_facts', { object: 1 }),
      idx('cro_relationships', { key: 1 }, { unique: true }), idx('cro_relationships', { sourceIds: 1 }),
      idx('cro_passages', { terms: 1 }), idx('cro_passages', { sourceType: 1, sourceId: 1 }),
      idx('cro_sources', { sourceType: 1, sourceId: 1 }, { unique: true }), idx('cro_sources', { status: 1, updatedAt: -1 }),
      idx('cro_sources', { contentHash: 1, status: 1 }),
      idx('cro_learning_events', { createdAt: -1 }), idx('cro_learning_events', { createdAt: 1 }, { expireAfterSeconds: 14 * 86400 }),
      idx('cro_learning_jobs', { sourceType: 1, sourceId: 1 }, { unique: true }), idx('cro_learning_jobs', { status: 1, updatedAt: -1 }),
      idx('cro_identity', { key: 1 }, { unique: true }),
      idx('cro_neural_models', { name: 1, version: 1 }, { unique: true }),
      idx('cro_training_examples', { sourceType: 1, sourceId: 1 }, { unique: true, sparse: true }), idx('cro_training_examples', { status: 1, createdAt: 1 }),
      idx('cro_model_metrics', { modelName: 1, createdAt: -1 }), idx('cro_model_metrics', { batchId: 1 }, { unique: true, sparse: true }),
      idx('cro_model_metrics', { createdAt: 1 }, { expireAfterSeconds: 30 * 86400 }),
      idx('cro_knowledge_versions', { version: 1 }, { unique: true })
    ]);
  }

  async seedIdentity() {
    const rows = [
      ['name', 'Cro AI', 'Cro AI is the AI assistant on Crowdwide.'],
      ['role', 'assistant', 'Cro AI answers questions, summarizes eligible content, and drafts posts, articles and polls.'],
      ['foundation', 'independent', 'Cro AI is an independent learning system with its own compact language model and evidence store.'],
      ['limitations', 'evidence', 'Cro AI does not invent factual knowledge and does not verify ordinary user claims.'],
      ['platform', 'Crowdwide', 'Crowdwide is a social discovery platform built around communities and curiosity rather than follower counts. People share posts and articles, run polls, join open or private communities, chat one-to-one or in groups, and use a For You feed designed to surface new voices and communities.'],
      ['approval', 'human review', "Cro's drafts and autonomous posts require the member or admin approval defined by Crowdwide policy."]
    ];
    const now = new Date();
    await this.c('cro_identity').bulkWrite(rows.map(([key, value, statement]) => ({
      updateOne: { filter: { key }, update: { $set: { key, value, statement, verified: true, source: 'verified-platform', updatedAt: now } }, upsert: true }
    })));
  }

  async removeSourceKnowledge(sourceType, sourceId) {
    const ids = [sourceId];
    const affected = new Map();
    const factRows = await this.c('cro_facts').find({ sourceIds: { $in: ids } }, { projection: { subjectKey: 1, predicate: 1 } }).toArray();
    for (const row of factRows) if (row.subjectKey && row.predicate) affected.set(`${row.subjectKey}|${row.predicate}`, [row.subjectKey, row.predicate]);
    let removed = 0;
    for (const name of ['cro_facts', 'cro_relationships']) {
      const res = await this.c(name).updateMany({ sourceIds: { $in: ids } }, { $pull: { sourceIds: { $in: ids } }, $set: { updatedAt: new Date() } });
      removed += res.modifiedCount || 0;
    }
    await Promise.all([this.c('cro_facts').deleteMany({ sourceIds: { $size: 0 } }), this.c('cro_relationships').deleteMany({ sourceIds: { $size: 0 } }),
      this.c('cro_passages').deleteMany({ sourceType, sourceId })]);
    for (const [subject, predicate] of affected.values()) await this.refreshConflicts(subject, predicate);
    return removed;
  }

  async refreshConflicts(subject, predicate) {
    const count = await this.c('cro_facts').countDocuments({ subjectKey: subject, predicate });
    if (count > 1) {
      await this.c('cro_facts').updateMany({ subjectKey: subject, predicate }, { $set: { claimStatus: 'conflicting', conflictGroup: `${subject}|${predicate}` } });
    } else {
      await this.c('cro_facts').updateMany({ subjectKey: subject, predicate }, { $set: { claimStatus: 'unverified' }, $unset: { conflictGroup: '' } });
    }
  }

  async extract(text, sourceType, sourceId, author = null, evidence = 'user-generated') {
    const zero = { concepts: 0, facts: 0, relationships: 0, passages: 0 };
    const cleaned = cleanForLearning(text, { minChars: 10 });
    if (!cleaned) return zero;
    const digest = sha(cleaned);
    const now = new Date();
    const source = await this.c('cro_sources').findOne({ sourceType, sourceId });
    if (source && source.contentHash === digest && source.status === 'processed') return { ...zero, unchanged: true };

    await this.removeSourceKnowledge(sourceType, sourceId);
    const duplicate = await this.c('cro_sources').findOne({ sourceType, sourceId: { $ne: sourceId }, contentHash: digest, status: 'processed' });
    if (duplicate) {
      const canonical = duplicate.sourceId;
      for (const name of ['cro_facts', 'cro_relationships']) {
        await this.c(name).updateMany({ sourceIds: canonical }, { $addToSet: { sourceIds: sourceId }, $set: { updatedAt: now } });
      }
      await this.c('cro_sources').updateOne({ sourceType, sourceId }, { $set: { sourceType, sourceId, contentHash: digest, status: 'duplicate',
        duplicateOf: canonical, authorId: author, evidence, processedAt: now, updatedAt: now } }, { upsert: true });
      await this.c('cro_learning_events').insertOne({ kind: 'duplicate', sourceType, sourceId, duplicateOf: canonical, contentHash: digest, createdAt: now });
      return { ...zero, duplicate: true };
    }

    // 1) parse every sentence in memory
    const items = [];
    const passages = [];
    for (const raw of cleaned.split(/(?<=[.!?])\s+/)) {
      const sentence = raw.trim();
      if (!sentence || sentence.endsWith('?') || QUESTION_SENTENCE_RE.test(sentence)) continue;
      const defMatch = DEFINITION_RE.exec(sentence);
      const match = defMatch || PROPERTY_RE.exec(sentence);
      if (match) {
        const subject = normalizeEntity(match.groups.subject);
        const objectText = normalizeEntity(match.groups.object);
        if (subject && objectText) {
          let relation = defMatch ? 'is' : normalizeEntity(match.groups.relation);
          const polarity = (match.groups.negation || relation === 'cannot') ? 'negative' : 'positive';
          if (relation === 'cannot') relation = 'can';
          items.push({ subject, relation, objectText, polarity, sentence,
            factKey: polarity === 'positive' ? `${subject}|${relation}|${objectText}` : `${subject}|not:${relation}|${objectText}` });
        }
      }
      const words = sentence.split(/\s+/).length;
      if (passages.length < PASSAGE_MAX && words >= 5 && sentence.length <= 280) {
        const terms = keyTerms(sentence);
        if (terms.length >= 2) passages.push({ text: sentence, terms });
      }
    }

    // 2) one read for conflicts, then one bulk write per collection (few round trips: kind to a free cluster)
    let concepts = 0; let facts = 0; let relationships = 0;
    if (items.length) {
      const pairs = [...new Map(items.map((i) => [`${i.subject}|${i.relation}`, { subjectKey: i.subject, predicate: i.relation }])).values()];
      const existing = await this.c('cro_facts').find({ $or: pairs }, { projection: { key: 1, subjectKey: 1, predicate: 1 } }).toArray();
      const known = (i) => new Set([...existing.filter((e) => e.subjectKey === i.subject && e.predicate === i.relation).map((e) => e.key),
        ...items.filter((o) => o.subject === i.subject && o.relation === i.relation).map((o) => o.factKey)]);
      const conceptOps = new Map(); const factOps = []; const relOps = []; const conflictPairs = new Map();
      for (const i of items) {
        for (const [key, display] of [[i.subject, displayEntity(i.subject)], [i.objectText, displayEntity(i.objectText)]]) {
          conceptOps.set(key, { updateOne: { filter: { key }, update: { $set: { key, name: display, aliases: [key, key.replace(/ /g, '_')], updatedAt: now }, $setOnInsert: { createdAt: now } }, upsert: true } });
        }
        const conflicting = known(i).size > 1;
        const doc = { key: i.factKey, subjectKey: i.subject, predicate: i.relation, object: i.objectText, statement: i.sentence.slice(0, 500), evidence,
          polarity: i.polarity, claimStatus: conflicting ? 'conflicting' : 'unverified', confidence: evidence === 'user-generated' ? 0.35 : 0.65, updatedAt: now };
        if (conflicting) { doc.conflictGroup = `${i.subject}|${i.relation}`; conflictPairs.set(doc.conflictGroup, { subjectKey: i.subject, predicate: i.relation, conflictGroup: doc.conflictGroup }); }
        factOps.push({ updateOne: { filter: { key: i.factKey }, update: { $set: doc, $addToSet: author ? { sourceIds: sourceId, sourceAuthorIds: author } : { sourceIds: sourceId }, $setOnInsert: { createdAt: now } }, upsert: true } });
        const rk = `${i.subject}|${i.relation}|${i.objectText}`;
        relOps.push({ updateOne: { filter: { key: rk }, update: { $set: { key: rk, subjectKey: i.subject, predicate: i.relation, objectKey: i.objectText, updatedAt: now }, $addToSet: { sourceIds: sourceId }, $setOnInsert: { createdAt: now } }, upsert: true } });
      }
      const [c, f, r] = await Promise.all([this.c('cro_concepts').bulkWrite([...conceptOps.values()], { ordered: false }),
        this.c('cro_facts').bulkWrite(factOps, { ordered: false }), this.c('cro_relationships').bulkWrite(relOps, { ordered: false })]);
      concepts = c.upsertedCount || 0; facts = f.upsertedCount || 0; relationships = r.upsertedCount || 0;
      for (const p of conflictPairs.values()) {
        await this.c('cro_facts').updateMany({ subjectKey: p.subjectKey, predicate: p.predicate }, { $set: { claimStatus: 'conflicting', conflictGroup: p.conflictGroup } });
      }
    }
    if (passages.length) {
      await this.c('cro_passages').insertMany(passages.map((p) => ({ sourceType, sourceId, authorId: author, text: p.text, terms: p.terms, createdAt: now })), { ordered: false });
    }
    await this.c('cro_sources').updateOne({ sourceType, sourceId }, { $set: { sourceType, sourceId, contentHash: digest, status: 'processed', authorId: author, evidence, processedAt: now, updatedAt: now } }, { upsert: true });
    await this.c('cro_learning_events').insertOne({ kind: 'processed', sourceType, sourceId, concepts, facts, relationships, passages: passages.length, contentHash: digest, createdAt: now });
    return { concepts, facts, relationships, passages: passages.length };
  }

  async markUnavailable(sourceType, sourceId) {
    await this.removeSourceKnowledge(sourceType, sourceId);
    const now = new Date();
    await this.c('cro_sources').updateOne({ sourceType, sourceId }, { $set: { status: 'obsolete', obsoleteAt: now, updatedAt: now } }, { upsert: true });
  }

  async retrieve(topic, { limit = 8, query = '', similarity = null, relatedTerms = null } = {}) {
    const key = normalizeEntity(topic);
    const searchText = `${query} ${topic}`.trim();
    const terms = (normalizeEntity(searchText).match(/[a-z0-9]+/g) || []).filter((t) => !ENTITY_STOP.has(t) && t.length > 1);
    const semantic = relatedTerms ? relatedTerms(searchText) : [];
    if (!key && !terms.length && !semantic.length) return [];
    const all = [...new Set([...terms, ...semantic])];
    const criteria = [];
    if (key) criteria.push({ subjectKey: key }, { object: key });
    if (all.length) criteria.push({ subjectKey: { $in: all } }, { object: { $in: all } });
    if (terms.length) criteria.push({ statement: { $regex: terms.slice(0, 8).map(escapeRe).join('|'), $options: 'i' } });
    const candidates = await this.c('cro_facts').find({ $or: criteria }, { projection: { statement: 1, subjectKey: 1, predicate: 1, object: 1, confidence: 1,
      evidence: 1, sourceIds: 1, sourceAuthorIds: 1, claimStatus: 1, polarity: 1, conflictGroup: 1 } }).limit(100).toArray();
    const queryTerms = new Set(terms.map(stem));
    const rank = (fact) => {
      const statement = String(fact.statement || '').toLowerCase();
      const st = new Set((statement.match(/[a-z0-9]+/g) || []).map(stem));
      let overlap = 0; for (const t of queryTerms) if (st.has(t)) overlap += 1;
      const direct = fact.subjectKey === key || fact.object === key;
      const sem = similarity ? similarity(searchText, statement) : 0;
      return [(direct ? 2 : 0) + overlap / Math.max(1, queryTerms.size) + sem * 0.5, Number(fact.confidence || 0)];
    };
    const scored = candidates.map((f) => [f, rank(f)]).sort((a, b) => b[1][0] - a[1][0] || b[1][1] - a[1][1]);
    return scored.slice(0, limit).filter(([, r]) => r[0] >= 0.15).map(([f]) => f);
  }

  // Sentences people actually wrote that match the question's key terms, best first, near-duplicates dropped.
  async retrievePassages(query, limit = 3) {
    const terms = keyTerms(query, 12);
    if (!terms.length) return [];
    const rows = await this.c('cro_passages').find({ terms: { $in: terms } }, { projection: { text: 1, terms: 1, sourceId: 1, sourceType: 1 } }).limit(200).toArray();
    if (!rows.length) return [];
    const df = new Map(); for (const r of rows) for (const t of r.terms) if (terms.includes(t)) df.set(t, (df.get(t) || 0) + 1);
    const need = terms.length >= 3 ? 2 : 1;
    const scored = rows.map((r) => {
      const matched = r.terms.filter((t) => terms.includes(t));
      const score = matched.reduce((s, t) => s + Math.log(1 + rows.length / df.get(t)), 0) / Math.sqrt(r.terms.length || 1);
      return { row: r, matched: matched.length, score };
    }).filter((x) => x.matched >= need).sort((a, b) => b.score - a.score);
    const out = [];
    for (const x of scored) {
      const set = new Set(x.row.terms);
      if (out.some((o) => { const inter = o.terms.filter((t) => set.has(t)).length; return inter / Math.max(1, Math.min(o.terms.length, set.size)) > 0.8; })) continue;
      out.push(x.row);
      if (out.length >= limit) break;
    }
    return out;
  }

  async composeAnswer(question, topic, { style = 'simple', similarity = null, relatedTerms = null } = {}) {
    topic = topic || questionTopic(question);
    let facts = await this.retrieve(topic, { query: question, similarity, relatedTerms });
    let kind = questionKind(question);
    if (kind === 'define') facts.sort((a, b) => Number(!['is', 'are'].includes(a.predicate)) - Number(!['is', 'are'].includes(b.predicate)));
    const seen = new Set(); const unique = [];
    for (const fact of facts) {
      const statement = sanitizePublic(String(fact.statement || ''), 500).trim();
      if (statement && !statement.endsWith('?') && !QUESTION_SENTENCE_RE.test(statement) && !seen.has(statement.toLowerCase())) { seen.add(statement.toLowerCase()); unique.push(fact); }
    }
    if (unique.length) {
      const name = displayEntity(unique[0].subjectKey || topic);
      const conflicting = unique.filter((f) => f.claimStatus === 'conflicting');
      const supported = unique.filter((f) => f.claimStatus !== 'conflicting');
      let text; let confidence;
      if (conflicting.length && !supported.length) {
        text = `Public posts contain conflicting, unverified reports about ${name}: ${conflicting.slice(0, 4).map((f) => f.statement).join(' / ')}`;
        confidence = 'uncertain'; kind = 'conflicting-knowledge';
      } else {
        const statements = supported.slice(0, 4).map((f) => String(f.statement));
        const prefix = `Unverified public posts report the following about ${name}`;
        if (style === 'detailed') text = `${prefix}:\n${statements.map((s) => `- ${s}`).join('\n')}`;
        else if (style === 'conversational' || style === 'technical') text = `${prefix}: ${statements.join(' ')}`;
        else text = `${prefix}: ${statements.slice(0, 2).join(' ')}`;
        confidence = 'reported'; kind = 'knowledge';
      }
      return { text: sanitizePublic(text, 1900), ok: true, kind, confidence, reasoning: ['retrieved unverified public-post claims with source provenance'] };
    }
    // No simple fact matched: fall back to what people actually wrote about the question's key terms.
    const passages = await this.retrievePassages(`${topic} ${question}`, 3);
    if (!passages.length) return null;
    const name = displayEntity(topic) || 'this';
    const text = `Public posts mention the following about ${name}. These are unverified: ${passages.map((p) => p.text).join(' ')}`;
    return { text: sanitizePublic(text, 1900), ok: true, kind: 'posts', confidence: 'reported', reasoning: ['retrieved unverified public-post passages with source provenance'] };
  }
}

module.exports = { KnowledgeEngine, DEFINITION_RE, PROPERTY_RE, QUESTION_SENTENCE_RE, normalizeEntity, displayEntity, questionTopic, questionKind, keyTerms, stem };
