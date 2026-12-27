// "Trending Discussions" on the dashboard: the most active conversations of the last 24 hours, topped up
// with the latest published posts so the panel is never empty while there is something to read.
const Post = require('../models/Post');
const Comment = require('../models/Comment');

const DAY_MS = 24 * 60 * 60 * 1000;
const FIELDS = { body: 1, poll: 1, commentsCount: 1, community: 1, author: 1, createdAt: 1 };

async function getTrendingDiscussions({ excludeCommunities = [], excludeAuthors = [], hiddenPosts = [], limit = 5, now = Date.now() } = {}) {
  const visible = (prefix = '') => ({
    [`${prefix}status`]: 'published',
    [`${prefix}moderationStatus`]: { $ne: 'reported' },
    [`${prefix}community`]: { $nin: excludeCommunities },
    [`${prefix}author`]: { $nin: excludeAuthors },
    [`${prefix}_id`]: { $nin: hiddenPosts }
  });
  const size = (path) => ({ $size: { $ifNull: [path, []] } });

  const trending = await Comment.aggregate([
    { $match: { createdAt: { $gte: new Date(now - DAY_MS) } } },
    { $group: { _id: '$post', recentCommentsCount: { $sum: 1 } } },
    { $lookup: { from: Post.collection.name, localField: '_id', foreignField: '_id', as: 'post' } },
    { $unwind: '$post' },
    { $match: { ...visible('post.'), 'post.commentsCount': { $gt: 0 } } },
    { $addFields: { engagementScore: { $add: [
      { $multiply: ['$recentCommentsCount', 4] },
      { $multiply: [{ $ifNull: ['$post.replyPostsCount', 0] }, 3] },
      { $multiply: [size('$post.likes'), 2] },
      size('$post.reactions.celebrate'), size('$post.reactions.insightful'), size('$post.reactions.support'), size('$post.reactions.funny'),
      { $multiply: [{ $ifNull: ['$post.sharesCount', 0] }, 3] },
      { $multiply: [{ $ifNull: ['$post.viewsCount', 0] }, 0.25] }
    ] } } },
    { $sort: { engagementScore: -1, recentCommentsCount: -1, 'post.createdAt': -1 } },
    { $limit: limit },
    { $replaceRoot: { newRoot: { $mergeObjects: ['$post', { recentCommentsCount: '$recentCommentsCount' }] } } },
    { $project: { ...FIELDS, recentCommentsCount: 1 } }
  ]);

  let latest = [];
  if (trending.length < limit) {
    const taken = [...hiddenPosts, ...trending.map((post) => post._id)];
    const rows = await Post.find({ ...visible(), _id: { $nin: taken } }).sort({ createdAt: -1 }).limit(limit - trending.length).select(FIELDS).lean();
    latest = rows.map((post) => ({ ...post, isLatest: true }));
  }
  const all = [...trending, ...latest];
  if (all.length) await Post.populate(all, [
    { path: 'author', select: 'name profilePicture' },
    { path: 'community', select: 'name slug' }
  ]);
  return all;
}

module.exports = { getTrendingDiscussions };
