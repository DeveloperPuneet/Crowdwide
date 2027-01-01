const mongoose = require('mongoose');

const externalFeedItemSchema = new mongoose.Schema({
  sourceKey: { type: String, required: true, trim: true, maxlength: 120, index: true },
  sourceName: { type: String, required: true, trim: true, maxlength: 120 },
  sourceUrl: { type: String, required: true, trim: true, maxlength: 1000 },
  canonicalUrl: { type: String, required: true, trim: true, maxlength: 2000 },
  guid: { type: String, trim: true, maxlength: 1000 },
  title: { type: String, required: true, trim: true, maxlength: 300 },
  excerpt: { type: String, trim: true, maxlength: 1200, default: '' },
  authorName: { type: String, trim: true, maxlength: 160, default: '' },
  imageUrl: { type: String, trim: true, maxlength: 2000, default: '' },
  publishedAt: { type: Date, default: Date.now, index: true },
  discoveredAt: { type: Date, default: Date.now },
  active: { type: Boolean, default: true, index: true }
}, { timestamps: true });

externalFeedItemSchema.index({ sourceKey: 1, canonicalUrl: 1 }, { unique: true });
externalFeedItemSchema.index({ active: 1, publishedAt: -1 });

module.exports = mongoose.model('ExternalFeedItem', externalFeedItemSchema);
