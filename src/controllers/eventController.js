const mongoose = require('mongoose');
const Event = require('../models/Event');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { uploadBuffer, mediaUrl } = require('../services/storageCluster');
const { safeUrl } = require('../utils/eventMarkup');
const logger = require('../services/logger');
const events = require('../services/events');

const BACK = '/admin#events';
const done = (req, res, message, type = 'success') => {
  req.session.flash = { type, message };
  res.redirect(BACK);
};
const audit = (req, action, event) => AuditLog.create({ actor: req.roleUser._id, action, targetType: 'Event', target: event._id, details: { title: event.title }, ipAddress: req.ip, userAgent: req.get('user-agent') }).catch((error) => logger.warn('Audit entry failed', error));
const text = (value, max) => String(value || '').replace(/\r\n?/g, '\n').trim().slice(0, max);

// The browser sends an exact ISO time next to each date box; without JavaScript the box is read as UTC.
function dateFrom(iso, local) {
  const value = iso || (local ? `${local}Z` : '');
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

const asList = (value) => (Array.isArray(value) ? value : value === undefined ? [] : [value]);

function readForm(body) {
  const title = text(body.title, 120);
  const startAt = dateFrom(body.startAtIso, body.startAt) || new Date();
  const endAt = dateFrom(body.endAtIso, body.endAt);
  if (!title) return { error: 'Give the event a title.' };
  if (!endAt || endAt <= startAt) return { error: 'The end time must be after the start time.' };
  const rawLink = text(body.linkUrl, 500);
  // "example.com/page" is accepted and treated as https.
  const linkUrl = rawLink ? safeUrl(/^[a-z][a-z0-9+.-]*:/i.test(rawLink) ? rawLink : `https://${rawLink}`) : '';
  if (rawLink && !linkUrl) return { error: 'The event link must be a normal web address (http or https).' };
  // Trailing space matters here: "gaming context: " leaves the cursor ready to type.
  let prefill = String(body.prefill || '').replace(/\r\n?/g, '\n').replace(/^\s+/, '').slice(0, 499);
  if (/:$/.test(prefill)) prefill += ' ';
  const labels = asList(body.milestoneLabel);
  const milestones = labels.map((label, index) => ({ label: text(label, 80), at: dateFrom(asList(body.milestoneAtIso)[index], asList(body.milestoneAt)[index]) }))
    .filter((item) => item.label && item.at).sort((a, b) => a.at - b.at).slice(0, 6);
  return {
    data: {
      title, startAt, endAt, milestones, prefill, linkUrl,
      linkText: text(body.linkText, 40),
      buttonText: text(body.buttonText, 40) || 'Join the event',
      description: text(body.description, 800),
      published: body.published === 'on'
    },
    mail: {
      subject: text(body.mailSubject, 150),
      body: text(body.mailBody, 8000),
      autoOnStart: body.autoOnStart === 'on'
    }
  };
}

async function storeFile(req, file, slot) {
  const stored = await uploadBuffer(file.buffer, file.originalname, file.safeContentType, { kind: `event-${slot}`, owner: req.session.user.id });
  return { url: mediaUrl(stored), cluster: stored.cluster, fileId: stored.id, contentType: file.safeContentType };
}

exports.save = async (req, res) => {
  try {
    const existing = req.params.id ? await findEvent(req.params.id) : null;
    if (req.params.id && !existing) return done(req, res, 'That event no longer exists.', 'error');
    const { error, data, mail } = readForm(req.body);
    if (error) return done(req, res, error, 'error');
    const event = existing || new Event();
    const previousEnd = event.endAt?.getTime();
    event.set(data);
    event.mail.subject = mail.subject;
    event.mail.body = mail.body;
    event.mail.autoOnStart = mail.autoOnStart;
    // A new end time in the future means the admins should be told again when it passes.
    if (previousEnd !== data.endAt.getTime() && data.endAt > new Date()) event.endNotifiedAt = null;

    const replaced = [];
    for (const slot of [...events.IMAGE_SLOTS, 'video']) {
      const path = slot === 'video' ? 'video' : `images.${slot}`;
      const file = req.files?.[slot]?.[0];
      const old = event.get(path);
      const remove = req.body[`remove_${slot}`] === 'on';
      if (!file && !remove) continue;
      if (old?.fileId) replaced.push({ cluster: old.cluster, fileId: old.fileId });
      event.set(path, file ? await storeFile(req, file, slot) : undefined);
    }
    await event.save();
    await Promise.all(replaced.map(events.deleteMedia));
    events.clearEventCache();
    await audit(req, existing ? 'event.update' : 'event.create', event);
    return done(req, res, data.published ? 'Event saved and visible on the site.' : 'Event saved as a draft. Tick "Show on the site" to publish it.');
  } catch (error) {
    logger.error('Could not save the event', error);
    return done(req, res, 'Could not save the event. Please try again.', 'error');
  }
};

const findEvent = (id) => (mongoose.isValidObjectId(id) ? Event.findById(id) : null);

// Loads the event for the small one-button actions.
const withEvent = (handler) => async (req, res) => {
  try {
    const event = await findEvent(req.params.id);
    if (!event) return done(req, res, 'That event no longer exists.', 'error');
    return await handler(req, res, event);
  } catch (error) {
    logger.error('Event action failed', error);
    return done(req, res, 'That did not work. Please try again.', 'error');
  }
};

exports.extend = withEvent(async (req, res, event) => {
  const amount = events.EXTEND[req.body.amount];
  if (!amount) return done(req, res, 'Choose how long to extend by.', 'error');
  event.endAt = new Date(Math.max(event.endAt.getTime(), Date.now()) + amount);
  event.endNotifiedAt = null;
  await event.save();
  events.clearEventCache();
  await audit(req, 'event.extend', event);
  return done(req, res, `"${event.title}" extended.`);
});

exports.endNow = withEvent(async (req, res, event) => {
  event.endAt = new Date();
  if (event.startAt > event.endAt) event.startAt = event.endAt;
  await event.save();
  events.clearEventCache();
  await events.notifyEndedEvents();
  await audit(req, 'event.end', event);
  return done(req, res, `"${event.title}" has ended and is no longer shown.`);
});

exports.clear = withEvent(async (req, res, event) => {
  await events.clearEvent(event);
  await audit(req, 'event.clear', event);
  return done(req, res, 'Event cleared: banner, text, buttons, video and images were deleted.');
});

exports.mail = withEvent(async (req, res, event) => {
  const action = req.body.action;
  if (action === 'pause') {
    await Event.updateOne({ _id: event._id, 'mail.status': 'sending' }, { $set: { 'mail.status': 'paused' } });
    return done(req, res, 'Sending paused.');
  }
  if (!event.mail.subject || !event.mail.body) return done(req, res, 'Write the email subject and message first, then save.', 'error');
  const mailer = require('../services/mailer');
  if (!mailer.mailConfigured()) return done(req, res, 'Email is not set up on this server (see MAIL_ settings in .env).', 'error');
  if (action === 'test') {
    const admin = await User.findById(req.session.user.id).select('name email').lean();
    const ok = await mailer.sendEventEmail(admin, event.toObject());
    return done(req, res, ok ? `Test email sent to ${admin.email}.` : 'The test email could not be sent. Check the server log.', ok ? 'success' : 'error');
  }
  if (phaseOf(event) === 'ended') return done(req, res, 'This event has ended.', 'error');
  if (!event.published) return done(req, res, 'Publish the event before emailing members.', 'error');
  if (action === 'resume') {
    await Event.updateOne({ _id: event._id, 'mail.status': 'paused' }, { $set: { 'mail.status': 'sending' } });
    return done(req, res, 'Sending resumed.');
  }
  const { queued, total } = await events.queueEventMail(event._id);
  if (queued) await audit(req, 'event.mail', event);
  return done(req, res, queued ? `Email queued for ${total} members. It goes out in small batches.` : 'This email is already being sent.', queued ? 'success' : 'error');
});

const phaseOf = (event) => events.phaseOf(event);

// Shows the saved email exactly as members get it.
exports.mailPreview = withEvent(async (req, res, event) => {
  const { buildEventEmail } = require('../services/mailer');
  res.set('Cache-Control', 'no-store');
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https: data:; frame-ancestors 'self'");
  res.type('html').send(buildEventEmail({ name: 'Member' }, event.toObject(), { previewRelative: true }).html);
});

exports.adminList = async () => {
  const list = await Event.find().sort({ createdAt: -1 }).limit(20).lean();
  return list.map((event) => ({ ...event, phase: events.phaseOf(event) }));
};
