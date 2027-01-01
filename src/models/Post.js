const mongoose = require('mongoose');
const logger = require('../services/logger');
const { queuePostIndex, queuePostRemoval } = require('../services/postSearch');

const SEARCH_SYNC_FIELDS = new Set(['body', 'hashtags', 'author', 'community', 'type', 'status', 'createdAt', 'commentsCount', 'likes', 'media']);
function affectsSearchIndex(update) {
  return Object.entries(update || {}).some(([operator, changes]) => {
    const fields = changes && typeof changes === 'object' ? Object.keys(changes) : [operator];
    return fields.some((field) => SEARCH_SYNC_FIELDS.has(field));
  });
}

const postSchema = new mongoose.Schema({
  author: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  coAuthors: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  community: { type: mongoose.Schema.Types.ObjectId, ref: 'Community' },
  quest: { type: mongoose.Schema.Types.ObjectId, ref: 'Quest' },
  questTitle: { type: String, trim: true, maxlength: 80, default: '' },
  // Set only when a member publishes from a live Crowdwide event composer.
  event: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', index: true },
  body: {
    type: String,
    trim: true,
    validate: {
      validator(value) { return Boolean(this.replyTo) || !value || value.length <= 4000; },
      message: 'Post body cannot exceed 4000 characters.'
    }
  },
  contentWarning: { type: String, trim: true, maxlength: 120, default: '' },
  hashtags: [{ type: String, trim: true, lowercase: true }],
  type: { type: String, enum: ['post', 'article', 'poll'], default: 'post' },
  status: { type: String, enum: ['draft', 'scheduled', 'published', 'pending', 'rejected'], default: 'published' },
  ama: {
    enabled: { type: Boolean, default: false },
    startedAt: Date,
    endedAt: Date
  },
  scheduledAt: Date,
  media: [{
    url: { type: String, required: true },
    kind: { type: String, enum: ['image', 'video', 'audio'], default: 'image' },
    alt: String,
    caption: String,
    transcript: String,
    storageKey: String,
    thumbnailUrl: String,
    // Pixel size, stored for images so the feed can reserve the correct
    // aspect ratio. Videos report theirs from the browser once loaded.
    width: Number,
    height: Number
  }],
  poll: {
    question: { type: String, trim: true, maxlength: 200 },
    // Optional deadline. Voting is enforced against this timestamp on the server.
    endsAt: { type: Date, default: null },
    closedAt: { type: Date, default: null },
    options: [{
      label: { type: String, trim: true, maxlength: 80 },
      votes: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }]
    }]
  },
  pinnedComment: { type: mongoose.Schema.Types.ObjectId, ref: 'Comment', default: null },
  quotedPost: { type: mongoose.Schema.Types.ObjectId, ref: 'Post' },
  replyTo: { type: mongoose.Schema.Types.ObjectId, ref: 'Post' },
  linkPreview: {
    url: String,
    title: String,
    description: String,
    image: String,
    siteName: String
  },
  reactions: {
    celebrate: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    insightful: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    support: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    funny: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }]
  },
  likes: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  commentsCount: { type: Number, default: 0 },
  replyPostsCount: { type: Number, default: 0 },
  viewsCount: { type: Number, default: 0 },
  sharesCount: { type: Number, default: 0 },
  moderationScore: { type: Number, default: 0, index: true },
  moderationStatus: { type: String, enum: ['unreviewed', 'good', 'needs-review', 'reported'], default: 'unreviewed', index: true },
  // Which moderators have already looked at this post in the moderation
  // feed - lets a moderator's queue skip what they've personally already
  // reviewed, and lets everyone's queue skip a post once enough distinct
  // moderators have weighed in (see SiteSetting.postReviewThreshold).
  moderatorReviews: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  // Bumped by every successful edit. An edit that was written against an older revision is refused instead
  // of overwriting newer text, so a slow request that arrives last can never undo a newer save.
  revision: { type: Number, default: 0, min: 0 },
  // Sent by the composer so a retry (after a timeout, a double tap, a flaky connection) returns the post
  // that was already created instead of creating a second one.
  clientRequestId: { type: String, trim: true, maxlength: 64 }
}, { timestamps: true });

postSchema.index({ status: 1, createdAt: -1 });
postSchema.index({ status: 1, community: 1, createdAt: -1 });
postSchema.index({ status: 1, type: 1, createdAt: -1 });
postSchema.index({ author: 1, status: 1, createdAt: -1 });
// Feed ranking: interest lookups by hashtag and "posts this person liked".
postSchema.index({ hashtags: 1, status: 1, createdAt: -1 });
postSchema.index({ likes: 1, createdAt: -1 });
// Interest profile: "posts this person reacted to" (every branch of the $or needs its own index).
['celebrate', 'insightful', 'support', 'funny'].forEach((kind) => postSchema.index({ [`reactions.${kind}`]: 1, createdAt: -1 }));
// One post per (author, composer attempt). Posts without a request id are not part of the index.
postSchema.index({ author: 1, clientRequestId: 1 }, { unique: true, partialFilterExpression: { clientRequestId: { $type: 'string' } } });

postSchema.post('save', (post) => queuePostIndex(post));
postSchema.post('findOneAndDelete', (post) => {
  if (post) queuePostRemoval(post._id);
});

postSchema.pre(['deleteOne', 'deleteMany'], async function captureDeletedPostIds() {
  try {
    this._searchPostIds = await this.model.distinct('_id', this.getFilter());
  } catch (error) {
    logger.warn('Could not prepare deleted posts for search-index cleanup', error);
  }
});
postSchema.post('deleteMany', function removeDeletedPostsFromSearch() {
  if (this._searchPostIds?.length) queuePostRemoval(this._searchPostIds);
});

postSchema.pre(['updateOne', 'updateMany', 'findOneAndUpdate'], async function captureUpdatedPostIds() {
  if (!affectsSearchIndex(this.getUpdate())) return;
  try {
    this._searchPostIds = await this.model.distinct('_id', this.getFilter());
  } catch (error) {
    logger.warn('Could not prepare updated posts for search-index refresh', error);
  }
});
postSchema.post(['updateOne', 'updateMany', 'findOneAndUpdate'], async function refreshUpdatedPostsInSearch() {
  if (!this._searchPostIds?.length) return;
  try {
    const posts = await this.model.find({ _id: { $in: this._searchPostIds } }).lean();
    posts.forEach(queuePostIndex);
  } catch (error) {
    logger.warn('Could not refresh updated posts in search index', error);
  }
});

module.exports = mongoose.model('Post', postSchema);
