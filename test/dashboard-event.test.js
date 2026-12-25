const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Regression: the event button's variable was declared in the wrong handler, so the dashboard crashed.
test('the dashboard declares the event it uses, inside its own handler', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'controllers', 'webController.js'), 'utf8');
  const dashboard = source.slice(source.indexOf('exports.dashboard ='), source.indexOf('exports.activityRecap ='));
  assert.match(dashboard, /const eventSpotlight =/);
  assert.match(dashboard, /const joinedEvent =/);
});

test('an unavailable page does not claim to be a 404', async () => {
  const ejs = require('ejs');
  const view = fs.readFileSync(path.join(__dirname, '..', 'src', 'views', 'pages', 'not-found.ejs'), 'utf8').replace(/<%- include\([\s\S]*?\) %>/g, '').replace(/<%- icon\([\s\S]*?%>/g, '');
  assert.doesNotMatch(ejs.render(view, { title: 'Dashboard unavailable' }), /404/);
  assert.match(ejs.render(view, { title: 'Page not found' }), /404/);
});
