const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');
const Event = require('../src/models/Event');
const User = require('../src/models/User');
const Notification = require('../src/models/Notification');
const events = require('../src/services/events');
const { renderEventMail, plainText } = require('../src/utils/eventMarkup');
const { detectEventFile } = require('../src/middleware/uploads');
const { safeReturnPath } = require('../src/controllers/authController');
const { buildEventDailyDigest } = require('../src/services/mailer');
const { icon } = require('../src/utils/icons');

const view = (name, data) => ejs.renderFile(path.join(__dirname, '..', 'src', 'views', 'partials', `${name}.ejs`), { icon, csrfToken: 't', ...data });
const HOUR = 3600000;
const chain = (value) => ({ sort() { return this; }, limit() { return this; }, select() { return this; }, lean: async () => value });

test('email formatting keeps colour and size but never lets markup or script links through', () => {
  const html = renderEventMail('# Big [color=#ff0000]news[/color]\n\n[size=large]Hi[/size] <script>alert(1)</script> [link=javascript:alert(1)]x[/link] [b]open');
  assert.match(html, /<h2[^>]*>Big <span style="color:#ff0000;">news<\/span><\/h2>/);
  assert.match(html, /font-size:19px/);
  assert.doesNotMatch(html, /<script|href="javascript/);
  assert.match(html, /\[b\]open/);
  // Crossed tags cannot produce broken nesting.
  assert.doesNotMatch(renderEventMail('[b][i]x[/b][/i]'), /<\/strong><\/em>/);
  assert.equal(plainText('[button=https://a.test/x]Join[/button]'), 'Join: https://a.test/x');
});

test('event uploads are judged by their contents', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]);
  assert.equal(detectEventFile(png, 'wide'), 'image/png');
  assert.equal(detectEventFile(Buffer.from('<svg onload=alert(1)></svg>'), 'wide'), null);
  assert.equal(detectEventFile(Buffer.from('0000ftypisom0000'), 'video'), 'video/mp4');
  assert.equal(detectEventFile(png, 'video'), null);
});

test('guests can return to the event after signing up', () => {
  const next = `/dashboard?event=${'a'.repeat(24)}`;
  assert.equal(safeReturnPath(next), next);
  assert.equal(safeReturnPath('/dashboard?event=../admin'), null);
});

test('the banner offers both buttons while live and only the link before the start', async () => {
  const spotlight = { _id: 'b'.repeat(24), title: 'Jam', buttonText: 'Enter', prefill: '#nina #game', linkUrl: 'https://example.com/', startAt: new Date(Date.now() - HOUR), endAt: new Date(Date.now() + HOUR), images: { wide: { url: '/media/0/1' } }, phase: 'live' };
  const live = await view('event-spotlight', { spotlight, placement: 'feed', currentUser: { id: '1' } });
  assert.match(live, /data-composer-prefill="#nina #game"/);
  assert.match(live, /href="https:\/\/example.com\/"/);
  const guest = await view('event-spotlight', { spotlight, placement: 'landing' });
  assert.match(guest, /\/auth\/register\?next=%2Fdashboard%3Fevent%3D/);
  const soon = await view('event-spotlight', { spotlight: { ...spotlight, phase: 'upcoming' }, placement: 'landing' });
  assert.doesNotMatch(soon, />Enter</);
});

test('event-day windows count completed 24-hour periods and cap the final partial day', () => {
  const event = { startAt: new Date('2026-12-26T09:00:00.000Z'), endAt: new Date('2026-12-28T15:00:00.000Z') };
  assert.equal(events.completedEventDays(event, new Date('2026-12-27T08:59:59.000Z')), 0);
  assert.equal(events.completedEventDays(event, new Date('2026-12-27T09:00:00.000Z')), 1);
  assert.equal(events.completedEventDays(event, new Date('2026-12-28T15:00:00.000Z')), 3);
  const finalDay = events.eventDayWindow(event, 3);
  assert.equal(finalDay.start.toISOString(), '2026-12-28T09:00:00.000Z');
  assert.equal(finalDay.end.toISOString(), '2026-12-28T15:00:00.000Z');
});

test('daily event digest includes the day, event title and safely escaped participant posts', () => {
  const mail = buildEventDailyDigest(
    { _id: 'u1' },
    { _id: 'e1', title: 'NinjaDuel' },
    [{ _id: 'p1', author: { name: 'Asha' }, body: '<script>alert(1)</script> hello' }],
    1
  );
  assert.equal(mail.subject, 'Day 1 of NinjaDuel');
  assert.match(mail.html, /Day 1 of NinjaDuel/);
  assert.match(mail.html, /Asha participated/);
  assert.doesNotMatch(mail.html, /<script\b/i);
  assert.match(mail.text, /\/posts\/p1/);
});

test('admins are told exactly once when an event ends', async (t) => {
  let pending = { _id: 'e1', title: 'Jam' };
  t.mock.method(Event, 'findOneAndUpdate', async () => { const found = pending; pending = null; return found; });
  t.mock.method(User, 'find', () => chain([{ _id: 'admin1' }]));
  const created = t.mock.method(Notification, 'create', async () => {});
  assert.equal(await events.notifyEndedEvents(), 1);
  assert.equal(await events.notifyEndedEvents(), 0);
  assert.equal(created.mock.callCount(), 1);
  assert.equal(created.mock.calls[0].arguments[0].url, '/admin#events');
});

test('a mail server outage pauses the announcement without skipping members', async (t) => {
  const people = Array.from({ length: 8 }, (_, i) => ({ _id: `u${i}`, email: `u${i}@x.test` }));
  const updates = [];
  t.mock.method(Event, 'findOneAndUpdate', () => ({ lean: async () => ({ _id: 'e1', mail: { queuedAt: new Date(), day: '', daySent: 0 } }) }));
  t.mock.method(Event, 'exists', async () => true);
  t.mock.method(Event, 'updateOne', async (filter, update) => { updates.push(update); });
  t.mock.method(User, 'find', () => chain(people));
  assert.equal(await events.processEventMail(new Date(), async () => false), 0);
  assert.ok(updates.some((update) => update.$set['mail.status'] === 'paused'));
  assert.ok(updates.every((update) => !update.$set['mail.cursor']));
});

test('poll results show only after the viewer has voted', async () => {
  const post = { _id: 'p1', poll: { question: 'Q', options: [{ label: 'A', votes: ['me', 'x', 'y'] }, { label: 'B', votes: ['z'] }] } };
  const mine = await view('poll', { post, currentUser: { id: 'me' } });
  assert.match(mine, /post-poll is-voted/);
  assert.match(mine, /--share:75%/);
  assert.match(mine, /class="is-selected"/);
  const other = await view('poll', { post, currentUser: { id: 'new' } });
  assert.doesNotMatch(other, /is-voted|disabled/);
});
