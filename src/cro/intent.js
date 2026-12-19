'use strict';
// Work out what a member is asking Cro AI to do. Plain regular expressions: predictable, nothing to train.
const QUESTION_WORDS = new Set(['who', 'what', 'where', 'when', 'why', 'how', 'which', 'whose', 'whom']);
const COMPARE = /^(?:compare|contrast|difference between)\b/i;
const DESCRIBE = /^(?:describe|define|explain|what is|what are)\b/i;
const EXAMPLES = /^(?:give|list|name)\s+(?:me\s+)?(?:some\s+)?examples?\b/i;
const GREETING = /^(?:hi|hello|hey|good morning|good afternoon|good evening)\b/i;
const THANKS = /^(?:thanks|thank you|thx)\b/i;
const WRITE = /^(?:write|draft|create|make|compose)\b/i;
const DRAFT_RE = new RegExp(
  '^(?:(?:please|pls|hey|hi)\\s+)*(?:(?:can|could|would|will)\\s+you\\s+)?(?:(?:please|pls)\\s+)?' +
  '(?:write|draft|create|make|compose|prepare|put together|start)\\s+(?:me\\s+|us\\s+)?' +
  '(?:an?\\s+|the\\s+|some\\s+)?(?:(?:new|short|quick|little|small|simple)\\s+)*' +
  '(?<kind>blog post|post|article|poll|survey)\\b' +
  '(?:\\s+(?:for me|for us|please))*\\s*(?:about|on|regarding|around|covering|called|titled|:|-)?\\s*(?<topic>[\\s\\S]*)$', 'i');
const SUMMARY_RE = new RegExp(
  '^(?:please\\s+)?(?:summari[sz]e|summary|tl;?\\s?dr|sum (?:it )?up|give me (?:a |the )?(?:summary|tl;?\\s?dr|gist)|' +
  'shorten|key points|what(?:\'s| is) (?:this|the post|the article) about|what does (?:this|it) (?:say|mean)|' +
  'explain(?: this| it| that| the post| the article)?)\\b[^:\\-]{0,25}?[:\\-]?\\s*(?<text>[\\s\\S]*)$', 'i');
const REPHRASE_RE = new RegExp(
  '^(?:please\\s+)?(?:rephrase|reword|paraphrase|simplify|say (?:this|it|that) (?:differently|another way)|' +
  'put (?:this|it) (?:in|into) (?:simple|plain) (?:words|terms|english))\\b[^:\\-]{0,20}?[:\\-]?\\s*(?<text>[\\s\\S]*)$', 'i');
const CHECK_RE = new RegExp(
  '^(?:is|are|was|were)\\s+(?:this|that|it|the (?:post|article|claim|story))\\s+' +
  '(?:true|correct|right|accurate|real|legit|legitimate|fake|false|a fact|factual|reliable)\\??$|' +
  '^(?:please\\s+)?(?:fact[- ]?check|verify|check)\\b(?:\\s+(?:this|it|that|the post))?\\s*[:\\-]?\\s*(?<text>[\\s\\S]*)$|' +
  '^(?:does|do)\\s+(?:this|that|it)\\s+(?:make sense|hold up|add up)\\??$', 'i');
const LEARN_RE = /^(?:please\s+)?(?:learn|remember|memori[sz]e|teach|study|understand|read)\b/i;
const QUOTE_SRC = '\\b(?:re-?post|quote[- ]?post|quote (?:this|it|that)|boost this)\\b';
const REPLY_POST_SRC = '\\breply (?:with|using|via|as) (?:a )?post\\b|\\bpost (?:a )?reply\\b';
const MATH_RE = /\d\s*[-+*/^x×÷%]\s*\d|\bsquare root\b|\bpercent of\b|\bsqrt\b/i;
const GENERIC_TOPICS = new Set(['', 'something', 'anything', 'whatever', 'stuff', 'it', 'this', 'that', 'me', 'one']);

const intent = (name, delivery = 'comment', extra = {}) => ({ name, delivery, draftKind: '', topic: '', text: '', question: '', ...extra });

function pickDelivery(text) {
  if (new RegExp(REPLY_POST_SRC, 'i').test(text)) {
    return ['reply_post', text.replace(new RegExp(`[,;]?\\s*(?:${REPLY_POST_SRC})`, 'i'), '').replace(/^[ ,;:-]+|[ ,;:-]+$/g, '')];
  }
  if (new RegExp(QUOTE_SRC, 'i').test(text)) {
    return ['quote_post', text.replace(new RegExp(`[,;]?\\s*(?:and\\s+|then\\s+|to\\s+)?${QUOTE_SRC}`, 'i'), '').replace(/^[ ,;:-]+|[ ,;:-]+$/g, '')];
  }
  return ['comment', text];
}

function looksLikeQuestion(text) {
  const t = text.trim();
  if (!t) return false;
  const first = t.toLowerCase().split(/\W+/)[0];
  return t.endsWith('?') || QUESTION_WORDS.has(first) || ['define', 'explain'].includes(first) || MATH_RE.test(t)
    || COMPARE.test(t) || EXAMPLES.test(t) || DESCRIBE.test(t) || WRITE.test(t);
}

function classify(command) {
  let text = String(command || '').replace(/\s+/g, ' ').trim();
  let delivery;
  [delivery, text] = pickDelivery(text);
  const bare = text.replace(/^[ .!?]+|[ .!?]+$/g, '');
  if (!bare || ['this', 'it', 'that', 'this post'].includes(bare.toLowerCase())) return intent('empty', delivery);
  if (THANKS.test(bare)) return intent('thanks', delivery);
  if (GREETING.test(text)) return intent('greeting', delivery);
  let m = DRAFT_RE.exec(text);
  if (m) {
    let kind = m.groups.kind.toLowerCase();
    kind = { 'blog post': 'article', survey: 'poll' }[kind] || kind;
    return intent('draft', 'comment', { draftKind: kind, topic: (m.groups.topic || '').replace(/^[ .!:-]+|[ .!:-]+$/g, '') });
  }
  if (LEARN_RE.test(text)) return intent('refuse_learn', delivery);
  m = CHECK_RE.exec(text);
  if (m) return intent('check', delivery, { text: (m.groups?.text || '').trim() });
  m = REPHRASE_RE.exec(text);
  if (m) return intent('rephrase', delivery, { text: (m.groups.text || '').trim() });
  m = SUMMARY_RE.exec(text);
  if (m) return intent('summarize', delivery, { text: (m.groups.text || '').trim() });
  if (looksLikeQuestion(text)) {
    let topic = text.replace(new RegExp(
      '^(?:please\\s+)?(?:what(?:\\s+is|\\s+are)?|who(?:\\s+is|\\s+are)?|where(?:\\s+is|\\s+are)?|' +
      'when(?:\\s+did|\\s+was|\\s+is)?|why(?:\\s+can|\\s+could|\\s+do|\\s+does|\\s+did|\\s+is|\\s+are|\\s+will|\\s+would)?|' +
      'how(?:\\s+do|\\s+does|\\s+did|\\s+is|\\s+are|\\s+can)?|define|explain|tell\\s+me\\s+(?:all\\s+)?about)\\b\\s*', 'i'), '')
      .replace(/^[ ?!.]+|[ ?!.]+$/g, '');
    topic = topic.replace(/[_-]+/g, ' ').trim();
    return intent('ask', delivery, { topic: topic || text, question: text });
  }
  return intent('help', delivery);
}

// 'coffee or tea' / 'cats, dogs or birds' / 'pizza vs pasta' -> ['coffee', 'tea']
function splitOptions(topic) {
  const text = String(topic).trim().replace(/^(?:which|what)\b.*?[:?]\s*/i, '');
  const parts = text.replace(/^[ ?.]+|[ ?.]+$/g, '').split(/\s*(?:,|\/|\bor\b|\bvs\.?\b|\bversus\b)\s*/i);
  const cleaned = [];
  for (let part of parts) {
    part = part.replace(/^[ ?.!]+|[ ?.!]+$/g, '').replace(/^(?:and|the|a|an)\s+/i, '');
    if (part && !cleaned.some((c) => c.toLowerCase() === part.toLowerCase()) && part.length <= 80) cleaned.push(part);
  }
  return cleaned.length >= 2 ? cleaned.slice(0, 4) : [];
}

function topicTerm(topic) {
  let t = String(topic).trim().replace(/^(?:about|on|regarding|around|covering)\s+/i, '').replace(/^(?:the|a|an)\s+/i, '');
  t = t.replace(/[?.!]+$/, '').trim().toLowerCase();
  return GENERIC_TOPICS.has(t) ? '' : t;
}

module.exports = { classify, splitOptions, topicTerm, looksLikeQuestion };
