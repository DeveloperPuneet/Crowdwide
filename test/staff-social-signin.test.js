const test = require('node:test');
const assert = require('node:assert/strict');

process.env.GOOGLE_AUTH_CLIENT_ID = 'id';
process.env.GOOGLE_AUTH_CLIENT_SECRET = 'secret';
const User = require('../src/models/User');
const AccountEvent = require('../src/models/AccountEvent');
AccountEvent.create = async () => ({});
const oauth = require('../src/services/oauth');
const controller = require('../src/controllers/oauthController');

const member = (over = {}) => ({ _id: 'u1', role: 'moderator', email: 'mod@example.com', socialLogins: [], notificationPreferences: { security: false }, save: async () => {}, ...over });

async function callback(user, profile, { panel = 'moderator', owner = null } = {}) {
  oauth.fetchProfile = async () => ({ provider: 'google', providerId: 'g1', email: 'mod@example.com', emailVerified: true, ...profile });
  User.findById = async () => user;
  User.findOne = () => ({ select: async () => owner });
  const req = { params: { provider: 'google' }, query: { code: 'c', state: 's' }, session: { user: { id: 'u1' }, oauthAttempt: { provider: 'google', state: 's', verifier: 'v', startedAt: Date.now(), panel } } };
  const res = { to: null, code: 200, redirect(to) { this.to = to; }, status(c) { this.code = c; return this; }, render() {} };
  await controller.callback(req, res);
  return { req, res };
}

test('staff open their panel with a provider whose verified email is their own, and the login is linked', async () => {
  const user = member();
  const { req, res } = await callback(user);
  assert.equal(res.to, '/moderator');
  assert.ok(req.session.panelAccess.moderator === true || req.session.panelAccess.moderator > Date.now());
  assert.equal(user.socialLogins.length, 1);
});

test('a different email, a different linked identity or someone else\'s identity never opens the panel', async () => {
  for (const attempt of [
    await callback(member(), { email: 'other@example.com' }),
    await callback(member({ socialLogins: [{ provider: 'google', providerId: 'another' }] })),
    await callback(member(), {}, { owner: { _id: 'u2' } })
  ]) {
    assert.equal(attempt.res.to, '/moderator/access');
    assert.equal(attempt.req.session.panelAccess, undefined);
  }
});

test('the provider never grants a role: members and moderators are refused where they do not belong', async () => {
  const asMember = await callback(member({ role: 'user' }));
  assert.equal(asMember.res.code, 403);
  const modAsAdmin = await callback(member(), {}, { panel: 'admin' });
  assert.equal(modAsAdmin.res.code, 403);
  assert.equal(modAsAdmin.req.session.panelAccess, undefined);
});
