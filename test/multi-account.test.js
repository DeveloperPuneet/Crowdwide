// Up to 3 accounts per browser: linking, the cap, switching, removing, and signing out into the next one.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');
const mongoose = require('mongoose');
mongoose.set('bufferCommands', false);

const mailer = require('../src/services/mailer');
mailer.sendVerificationCode = () => {};
mailer.sendSecurityAlert = () => {};
mailer.sendNewDeviceAlert = () => {};

const User = require('../src/models/User');
const LoginSession = require('../src/models/LoginSession');
const { icon } = require('../src/utils/icons');
const auth = require('../src/controllers/authController');

LoginSession.exists = async () => null;
LoginSession.findOneAndUpdate = async () => ({});
LoginSession.deleteOne = async () => ({});

const oid = () => new mongoose.Types.ObjectId();
const mkUser = (name) => ({ id: String(oid()), _id: oid(), name, email: `${name}@x.test`, role: 'user', isVerified: true });
const mkReq = (session = {}, body = {}) => ({ body, query: {}, params: {}, ip: '1.1.1.1', sessionID: 's1', get: () => '', session: { ...session } });
const mkRes = () => { const r = { out: {} }; r.redirect = (to) => { r.out.to = to; }; r.render = (v, d) => { r.out.view = v; r.out.data = d; }; r.status = (c) => { r.out.status = c; return r; }; r.json = (j) => { r.out.json = j; }; return r; };

test('adding an account links the previous one and the new one', async () => {
  const a = mkUser('a'); const b = mkUser('b');
  const req = mkReq({ user: { id: a.id }, addingAccount: true });
  await auth.establishSession(req, b);
  assert.deepEqual(req.session.linkedAccounts, [a.id, b.id]);
  assert.equal(req.session.user.id, b.id);
});

test('a plain sign-in does not link anything', async () => {
  const req = mkReq({});
  await auth.establishSession(req, mkUser('solo'));
  assert.equal(req.session.linkedAccounts, undefined);
});

test('never more than 3 accounts, and the newest sign-in is always kept', async () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(mkUser);
  const req = mkReq({ user: { id: c.id }, linkedAccounts: [a.id, b.id, c.id], addingAccount: true });
  await auth.establishSession(req, d);
  assert.equal(req.session.linkedAccounts.length, auth.MAX_LINKED_ACCOUNTS);
  assert.ok(req.session.linkedAccounts.includes(d.id));
});

test('switching only works for accounts already signed in on this browser', async () => {
  const a = mkUser('a'); const b = mkUser('b'); const stranger = mkUser('z');
  User.findById = async (id) => [a, b, stranger].find((u) => String(u.id) === String(id)) || null;
  const bad = mkRes();
  await auth.switchAccount(mkReq({ user: { id: a.id }, linkedAccounts: [a.id, b.id] }, { id: stranger.id }), bad);
  assert.equal(bad.out.to, '/dashboard');
  const req = mkReq({ user: { id: a.id }, linkedAccounts: [a.id, b.id] }, { id: b.id });
  req.session.flash = null;
  const ok = mkRes();
  await auth.switchAccount(req, ok);
  assert.equal(req.session.user.id, b.id);
  assert.deepEqual([...req.session.linkedAccounts].sort(), [a.id, b.id].sort());
});

test('removing a linked account keeps the current one and drops the target', () => {
  const [a, b, c] = ['a', 'b', 'c'].map(mkUser);
  const req = mkReq({ user: { id: a.id }, linkedAccounts: [a.id, b.id, c.id] }, { id: b.id });
  auth.removeLinkedAccount(req, mkRes());
  assert.deepEqual(req.session.linkedAccounts, [a.id, c.id]);
  const req2 = mkReq({ user: { id: a.id }, linkedAccounts: [a.id, c.id] }, { id: c.id });
  auth.removeLinkedAccount(req2, mkRes());
  assert.equal(req2.session.linkedAccounts, undefined);
});

test('signing out moves to the next linked account; "sign out of all" ends the session', async () => {
  const a = mkUser('a'); const b = mkUser('b');
  User.findById = async (id) => [a, b].find((u) => String(u.id) === String(id)) || null;
  const req = mkReq({ user: { id: a.id }, linkedAccounts: [a.id, b.id] });
  const res = mkRes();
  await auth.logout(req, res);
  assert.equal(req.session.user.id, b.id);
  assert.equal(res.out.to, '/dashboard');
  let destroyed = false;
  const req2 = mkReq({ user: { id: a.id }, linkedAccounts: [a.id, b.id] }, { all: '1' });
  req2.session.destroy = (cb) => { destroyed = true; cb(); };
  await auth.logout(req2, mkRes());
  assert.ok(destroyed);
});

test('add-account page refuses at the limit and otherwise renders the sign-in form in add mode', async () => {
  const [a, b, c] = ['a', 'b', 'c'].map(mkUser);
  const full = mkReq({ user: { id: a.id }, linkedAccounts: [a.id, b.id, c.id] });
  const r1 = mkRes();
  auth.addAccountPage(full, r1);
  assert.equal(r1.out.to, '/settings/account');
  const req = mkReq({ user: { id: a.id } });
  const r2 = mkRes();
  auth.addAccountPage(req, r2);
  assert.equal(req.session.addingAccount, true);
  const html = await ejs.renderFile(path.join(__dirname, '..', 'src', 'views', r2.out.view + '.ejs'), { icon, csrfToken: 't', flash: null, currentUser: null, appUrl: 'https://x.test', cspNonce: '', analyticsEvents: [], ...r2.out.data });
  assert.match(html, /\/auth\/add-account\/cancel/);
});

test('the switcher popover lists accounts, offers Add only below 3, and Sign out of all when linked', async () => {
  const file = path.join(__dirname, '..', 'src', 'views', 'partials', 'account-switcher.ejs');
  const base = { icon, csrfToken: 't', currentUser: { id: '1', name: 'A' } };
  const two = [{ id: '1', name: 'A', username: 'a', picture: '', current: true }, { id: '2', name: 'B', username: 'b', picture: '', current: false }];
  const html = await ejs.renderFile(file, { ...base, linkedAccounts: two, canAddAccount: true });
  assert.match(html, /data-acct-switch="2"/);
  assert.match(html, /data-acct-remove="2"/);
  assert.match(html, /href="\/auth\/add-account"/);
  assert.match(html, /Sign out of all accounts/);
  const three = [...two, { id: '3', name: 'C', username: '', picture: '/p.png', current: false }];
  const full = await ejs.renderFile(file, { ...base, linkedAccounts: three, canAddAccount: false });
  assert.doesNotMatch(full, /Add account/);
  assert.match(full, /3\/3/);
  const solo = await ejs.renderFile(file, { ...base, linkedAccounts: [], canAddAccount: true });
  assert.doesNotMatch(solo, /Sign out of all/);
});

test('switching quietly: no new-device email and no login event for a switch', async () => {
  const a = mkUser('a'); const b = mkUser('b');
  let alerts = 0; mailer.sendNewDeviceAlert = () => { alerts += 1; };
  LoginSession.exists = async () => ({});
  User.findById = async (id) => [a, b].find((u) => String(u.id) === String(id)) || null;
  const req = mkReq({ user: { id: a.id }, linkedAccounts: [a.id, b.id] }, { id: b.id });
  req.get = (h) => (h === 'X-Requested-With' ? 'XMLHttpRequest' : '');
  const res = mkRes();
  await auth.switchAccount(req, res);
  assert.equal(res.out.json.ok, true);
  assert.equal(alerts, 0);
  LoginSession.exists = async () => null;
});

test('removing an account over XHR answers JSON', () => {
  const [a, b] = ['a', 'b'].map(mkUser);
  const req = mkReq({ user: { id: a.id }, linkedAccounts: [a.id, b.id] }, { id: b.id });
  req.get = (h) => (h === 'X-Requested-With' ? 'XMLHttpRequest' : '');
  const res = mkRes();
  auth.removeLinkedAccount(req, res);
  assert.deepEqual(res.out.json, { ok: true });
});
