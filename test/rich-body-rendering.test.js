const test = require('node:test');
const assert = require('node:assert/strict');
const { renderRichBody } = require('../src/services/mentions');

test('renderRichBody wraps a single line in one paragraph', () => {
  const html = renderRichBody('Just a normal short post.');
  assert.equal(html, '<p>Just a normal short post.</p>');
});

test('renderRichBody splits blank-line-separated text into separate paragraphs', () => {
  const html = renderRichBody('First paragraph.\n\nSecond paragraph.');
  assert.equal(html, '<p>First paragraph.</p><p>Second paragraph.</p>');
});

test('renderRichBody turns a single newline within a paragraph into a line break', () => {
  const html = renderRichBody('Line one\nLine two');
  assert.equal(html, '<p>Line one<br>Line two</p>');
});

test('renderRichBody renders a "# heading" line on its own as a heading, not a paragraph', () => {
  const html = renderRichBody('Intro paragraph.\n\n# A Heading\n\nMore text.');
  assert.equal(html, '<p>Intro paragraph.</p><h3>A Heading</h3><p>More text.</p>');
});

test('renderRichBody caps heading depth at h4 for ### and deeper', () => {
  assert.match(renderRichBody('## Two hashes'), /^<h4>Two hashes<\/h4>$/);
  assert.match(renderRichBody('### Three hashes'), /^<h4>Three hashes<\/h4>$/);
});

test('renderRichBody groups consecutive "- " lines into a bullet list', () => {
  const html = renderRichBody('- First\n- Second\n- Third');
  assert.equal(html, '<ul><li>First</li><li>Second</li><li>Third</li></ul>');
});

test('renderRichBody applies **bold** and *italic* inline formatting', () => {
  const html = renderRichBody('This is **bold** and this is *italic*.');
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
});

test('renderRichBody never lets user content inject real HTML tags (escapes before formatting)', () => {
  const html = renderRichBody('<img src=x onerror=alert(1)> and **<script>evil()</script>**');
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /<script>evil/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  // the bold markers still wrap the escaped, inert text
  assert.match(html, /<strong>&lt;script&gt;evil\(\)&lt;\/script&gt;<\/strong>/);
});

test('renderRichBody still links @mentions inside rich text', () => {
  const html = renderRichBody('Thanks @Alice_1 for the help!');
  assert.match(html, /href="\/search\?q=%40alice_1"/);
  assert.match(html, />@Alice_1<\/a>/);
});

test('renderRichBody renders fenced code safely with a language label and copy control', () => {
  const html = renderRichBody('Example:\n\n```js\nconst value = "<script>nope</script>";\n```');
  assert.match(html, /<p>Example:<\/p>/);
  assert.match(html, /class="language-javascript"/);
  assert.match(html, /data-code-language-label>javascript</);
  assert.match(html, /data-copy-code/);
  assert.match(html, /const value = &quot;&lt;script&gt;nope&lt;\/script&gt;&quot;;/);
  assert.doesNotMatch(html, /<script>nope/);
});

test('renderRichBody does not turn mentions or Markdown into links or formatting inside code', () => {
  const html = renderRichBody('```\n@alice **not bold**\n```');
  assert.match(html, /@alice \*\*not bold\*\*/);
  assert.doesNotMatch(html, /mention-link|<strong>not bold/);
});

test('renderRichBody supports unlabelled fenced blocks for client-side language detection', () => {
  const html = renderRichBody('```\nconst count = 3;\n```');
  assert.match(html, /data-code-language-label>Auto-detect</);
  assert.doesNotMatch(html, /class="language-/);
  assert.match(html, /data-copy-code/);
});

test('renderRichBody ignores unsupported language names rather than emitting a Prism fetch class', () => {
  const html = renderRichBody('```not-a-language\nconst count = 3;\n```');
  assert.match(html, /data-code-language-label>Auto-detect</);
  assert.doesNotMatch(html, /language-not-a-language/);
});


test('renderRichBody expands a GIPHY token inline at its original text position', () => {
  const url = 'https://media0.giphy.com/media/example/giphy.gif';
  const token = '[[cw-gif:' + encodeURIComponent(url) + ']]';
  const html = renderRichBody('Before the GIF.\n\n' + token + '\n\nAfter the GIF.');
  const imageAt = html.indexOf('<img class="post-inline-gif"');
  assert.ok(imageAt > html.indexOf('Before the GIF.'));
  assert.ok(html.indexOf('After the GIF.') > imageAt);
  assert.match(html, /src="https:\/\/media0\.giphy\.com\/media\/example\/giphy\.gif"/);
});

test('renderRichBody rejects non-GIPHY URLs in inline GIF tokens', () => {
  const token = '[[cw-gif:' + encodeURIComponent('https://example.com/tracker.gif') + ']]';
  const html = renderRichBody('Before ' + token + ' after.');
  assert.doesNotMatch(html, /post-inline-gif|example\.com/);
});

test('renderRichBody returns an empty string for empty input', () => {
  assert.equal(renderRichBody(''), '');
  assert.equal(renderRichBody('   \n\n   '), '');
});
