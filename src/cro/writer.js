'use strict';
// Drafting posts, evidence-structured articles and polls. Every draft carries a `note` saying what is solid and what
// is not, because a member (or an admin) reads it before approving.
const { splitOptions, topicTerm } = require('./intent');
const { hasBlockedTerm, sanitizePublic, slugTag, trimWords, wordCount } = require('./text');
const generation = require('./generation');

const draftOf = (o) => ({ ok: false, kind: 'post', body: '', pollQuestion: '', pollOptions: [], note: '', error: '', ...o });
const sentencesOf = (list) => list.flatMap((t) => String(t).replace(/\n/g, ' ').split(/(?<=[.!?])\s+/)).map((s) => s.trim()).filter((s) => s.split(/\s+/).length >= 3);
const listPhrase = (items) => { items = items.filter(Boolean); return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`; };

function singularPhrase(text) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const last = words.at(-1); const l = last.toLowerCase();
  if (last.length > 4 && l.endsWith('ies')) words[words.length - 1] = `${last.slice(0, -3)}y`;
  else if (last.length > 3 && l.endsWith('s') && !/(?:ss|us|is)$/.test(l)) words[words.length - 1] = last.slice(0, -1);
  return words.join(' ');
}

// Small seeded shuffle so two drafts about the same topic need not be identical.
function pick(list, count, seed) {
  const arr = list.slice(); let s = (Number(seed) || Date.now()) >>> 0;
  const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = arr.length - 1; i > 0; i -= 1) { const j = Math.floor(rnd() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  return arr.slice(0, count);
}

class Writer {
  constructor(brain, store) { this.brain = brain; this.store = store; }

  async draft(kind, topic, seed = null) {
    topic = String(topic || '').trim();
    if (kind === 'poll') return this.draftPoll(topic, seed);
    const term = topicTerm(topic);
    if (!term) return draftOf({ kind, error: `Tell me what the ${kind} should be about, for example “write a ${kind} about coffee”.` });
    if (hasBlockedTerm(term)) return draftOf({ kind, error: "I won't write about that." });
    return kind === 'article' ? this.draftArticle(term) : this.draftPost(term);
  }

  unknown(kind, term) {
    return draftOf({ kind, error: `I don't know enough about “${term}” to write about it truthfully yet. Try a simpler or more common topic, or write it yourself and I can help with a poll.` });
  }

  async draftPost(term) {
    const facts = sentencesOf(await this.brain.describe(term));
    if (!facts.length) return this.unknown('post', term);
    const limit = (await this.store.wordLimits()).post;
    let keep = [];
    for (const s of facts.slice(0, 4)) if (wordCount([...keep, s].join(' ')) <= Math.max(12, limit - 18)) keep.push(s);
    if (!keep.length) keep = [trimWords(facts[0], Math.max(8, limit - 18))];
    const tag = slugTag(term);
    let body = `${keep.join(' ')}\n\nWhat do you think about ${term}?${tag ? ` #${tag}` : ''}`;
    if (wordCount(body) > limit) body = trimWords(body, limit);
    return draftOf({ ok: true, kind: 'post', body: sanitizePublic(body, 3900),
      note: 'The statements come from unverified public posts; review them before publishing. The closing question is a template.' });
  }

  async draftArticle(term) {
    const limits = await this.store.wordLimits();
    const facts = sentencesOf(await this.brain.describe(term, 6));
    if (facts.length < 2) return this.unknown('article', term);
    const body = generation.article(term, facts, await this.brain.examples(term), limits.article);
    if (!body) return this.unknown('article', term);
    let note = 'Structured from retrieved, attributed public-post claims. Claims are unverified; review them before approval.';
    if (wordCount(body) < limits.post) note += ' It is short, so it may publish as a normal post.';
    return draftOf({ ok: true, kind: 'article', body, note });
  }

  async draftPoll(topic, seed = null) {
    let options = splitOptions(topic);
    const term = topicTerm(topic);
    if (options.length < 2 && term) {
      const base = singularPhrase(term);
      const kinds = await this.brain.examples(base);
      if (kinds.length >= 2) {
        options = pick(kinds, Math.min(4, kinds.length), seed).map((k) => k.charAt(0).toUpperCase() + k.slice(1));
        return this.poll(`Which ${base} do you like best?`, options, `A quick poll about ${term}. Vote, then tell us why in the comments.`, 'Options are extracted from unverified public posts.');
      }
      return draftOf({ kind: 'poll', error: 'I need two options (“coffee or tea”) or a topic whose kinds I know, like “animals”.' });
    }
    if (options.length < 2) return draftOf({ kind: 'poll', error: 'Give me a topic or two options, for example “make a poll: coffee or tea”.' });
    return this.poll(`Which do you prefer: ${listPhrase(options)}?`, options, 'Vote below, then tell us why in the comments.', 'Options are exactly the ones you gave me.');
  }

  poll(question, options, body, note) {
    const unique = new Map();
    for (let o of options) { o = String(o).replace(/\s+/g, ' ').trim(); if (o && !unique.has(o.toLowerCase())) unique.set(o.toLowerCase(), o.slice(0, 80)); }
    options = [...unique.values()].slice(0, 4);
    if (options.length < 2) return draftOf({ kind: 'poll', error: 'A poll needs at least two distinct options.' });
    if ([...options, question].some(hasBlockedTerm)) return draftOf({ kind: 'poll', error: "I won't write that poll." });
    return draftOf({ ok: true, kind: 'poll', body, pollQuestion: question.slice(0, 200), pollOptions: options, note });
  }

  // ------------------------------------------------------------------ Cro's own ideas (an admin approves them unless autopublish is on)
  async autonomous(today = new Date(), { allowArticle = false } = {}) {
    const day = Math.floor(today.getTime() / 86400000);
    const tags = await this.store.trendingHashtags({ limit: 4, minUses: 2 });
    const tagPoll = () => this.poll('Which topic should we dig into next?', tags.map(([t]) => `#${t}`),
      'These are the most-used topics on Crowdwide this week. Vote for the one you want more of.', "Built from this week's most-used public hashtags.");
    if (day % 2 === 0 && tags.length >= 3) return tagPoll();
    const factDraft = await this.factPost(day, allowArticle);
    if (factDraft) return factDraft;
    return tags.length >= 3 ? tagPoll() : null;
  }

  async factPost(day, allowArticle) {
    const topics = (await this.brain.topics()).filter((t) => !t.includes(' ') && t.length > 2);
    for (const term of pick(topics, 40, day)) {
      const facts = sentencesOf(await this.brain.describe(term, 6));
      if (facts.length < 2) continue;
      if (allowArticle && facts.length >= 3) {
        const a = await this.draftArticle(term);
        if (a.ok) return a;
      }
      const tag = slugTag(term);
      const reports = facts.slice(0, 3).map((f) => `An unverified public post reports: ${f}`).join(' ');
      return draftOf({ ok: true, kind: 'post', body: sanitizePublic(`${reports}\n\nWhat else do you know about ${term}? #${tag}`, 3900),
        note: 'Statements are unverified reports extracted from public posts; check them before approval.' });
    }
    return null;
  }

  quoteCommentary(postBody) {
    const r = this.brain.summarize(postBody);
    const text = r.text.split('\n\nKey terms:')[0].trim();
    return r.ok && text ? text : '';
  }
}

module.exports = { Writer, singularPhrase };
