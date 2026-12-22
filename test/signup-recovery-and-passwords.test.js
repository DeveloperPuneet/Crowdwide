// Sign-up friction fixes, the "add a password" flow for Google/GitHub accounts, and public-page SEO.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const mongoose = require('mongoose');
mongoose.set('bufferCommands', false);

const mailer = require('../src/services/mailer');
mailer.sendVerificationCode = () => {};
mailer.sendSecurityAlert = () => {};

const User = require('../src/models/User');
const AccountEvent = require('../src/models/AccountEvent');
const { icon } = require('../src/utils/icons');
const auth = require('../src/controllers/authController');
const settings = require('../src/controllers/settingsController');
const passwordGate = require('../src/middleware/passwordGate');
const { flagPasswordlessAccounts } = require('../src/services/passwordAudit');
const seo = require('../src/utils/seo');
const web = require('../src/controllers/webController');
const siteConfig = require('../src/services/siteConfig');
siteConfig.getSiteConfig = async () => ({ wavesWelcomeBonus: 25 });

const views = path.join(__dirname, '..', 'src', 'views');
const render = (file, data = {}) => ejs.renderFile(path.join(views, file), { icon, csrfToken: 'tok', flash: null, currentUser: null, appUrl: 'https://x.test', cspNonce: '', analyticsEvents: [], ...data });

function call(handler, { body = {}, query = {}, session = {} } = {}) {
  const req = { body, query, params: {}, ip: '1.2.3.4', sessionID: 's', get: () => '', session: { ...session } };
  return new Promise((resolve, reject) => {
    const res = { redirect: (to) => resolve({ to, req }), render: (view, data) => resolve({ view, data, req }), status() { return this; }, json: (value) => resolve({ json: value, req }) };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

test('a failed sign-up check keeps the typed name and email (never the password) and explains what went wrong', async () => {
  const wrong = await call(auth.register, { body: { name: 'Asha', email: 'asha@example.com', password: 'a-long-passphrase-1', captchaAnswer: '99', acceptTerms: 'on' }, session: { captcha: { answer: 7, createdAt: Date.now() - 5000 } } });
  assert.equal(wrong.to, '/auth/register');
  assert.match(wrong.req.session.flash.message, /answer was not correct/);
  assert.deepEqual(wrong.req.session.registerDraft, { name: 'Asha', email: 'asha@example.com' });
  assert.equal(JSON.stringify(wrong.req.session).includes('a-long-passphrase'), false);

  const lost = await call(auth.register, { body: { name: 'Asha', email: 'asha@example.com', password: 'a-long-passphrase-1', captchaAnswer: '7', acceptTerms: 'on' } });
  assert.match(lost.req.session.flash.message, /timed out/, 'a lost session is reported as such, not as a wrong answer');

  const page = await call(auth.registerPage, { session: { registerDraft: { name: 'Asha', email: 'asha@example.com' } } });
  assert.equal(page.data.draft.email, 'asha@example.com');
  assert.equal(page.data.pagePath, '/auth/register');
  assert.equal(page.data.noIndex, false);
  assert.equal(page.req.session.registerDraft, undefined, 'the draft is used once');
});

test('the verify page offers resend, spam tips and a way to change the address; the sign-up page is indexable', async () => {
  const verify = await render('pages/verify.ejs', { title: 'Verify your email', pagePath: '/auth/verify', email: 'asha@example.com' });
  assert.match(verify, /action="\/auth\/resend"/);
  assert.match(verify, /Send me a new code/);
  assert.match(verify, /Spam/);
  assert.match(verify, /autocomplete="one-time-code"/);
  assert.match(verify, /content="noindex,nofollow"/);

  const register = await render('pages/register.ejs', { title: 'Create your account', pagePath: '/auth/register', noIndex: false, captcha: { a: 3, b: 4 }, turnstileSiteKey: '', socialProviders: [], draft: { name: 'Asha', email: 'a@b.co' }, welcomeBonus: 25, structuredData: seo.registerStructuredData(), description: 'Join Crowdwide for free.' });
  assert.match(register, /what is 3 \+ 4\?/, 'the captcha wording the e2e suite relies on is unchanged');
  assert.match(register, /value="a@b.co"/);
  assert.match(register, /index,follow/);
  assert.match(register, /rel="canonical" href="https:\/\/x\.test\/auth\/register"/);
  assert.match(register, /application\/ld\+json/);
  assert.match(register, /25 Waves welcome bonus/);
});

test('the landing page carries a how-it-works section, a visible FAQ matching its JSON-LD, and a guest join bar', async () => {
  const html = await render('pages/home.ejs', { title: 'Find your people', pagePath: '/', faq: seo.HOME_FAQ, structuredData: seo.homeStructuredData(), stats: { members: 2, posts: 3, communities: 1, communitiesAreLive: true, topCommunities: [] }, viralPosts: [], popularPeople: [], topWaveEarners: [], brandAmbassadors: [], partners: [] });
  assert.match(html, /id="how-it-works"/);
  assert.match(html, /class="guest-join-bar"/);
  assert.doesNotMatch(html, /Live from MongoDB/);
  for (const item of seo.HOME_FAQ) assert.ok(html.includes(item.q.replace(/'/g, '&#39;')), `FAQ "${item.q}" is visible on the page`);
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  assert.ok(ld['@graph'].some((node) => node['@type'] === 'FAQPage'));
  assert.ok(ld['@graph'].some((node) => node['@type'] === 'Organization'));
});

test('robots.txt opens only the sign-up page under /auth/ and the sitemap lists it', async () => {
  const res = { type() { return this; }, send(text) { this.text = text; return this; } };
  web.robots({}, res);
  assert.match(res.text, /Allow: \/auth\/register/);
  assert.match(res.text, /Disallow: \/auth\//);
  assert.match(res.text, /Disallow: \/account\//);
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'src/controllers/webController.js'), 'utf8').includes("'/auth/register'"));
});

test('staff without a password are sent to set one; everyone else and every static/auth path pass through', () => {
  const run = (user, pathName, method = 'GET', xhr = false) => {
    let redirected = null; let passed = false;
    passwordGate({ method, path: pathName, originalUrl: pathName, get: () => (xhr ? 'XMLHttpRequest' : '') }, { locals: { currentUser: user }, redirect: (to) => { redirected = to; } }, () => { passed = true; });
    return { redirected, passed };
  };
  const staff = { needsPanelPassword: true };
  assert.match(run(staff, '/dashboard').redirected, /^\/account\/set-password\?next=%2Fdashboard$/);
  assert.equal(run(staff, '/account/set-password').passed, true);
  assert.equal(run(staff, '/auth/logout').passed, true);
  assert.equal(run(staff, '/css/style.css').passed, true);
  assert.equal(run(staff, '/dashboard', 'POST').passed, true);
  assert.equal(run(staff, '/notifications', 'GET', true).passed, true);
  assert.equal(run({ needsPanelPassword: false, needsPassword: true }, '/dashboard').passed, true, 'regular members are reminded, never blocked');
  assert.equal(run(null, '/dashboard').passed, true);
});

test('setting a password: weak and mismatched ones are refused; a good one is saved once and clears the flag', async () => {
  const user = { _id: new mongoose.Types.ObjectId(), name: 'Ravi Kumar', email: 'ravi@example.com', role: 'moderator', passwordSet: false, notificationPreferences: {}, async save() { this.saved = true; } };
  User.findById = async () => user;
  const session = { user: { id: 'u1' } };
  const weak = await call(settings.setPanelPassword, { body: { newPassword: 'password1', confirmPassword: 'password1' }, session });
  assert.match(weak.req.session.flash.message, /too easy to guess/);
  assert.equal(user.passwordSet, false);
  const mismatch = await call(settings.setPanelPassword, { body: { newPassword: 'a-good-passphrase-77', confirmPassword: 'different-passphrase' }, session });
  assert.match(mismatch.req.session.flash.message, /do not match/);
  const ok = await call(settings.setPanelPassword, { body: { newPassword: 'a-good-passphrase-77', confirmPassword: 'a-good-passphrase-77', next: '/moderator' }, session });
  assert.equal(ok.to, '/moderator');
  assert.equal(user.passwordSet, true);
  assert.ok(user.saved && user.password && user.password !== 'a-good-passphrase-77', 'stored hashed');
  const again = await call(settings.setPanelPassword, { body: { newPassword: 'another-passphrase-88', confirmPassword: 'another-passphrase-88' }, session });
  assert.match(again.req.session.flash.message, /already have a password/);
  const evil = await call(settings.setPanelPassword, { body: { newPassword: 'a-good-passphrase-77', confirmPassword: 'a-good-passphrase-77', next: '//evil.example' }, session });
  assert.ok(evil.req.session.flash.message);
});

test('the set-password page renders for staff and regular members', async () => {
  const staff = await render('pages/set-password.ejs', { title: 'Set your password', pagePath: '/account/set-password', staff: true, role: 'admin', email: 'a@b.co', providers: ['Google'], next: '' });
  assert.match(staff, /action="\/account\/set-password"/);
  assert.match(staff, /Required for admins/);
  assert.match(staff, /Sign out instead/);
  const member = await render('pages/set-password.ejs', { title: 'Set your password', pagePath: '/account/set-password', staff: false, role: 'user', email: 'a@b.co', providers: ['GitHub'], next: '' });
  assert.match(member, /Not now/);
});

test('the start-up audit flags only older social sign-ups that never set or changed a password', async () => {
  const updates = [];
  User.find = () => ({ select: () => ({ lean: async () => [{ _id: 'a' }, { _id: 'b' }, { _id: 'c' }] }) });
  AccountEvent.distinct = async () => ['b'];
  User.updateMany = async (filter, change) => { updates.push({ filter, change }); };
  const result = await flagPasswordlessAccounts();
  assert.deepEqual(result, { checked: 3, flagged: 2 });
  assert.deepEqual(updates[0].filter._id.$in, ['a', 'c']);
  assert.deepEqual(updates[0].change, { $set: { passwordSet: false } });
});

test('the admin overview shows the sign-up funnel and the accounts with no password', async () => {
  const src = fs.readFileSync(path.join(views, 'pages/admin.ejs'), 'utf8');
  assert.match(src, /Sign-up funnel/);
  assert.match(src, /Accounts with no password/);
  assert.match(fs.readFileSync(path.join(views, 'pages/settings.ejs'), 'utf8'), /href="\/account\/set-password"/);
});
