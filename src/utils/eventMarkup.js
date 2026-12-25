'use strict';
// The small formatting language of event emails. Everything typed is HTML-escaped first and only
// the tags below are turned into markup, with inline styles that email clients keep. Unclosed or
// unknown tags stay as harmless text, so the output is always well formed.
//   [b] [i] [u] [center]  [color=#e11d48]  [bg=#fff3bf]  [size=small|large|xl]
//   [link=https://…]text[/link]   [button=https://…]label[/button]
//   "# Heading", "## Smaller heading", "- list item"

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function safeUrl(value) {
  try {
    const url = new URL(String(value).trim());
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : '';
  } catch (error) {
    return '';
  }
}

const SIZES = { small: '12px', large: '19px', xl: '25px' };
const HEX = /^#[0-9a-f]{6}$/i;
const FONT = 'font-family:Arial,Helvetica,sans-serif;';

const TAGS = {
  b: () => ['<strong>', '</strong>'],
  i: () => ['<em>', '</em>'],
  u: () => ['<u>', '</u>'],
  center: () => ['<span style="display:block;text-align:center;">', '</span>'],
  color: (value) => HEX.test(value) && [`<span style="color:${value};">`, '</span>'],
  bg: (value) => HEX.test(value) && [`<span style="background-color:${value};padding:0 3px;border-radius:3px;">`, '</span>'],
  size: (value) => Object.hasOwn(SIZES, value) && [`<span style="font-size:${SIZES[value]};line-height:1.4;">`, '</span>'],
  link: (value) => safeUrl(value) && [`<a href="${escapeHtml(safeUrl(value))}" style="color:#4d56d8;text-decoration:underline;">`, '</a>'],
  button: (value) => safeUrl(value) && [`<a href="${escapeHtml(safeUrl(value))}" style="display:inline-block;padding:13px 24px;border-radius:10px;background-color:#5c63ed;color:#ffffff;${FONT}font-size:14px;font-weight:bold;text-decoration:none;">`, '</a>']
};

const TOKEN = /\[(\/?)(b|i|u|center|color|bg|size|link|button)(?:=([^\]\s]{1,500}))?\]/gi;

// Matches opening and closing tags with a stack, so nesting can never produce broken HTML.
function inline(text) {
  const tokens = [];
  const open = [];
  for (const match of String(text).matchAll(TOKEN)) {
    const [raw, closing, name, value = ''] = match;
    const token = { start: match.index, end: match.index + raw.length, html: null };
    const tag = name.toLowerCase();
    if (!closing) {
      const pair = TAGS[tag](value);
      if (pair) { open.push({ tag, token, close: pair[1], open: pair[0] }); tokens.push(token); }
    } else if (open.length && open[open.length - 1].tag === tag) {
      const entry = open.pop();
      entry.token.html = entry.open;
      token.html = entry.close;
      tokens.push(token);
    }
  }
  let out = '';
  let last = 0;
  for (const token of tokens) {
    if (token.html === null) continue;
    out += escapeHtml(text.slice(last, token.start)) + token.html;
    last = token.end;
  }
  return (out + escapeHtml(text.slice(last))).replace(/\n/g, '<br>');
}

function renderEventMail(source) {
  const paragraph = 'margin:0 0 14px;color:#4b5268;' + FONT + 'font-size:15px;line-height:1.75;';
  return String(source || '').replace(/\r\n?/g, '\n').split(/\n{2,}/).filter((block) => block.trim()).map((block) => {
    const lines = block.split('\n');
    if (lines.every((line) => line.startsWith('- '))) {
      return `<ul class="em-p" style="${paragraph}padding-left:20px;">${lines.map((line) => `<li>${inline(line.slice(2))}</li>`).join('')}</ul>`;
    }
    const heading = /^(#{1,2}) (.*)$/.exec(block);
    if (heading && lines.length === 1) {
      const size = heading[1].length === 1 ? '23px' : '18px';
      return `<h2 class="em-h" style="margin:6px 0 12px;color:#202641;${FONT}font-size:${size};line-height:1.35;">${inline(heading[2])}</h2>`;
    }
    return `<div class="em-p" style="${paragraph}">${inline(block)}</div>`;
  }).join('');
}

const plainText = (source) => String(source || '')
  .replace(/\[(?:link|button)=([^\]\s]+)\]([\s\S]*?)\[\/(?:link|button)\]/gi, '$2: $1')
  .replace(TOKEN, '')
  .replace(/^#{1,2} /gm, '');

module.exports = { renderEventMail, plainText, safeUrl };
