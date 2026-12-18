const mongoose = require('mongoose');

// A request waiting for Cro AI: someone pinged @cro ("mention") or asked for a draft on the /cro page ("draft").
// The Python service claims jobs from this collection (cro-ai/cro_ai/store.py).
const croJobSchema = new mongoose.Schema({
  type: { type: String, enum: ['mention', 'draft', 'chat'], required: true },
  // One job per post/comment that pinged Cro, so an edit or a retry can never answer twice.
  sourceKey: { type: String, maxlength: 60 },
  requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  post: { type: mongoose.Schema.Types.ObjectId, ref: 'Post' },
  comment: { type: mongoose.Schema.Types.ObjectId, ref: 'Comment' },
  conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'CroConversation' },
  text: { type: String, maxlength: 4000, default: '' },
  request: {
    kind: { type: String, enum: ['post', 'article', 'poll'] },
    topic: { type: String, trim: true, maxlength: 200 },
    community: { type: mongoose.Schema.Types.ObjectId, ref: 'Community' }
  },
  status: { type: String, enum: ['pending', 'processing', 'done', 'skipped', 'failed'], default: 'pending', index: true },
  attempts: { type: Number, default: 0 },
  lockedUntil: Date,
  action: { type: mongoose.Schema.Types.ObjectId, ref: 'CroAction' },
  error: { type: String, maxlength: 500, default: '' },
  notifiedAt: Date
}, { timestamps: true, collection: 'crojobs' });

croJobSchema.index({ sourceKey: 1 }, { unique: true, partialFilterExpression: { sourceKey: { $type: 'string' } } });
croJobSchema.index({ requestedBy: 1, createdAt: -1 });
croJobSchema.index({ status: 1, createdAt: 1 });
croJobSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });

module.exports = mongoose.model('CroJob', croJobSchema);
