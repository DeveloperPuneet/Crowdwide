const test = require('node:test');
const assert = require('node:assert/strict');
const { parseFeed, targetExternalShare, COMPOSITION_STEP } = require('../src/services/hybridFeed');

test('adaptive hybrid share falls as native activity rises', () => {
  assert.equal(targetExternalShare(0), 1);
  assert.equal(targetExternalShare(0.5), 0.5);
  assert.equal(targetExternalShare(1), 0);
});

test('composition changes are deliberately gradual', () => {
  assert.equal(COMPOSITION_STEP, 0.03);
});

test('RSS and Atom entries are parsed with attribution and original links', () => {
  const xml = `<?xml version="1.0"?><rss><channel><item><title><![CDATA[Building a community]]></title><link>https://example.com/posts/1</link><description><![CDATA[A short excerpt &amp; details.]]></description><author>Example Author</author><pubDate>Wed, 01 Jan 2025 10:00:00 GMT</pubDate></item></channel></rss>`;
  const items = parseFeed(xml, { key: 'example', name: 'Example Site', url: 'https://example.com/feed.xml' });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Building a community');
  assert.equal(items[0].canonicalUrl, 'https://example.com/posts/1');
  assert.equal(items[0].sourceName, 'Example Site');
  assert.equal(items[0].authorName, 'Example Author');
});

test('invalid and non-http feed links are ignored', () => {
  const xml = '<rss><channel><item><title>Bad link</title><link>javascript:alert(1)</link></item></channel></rss>';
  assert.deepEqual(parseFeed(xml, { key: 'bad', name: 'Bad', url: 'https://example.com/feed' }), []);
});
