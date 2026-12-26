const mongoose = require('mongoose');

// One uploaded file in GridFS. Kept with its cluster and id so "Clear" can really delete it.
const media = new mongoose.Schema({ url: String, cluster: Number, fileId: String, contentType: String }, { _id: false });

const eventSchema = new mongoose.Schema({
  title: { type: String, required: true, maxlength: 120 },
  description: { type: String, default: '', maxlength: 800 },
  // Main button: opens the post composer with `prefill` already written.
  buttonText: { type: String, default: 'Join the event', maxlength: 40 },
  prefill: { type: String, default: '', maxlength: 500 },
  // Optional second button to any website or page.
  linkUrl: { type: String, default: '', maxlength: 500 },
  linkText: { type: String, default: '', maxlength: 40 },
  published: { type: Boolean, default: false },
  startAt: { type: Date, required: true },
  endAt: { type: Date, required: true },
  milestones: [{ _id: false, at: Date, label: { type: String, maxlength: 80 } }],
  images: { wide: media, tablet: media, mobile: media, feed: media, mailTop: media, mailBottom: media },
  video: media,
  mail: {
    subject: { type: String, default: '', maxlength: 150 },
    body: { type: String, default: '', maxlength: 8000 },
    autoOnStart: { type: Boolean, default: false },
    status: { type: String, enum: ['idle', 'sending', 'paused', 'sent'], default: 'idle' },
    queuedAt: Date,
    cursor: { type: mongoose.Schema.Types.ObjectId },
    lockedUntil: Date,
    sent: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
    day: { type: String, default: '' },
    daySent: { type: Number, default: 0 }
  },
  // Daily community highlights: one digest per completed 24-hour event day.
  digest: {
    lastDay: { type: Number, default: 0 },
    activeDay: { type: Number, default: 0 },
    status: { type: String, enum: ['idle', 'sending'], default: 'idle' },
    queuedAt: Date,
    cursor: { type: mongoose.Schema.Types.ObjectId },
    lockedUntil: Date,
    sent: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    consecutiveFailures: { type: Number, default: 0 }
  },
  // Set once, when the admins have been told the event is over.
  endNotifiedAt: { type: Date, default: null }
}, { timestamps: true });

eventSchema.index({ published: 1, endAt: 1 });

module.exports = mongoose.model('Event', eventSchema);
