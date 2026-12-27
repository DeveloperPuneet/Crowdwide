const test = require('node:test');
const assert = require('node:assert/strict');
const softSubmit = require('../src/middleware/softSubmit');
const Post = require('../src/models/Post');
const Comment = require('../src/models/Comment');
const { getTrendingDiscussions } = require('../src/services/trending');

const run = (flash, target) => {
  const req = { method: 'POST', session: { flash }, get: (h) => ({ 'X-Soft-Submit': '1', referer: 'http://x/follow-requests' }[h]) };
  const res = { body: null, redirect() {}, json(b) { this.body = b; } };
  softSubmit(req, res, () => {});
  res.redirect(target);
  return { req, res };
};

test('a background form gets the flash message as JSON, and it is not repeated on the next page', () => {
  const { req, res } = run({ type: 'error', message: 'No.' }, '/follow-requests');
  assert.deepEqual([res.body.ok, res.body.message, res.body.samePage], [false, 'No.', true]);
  assert.equal(req.session.flash, undefined);
});

test('a redirect to another page keeps the message for that page', () => {
  const { req, res } = run({ type: 'success', message: 'Hi' }, '/admin/access');
  assert.equal(res.body.samePage, false);
  assert.ok(req.session.flash);
});

test('trending is topped up with the latest published posts when nothing was discussed', async () => {
  Comment.aggregate = async () => [];
  let asked;
  Post.find = (filter) => { asked = filter; return { sort: () => ({ limit: () => ({ select: () => ({ populate: () => ({ populate: () => ({ lean: async () => [{ _id: 'p1', body: 'Fresh', author: { isVerified: true }, community: null }] }) }) }) }) }) }; };
  Post.populate = async (docs) => docs;
  const result = await getTrendingDiscussions({});
  assert.equal(result.length, 1);
  assert.equal(result[0].isLatest, true);
  assert.equal(asked.status, 'published');
  assert.ok(asked.$or, 'fallback must contain text, poll question, or media');
});
