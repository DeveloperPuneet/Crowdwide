const test = require('node:test');
const assert = require('node:assert/strict');
const Post = require('../src/models/Post');
const { votePoll, closePoll } = require('../src/controllers/interactionController');

function request({ optionIndex = '0' } = {}) {
  return {
    params: { id: '507f1f77bcf86cd799439011' },
    body: { optionIndex },
    session: { user: { id: '507f1f77bcf86cd799439012' }, flash: null },
    get: (header) => header === 'X-Requested-With' ? 'XMLHttpRequest' : null
  };
}

function response() {
  return {
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
    redirect(url) { this.redirectedTo = url; return this; }
  };
}

test('a poll past its deadline rejects votes on the server', async (t) => {
  const post = {
    _id: '507f1f77bcf86cd799439011',
    author: '507f1f77bcf86cd799439012',
    status: 'published',
    poll: { endsAt: new Date(Date.now() - 1000), options: [{ label: 'A', votes: [] }, { label: 'B', votes: [] }] }
  };
  t.mock.method(Post, 'findById', () => Promise.resolve(post));
  const update = t.mock.method(Post, 'findOneAndUpdate');
  const req = request();
  const res = response();
  await votePoll(req, res);
  assert.equal(res.payload.ok, false);
  assert.match(res.payload.error, /poll has closed/i);
  assert.equal(update.mock.callCount(), 0);
});

test('a manually closed poll rejects later votes', async (t) => {
  const post = {
    _id: '507f1f77bcf86cd799439011',
    author: '507f1f77bcf86cd799439012',
    status: 'published',
    poll: { closedAt: new Date(Date.now() - 1000), options: [{ label: 'A', votes: [] }, { label: 'B', votes: [] }] }
  };
  t.mock.method(Post, 'findById', () => Promise.resolve(post));
  const update = t.mock.method(Post, 'findOneAndUpdate');
  const req = request();
  const res = response();
  await votePoll(req, res);
  assert.equal(res.payload.ok, false);
  assert.match(res.payload.error, /poll has closed/i);
  assert.equal(update.mock.callCount(), 0);
});

test('a poll author can close an active poll and persist the closure time', async (t) => {
  let captured;
  t.mock.method(Post, 'findOneAndUpdate', (filter, update) => {
    captured = { filter, update };
    return Promise.resolve({ _id: '507f1f77bcf86cd799439011' });
  });
  const req = request();
  const res = response();
  await closePoll(req, res);
  assert.equal(res.payload.ok, true);
  assert.equal(res.payload.closed, true);
  assert.equal(String(captured.filter.author), req.session.user.id);
  assert.ok(captured.update.$set['poll.closedAt'] instanceof Date);
});
