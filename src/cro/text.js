'use strict';
// Text cleaning shared by learning (what goes in) and publishing (what comes out).
const URL_RE = /(?:https?:\/\/|www\.)\S+/gi;
const EMAIL_RE = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g;
const PHONE_RE = /(?<!\w)\+?\d[\d\s().-]{7,}\d(?!\w)/g;
const MENTION_RE = /(?<![\w@])@([A-Za-z0-9][A-Za-z0-9._-]{1,39})/g;
const HASHTAG_RE = /(?<![\w#])#([A-Za-z0-9_]{2,30})/g;
const CODE_FENCE_RE = /```[\s\S]*?```/g;
const MARKDOWN_NOISE_RE = /[*_`>~|]+/g;
const SENTENCE_END_RE = /[.!?…]["')\]]*$/;

const BASE_BLOCKLIST = new Set(['fuck', 'fucking', 'fucked', 'shit', 'shitty', 'bitch', 'bastard', 'asshole', 'cunt',
  'dickhead', 'motherfucker', 'bullshit', 'whore', 'slut']);
const CRO_HANDLES = ['cro', 'croai', 'cro_ai', 'cro-ai', 'cro.ai'];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
const CRO_HANDLE_RE = new RegExp(`(?<![\\w@])@(?:${CRO_HANDLES.map(esc).join('|')})(?![A-Za-z0-9])`, 'gi');

function blocklist() {
  const extra = String(process.env.CRO_AI_BLOCKLIST || '').split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
  return new Set([...BASE_BLOCKLIST, ...extra]);
}
function hasBlockedTerm(text) {
  const list = blocklist();
  return (String(text).toLowerCase().match(/[a-z']+/g) || []).some((w) => list.has(w));
}
const wordCount = (text) => (String(text || '').match(/\S+/g) || []).length;

function looksEnglish(text, threshold = 0.85) {
  const letters = [...String(text)].filter((c) => /\p{L}/u.test(c));
  if (letters.length < 8) return false;
  const ascii = letters.filter((c) => c.charCodeAt(0) < 128).length;
  return ascii / letters.length >= threshold;
}

function stripHandles(text) {
  let out = String(text || '').replace(CRO_HANDLE_RE, ' ');
  out = out.replace(/\s+/g, ' ').replace(/\s+([,;:.!?])/g, '$1');
  return out.replace(/^[\s,:;-]+|[\s,:;-]+$/g, '');
}
const hasCroHandle = (text) => new RegExp(CRO_HANDLE_RE.source, 'i').test(String(text || ''));

const ensureSentenceEnd = (line) => {
  line = line.trim();
  if (!line) return '';
  return SENTENCE_END_RE.test(line) ? line : `${line}.`;
};

// Turn a post or comment into plain sentences worth learning from, or null.
function cleanForLearning(text, { minChars = 20, maxChars = 1500 } = {}) {
  if (!text) return null;
  let t = String(text).replace(CODE_FENCE_RE, ' ').replace(URL_RE, ' ').replace(EMAIL_RE, ' ')
    .replace(PHONE_RE, ' ').replace(MENTION_RE, ' ').replace(HASHTAG_RE, '$1').replace(MARKDOWN_NOISE_RE, ' ');
  t = t.replace(/^\s*#{1,6}\s*/gm, '');
  const lines = [];
  for (const raw of t.split(/\n+/)) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (line.split(' ').filter(Boolean).length < 3 || hasBlockedTerm(line)) continue;
    lines.push(ensureSentenceEnd(line));
  }
  const cleaned = lines.join(' ').slice(0, maxChars).trim();
  if (cleaned.length < minChars || !looksEnglish(cleaned)) return null;
  return cleaned;
}

function trimChars(text, limit) {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '), cut.lastIndexOf('\n'));
  if (end >= limit * 0.5) return cut.slice(0, end + 1).trimEnd();
  return `${cut.trimEnd()}…`;
}

// Make text safe for Cro to publish: nobody gets pinged, no links, no blocked words, bounded length.
function sanitizePublic(text, maxChars = 1500) {
  let t = String(text || '').replace(URL_RE, '').replace(EMAIL_RE, '').replace(MENTION_RE, (_, name) => name);
  t = t.split('\n').map((line) => line.replace(/[ \t]+/g, ' ').trimEnd()).join('\n');
  t = t.replace(/\n{3,}/g, '\n\n').trim();
  const list = blocklist();
  t = t.split(' ').filter((w) => !list.has(w.toLowerCase().replace(/[^a-z']/g, ''))).join(' ');
  return trimChars(t, maxChars);
}

function trimWords(text, limit) {
  const words = String(text).split(/\s+/).filter(Boolean);
  if (words.length <= limit) return String(text).trim();
  const cut = words.slice(0, limit).join(' ');
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (end >= cut.length * 0.6) return cut.slice(0, end + 1).trim();
  return `${cut.trim().replace(/[,;:]+$/, '')}…`;
}

function slugTag(topic) {
  const tag = String(topic || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  return tag.length >= 2 ? tag.slice(0, 30) : '';
}

const short = (text, limit = 80) => {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length <= limit ? t : `${t.slice(0, limit - 1)}…`;
};
const splitSentences = (text) => String(text || '').split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);

module.exports = {
  CRO_HANDLES, hasBlockedTerm, wordCount, looksEnglish, stripHandles, hasCroHandle, cleanForLearning,
  sanitizePublic, trimChars, trimWords, slugTag, short, splitSentences
};
