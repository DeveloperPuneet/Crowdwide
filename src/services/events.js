'use strict';
// Site events run from the admin panel: what the public sees, the end-of-event notice to admins,
// the announcement email queue, and cleaning up an event's files.
const cron = require('node-cron');
const Event = require('../models/Event');
const User = require('../models/User');
const Notification = require('../models/Notification');
const { deleteFile } = require('./storageCluster');
const logger = require('./logger');

const DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_MS = 60 * 1000;
const EXTEND = { '1h': 60 * 60 * 1000, '1d': DAY_MS, '3d': 3 * DAY_MS, '1w': 7 * DAY_MS };
const BATCH = () => Math.max(1, Number(process.env.EVENT_MAIL_BATCH) || 25);
const DAILY_LIMIT = () => Math.max(1, Number(process.env.EVENT_MAIL_DAILY_LIMIT) || 400);
const IMAGE_SLOTS = ['wide', 'tablet', 'mobile', 'feed', 'mailTop', 'mailBottom'];

let cache = null;
const clearEventCache = () => { cache = null; };

function phaseOf(event, now = Date.now()) {
  if (new Date(event.endAt).getTime() <= now) return 'ended';
  if (!event.published) return 'draft';
  return new Date(event.startAt).getTime() > now ? 'upcoming' : 'live';
}

// The one event shown to visitors: a live one first, otherwise the next one coming.
async function getSpotlightEvent(now = Date.now()) {
  if (Event.db.readyState !== 1) return null;
  if (!cache || now - cache.at > CACHE_MS) {
    try {
      const events = await Event.find({ published: true, endAt: { $gt: new Date(now) } }).sort({ startAt: 1 }).limit(10).select('-mail').lean();
      cache = { at: now, events };
    } catch (error) {
      logger.warn('Could not load the current event', error);
      return null;
    }
  }
  const open = cache.events.filter((event) => new Date(event.endAt).getTime() > now);
  const event = open.find((item) => phaseOf(item, now) === 'live') || open[0];
  return event ? { ...event, phase: phaseOf(event, now) } : null;
}

async function notifyEndedEvents(now = new Date()) {
  let notified = 0;
  for (;;) {
    // Claimed atomically, so two server instances never notify twice.
    const event = await Event.findOneAndUpdate({ published: true, endAt: { $lte: now }, endNotifiedAt: null }, { $set: { endNotifiedAt: now } });
    if (!event) break;
    clearEventCache();
    const admins = await User.find({ role: 'admin' }).select('_id').lean();
    const message = `The event "${event.title}" has ended. Open Events to extend it or clear its banner, text, button and files.`;
    for (const admin of admins) {
      await Notification.create({ recipient: admin._id, type: 'event_ended', message, url: '/admin#events' });
      require('./push').sendPushToUser(admin._id, { title: 'Event ended', body: message, url: '/admin#events' }).catch(() => {});
    }
    notified += 1;
  }
  return notified;
}

const recipientFilter = (queuedAt) => ({
  isVerified: true,
  'notificationPreferences.emailEvents': { $ne: false },
  createdAt: { $lte: queuedAt }
});

async function queueEventMail(eventId, now = new Date()) {
  const total = await User.countDocuments(recipientFilter(now));
  const result = await Event.updateOne(
    { _id: eventId, 'mail.status': { $in: ['idle', 'sent'] } },
    { $set: { 'mail.status': 'sending', 'mail.queuedAt': now, 'mail.total': total, 'mail.sent': 0, 'mail.failed': 0 }, $unset: { 'mail.cursor': 1, 'mail.lockedUntil': 1 } }
  );
  return { queued: result.modifiedCount === 1, total };
}

// Sends one batch of the queued announcement. The position is saved after every person, so a
// restart carries on where it stopped, and repeated failures pause the queue instead of skipping people.
async function processEventMail(now = new Date(), send = require('./mailer').sendEventEmail) {
  const event = await Event.findOneAndUpdate(
    { 'mail.status': 'sending', $or: [{ 'mail.lockedUntil': null }, { 'mail.lockedUntil': { $lte: now } }] },
    { $set: { 'mail.lockedUntil': new Date(now.getTime() + 10 * 60 * 1000) } },
    { new: true }
  ).lean();
  if (!event) return 0;
  const today = now.toISOString().slice(0, 10);
  let daySent = event.mail.day === today ? event.mail.daySent : 0;
  const room = Math.min(BATCH(), DAILY_LIMIT() - daySent);
  const release = (extra = {}) => Event.updateOne({ _id: event._id }, { $set: { 'mail.lockedUntil': null, ...extra } });
  if (room <= 0) { await release(); return 0; }

  const filter = recipientFilter(event.mail.queuedAt);
  if (event.mail.cursor) filter._id = { $gt: event.mail.cursor };
  const people = await User.find(filter).sort({ _id: 1 }).limit(room).select('name email').lean();
  if (!people.length) { await release({ 'mail.status': 'sent' }); return 0; }

  let sent = 0;
  let failures = [];
  for (const person of people) {
    // Stop at once if the admin paused or cleared the event meanwhile.
    if (!(await Event.exists({ _id: event._id, 'mail.status': 'sending' }))) break;
    const ok = await send(person, event);
    if (ok) {
      sent += 1;
      daySent += 1;
      await Event.updateOne({ _id: event._id }, { $set: { 'mail.cursor': person._id, 'mail.day': today, 'mail.daySent': daySent }, $inc: { 'mail.sent': 1, 'mail.failed': failures.length } });
      failures = [];
    } else {
      failures.push(person);
      if (failures.length >= 5) { await release({ 'mail.status': 'paused' }); return sent; }
    }
  }
  if (failures.length) {
    await Event.updateOne({ _id: event._id }, { $set: { 'mail.cursor': failures[failures.length - 1]._id }, $inc: { 'mail.failed': failures.length } });
  }
  await release();
  return sent;
}

// Events set to announce themselves are queued when they start.
async function queueStartedEvents(now = new Date()) {
  const due = await Event.find({ published: true, 'mail.autoOnStart': true, 'mail.status': 'idle', startAt: { $lte: now }, endAt: { $gt: now } }).select('_id').lean();
  for (const event of due) await queueEventMail(event._id, now);
  return due.length;
}

async function deleteMedia(item) {
  if (item?.fileId) await deleteFile(item.cluster, item.fileId);
}

async function clearEvent(event) {
  await Event.deleteOne({ _id: event._id });
  const files = [...IMAGE_SLOTS.map((slot) => event.images?.[slot]), event.video];
  await Promise.all(files.map(deleteMedia));
  await Notification.deleteMany({ type: 'event_ended', url: '/admin#events', message: { $regex: `"${String(event.title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"` } }).catch(() => {});
  clearEventCache();
}

let task = null;
let running = false;
async function tick() {
  if (running || Event.db.readyState !== 1) return;
  running = true;
  try {
    await notifyEndedEvents();
    await queueStartedEvents();
    await processEventMail();
  } catch (error) {
    logger.error('Event worker failed', error);
  } finally {
    running = false;
  }
}

function startEventWorker() {
  if (!task) task = cron.schedule('* * * * *', tick);
  return task;
}

function stopEventWorker() {
  if (task) task.stop();
  task = null;
}

module.exports = { EXTEND, IMAGE_SLOTS, phaseOf, getSpotlightEvent, clearEventCache, notifyEndedEvents, queueEventMail, processEventMail, queueStartedEvents, deleteMedia, clearEvent, startEventWorker, stopEventWorker };
