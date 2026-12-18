const mongoose = require('mongoose');

// One thing Cro AI wants to publish. The Python service (cro-ai/) writes these as "proposed"; the website decides
// whether a person has to approve first (see src/services/croAi.js) and does the actual publishing.
// Keep the field names in step with cro-ai/cro_ai/service.py and test/fixtures/cro-action-samples.json.
const KINDS = ['comment', 'post', 'article', 'poll', 'quote_post', 'reply_post', 'like'];
const STATUSES = ['proposed', 'approved', 'publishing', 'published', 'rejected', 'failed', 'expired'];

const croActionSchema = new mongoose.Schema({
  kind: { type: String, enum: KINDS, required: true },
  // self: Cro AI's own account publishes it. for_user: it goes out under the member's name, only after they approve.
  mode: { type: String, enum: ['self', 'for_user'], required: true },
  // ping: an answer to someone who pinged @cro. draft_request: written for a member who asked. autonomous: Cro's own idea.
  origin: { type: String, enum: ['ping', 'draft_request', 'autonomous'], required: true },
  actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  approver: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  status: { type: String, enum: STATUSES, default: 'proposed', index: true },
  job: { type: mongoose.Schema.Types.ObjectId, ref: 'CroJob', default: null },
  target: {
    post: { type: mongoose.Schema.Types.ObjectId, ref: 'Post' },
    comment: { type: mongoose.Schema.Types.ObjectId, ref: 'Comment' }
  },
  payload: {
    body: { type: String, trim: true, maxlength: 4000, default: '' },
    pollQuestion: { type: String, trim: true, maxlength: 200 },
    pollOptions: [{ type: String, trim: true, maxlength: 80 }],
    community: { type: mongoose.Schema.Types.ObjectId, ref: 'Community' }
  },
  note: { type: String, trim: true, maxlength: 400, default: '' },
  confidence: { type: String, trim: true, maxlength: 60, default: '' },
  notifiedAt: Date,
  decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  decidedAt: Date,
  publishedAt: Date,
  expiresAt: Date,
  result: {
    post: { type: mongoose.Schema.Types.ObjectId, ref: 'Post' },
    comment: { type: mongoose.Schema.Types.ObjectId, ref: 'Comment' }
  },
  error: { type: String, trim: true, maxlength: 300, default: '' }
}, { timestamps: true, collection: 'croactions' });

croActionSchema.index({ approver: 1, status: 1, createdAt: -1 });
croActionSchema.index({ requestedBy: 1, createdAt: -1 });
croActionSchema.index({ status: 1, mode: 1, origin: 1 });
// Retain older action records as a safety net; terminal activity expires sooner via expiresAt.
croActionSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });
croActionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('CroAction', croActionSchema);
module.exports.KINDS = KINDS;
module.exports.STATUSES = STATUSES;
