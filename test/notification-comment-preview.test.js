const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('comment notifications retain the exact comment and render an inline preview with a reply composer', () => {
  const schema = fs.readFileSync('src/models/Notification.js', 'utf8');
  const controller = fs.readFileSync('src/controllers/interactionController.js', 'utf8');
  const item = fs.readFileSync('src/views/partials/notification-item.ejs', 'utf8');
  assert.match(schema, /comment:\s*\{\s*type:\s*mongoose\.Schema\.Types\.ObjectId,\s*ref:\s*'Comment'/);
  assert.match(controller, /comment:\s*commentId/);
  assert.match(controller, /populate\(\{ path: 'comment'/);
  assert.match(item, /notification-comment-preview/);
  assert.match(item, /include\('comment-form'/);
  assert.match(item, /parent: n\.comment\._id/);
});

test('replies posted from the notification inbox are inserted into that notification preview', () => {
  const app = fs.readFileSync('public/js/app.js', 'utf8');
  assert.match(app, /form\.closest\('\.notification-comment-preview'\)/);
  assert.match(app, /notification-inline-reply-result/);
});
