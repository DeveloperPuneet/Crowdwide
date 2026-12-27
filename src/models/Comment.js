const mongoose = require('mongoose');

const commentSchema = new mongoose.Schema({
  post: { type: mongoose.Schema.Types.ObjectId, ref: 'Post', required: true, index: true },
  author: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  body: { type: String, trim: true, maxlength: 2000, default: '' },
  gif: { url: String, preview: String, title: String, width: Number, height: Number },
  parent: { type: mongoose.Schema.Types.ObjectId, ref: 'Comment', default: null },
  quotedComment: { type: mongoose.Schema.Types.ObjectId, ref: 'Comment', default: null },
  answeredByHost: { type: Boolean, default: false },
  hostAnswer: { type: String, trim: true, maxlength: 4000, default: '' },
  likes: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  // The post author's own "special like" on a comment (like a creator heart on
  // YouTube) - distinct from ordinary likes, settable only by the post's author.
  heartedByAuthor: { type: Boolean, default: false },
  reactions: [{ emoji: { type: String, required: true }, users: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }] }]
}, { timestamps: true });

commentSchema.pre('validate', function requireContent(next) {
  if (!this.body && !this.gif?.url) this.invalidate('body', 'A comment needs text or a GIF.');
  next();
});

commentSchema.index({ post: 1, parent: 1, createdAt: -1, _id: -1 }); // bounded root/reply pagination
commentSchema.index({ author: 1, createdAt: -1 });
commentSchema.index({ createdAt: -1 }); // "last 24 hours" activity (trending)

module.exports = mongoose.model('Comment', commentSchema);
