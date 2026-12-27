const Post = require('../models/Post');
const mongoose = require('mongoose');
const User = require('../models/User');
const { getHiddenAuthorIds } = require('../utils/profilePrivacy');
const { getRestrictedCommunityIds } = require('../utils/communityPrivacy');

// Aggregation pipelines do not cast ids the way find() does: a string id never
// equals an ObjectId, so exclusions built from session ids silently matched nothing.
function toObjectIds(ids = []) {
  return ids.filter((id) => mongoose.isValidObjectId(id)).map((id) => new mongoose.Types.ObjectId(String(id)));
}

async function getViralPosts(limit = 4, options = {}) {
  const [excludeCommunities, excludeAuthors] = await Promise.all([
    options.excludeCommunities || getRestrictedCommunityIds(null),
    options.excludeAuthors || getHiddenAuthorIds(null)
  ]);
  const now = new Date();
  return Post.aggregate([
    { $match: {
      status: 'published',
      moderationStatus: { $ne: 'reported' },
      community: { $nin: excludeCommunities },
      author: { $nin: excludeAuthors },
      $or: [
        { body: { $nin: [null, ''] } },
        { 'poll.question': { $nin: [null, ''] } },
        { 'media.0': { $exists: true } }
      ]
    } },
    { $addFields: { likesTotal: { $size: { $ifNull: ['$likes', []] } } } },
    { $lookup: { from: 'communities', localField: 'community', foreignField: '_id', as: 'communityDoc' } },
    { $match: { $or: [{ community: null }, { 'communityDoc.isPrivate': false }] } },
    { $lookup: { from: 'users', localField: 'author', foreignField: '_id', as: 'authorDoc' } },
    { $unwind: '$authorDoc' },
    { $match: { 'authorDoc.isVerified': true, $or: [
      { 'authorDoc.suspendedUntil': { $exists: false } },
      { 'authorDoc.suspendedUntil': null },
      { 'authorDoc.suspendedUntil': { $lte: now } }
    ] } },
    { $sort: { likesTotal: -1, createdAt: -1 } },
    { $limit: limit },
    { $project: { body: 1, poll: 1, media: 1, type: 1, likesTotal: 1, createdAt: 1, hashtags: 1, author: { _id: '$authorDoc._id', name: '$authorDoc.name', profilePicture: '$authorDoc.profilePicture', equippedAvatarCosmetic: '$authorDoc.equippedAvatarCosmetic', equippedAvatarCosmeticExpiresAt: '$authorDoc.equippedAvatarCosmeticExpiresAt' } } }
  ]);
}

async function getPopularPeople(limit = 5, excludeIds = []) {
  excludeIds = toObjectIds(excludeIds);
  return User.aggregate([
    { $match: { following: { $exists: true, $ne: [] } } },
    { $unwind: '$following' },
    { $match: excludeIds.length ? { following: { $nin: excludeIds } } : {} },
    { $group: { _id: '$following', followers: { $sum: 1 } } },
    { $sort: { followers: -1 } },
    { $limit: limit },
    { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
    { $unwind: '$user' },
    { $project: { _id: '$user._id', name: '$user.name', profilePicture: '$user.profilePicture', equippedAvatarCosmetic: '$user.equippedAvatarCosmetic', equippedAvatarCosmeticExpiresAt: '$user.equippedAvatarCosmeticExpiresAt', bio: '$user.bio', followers: 1 } }
  ]);
}

// "Common interests": people whose own profile hashtags overlap with the
// tags this person cares about (their stated interests plus - upstream -
// their learned feed interests), ranked by how much overlap there is.
async function getCommonInterestPeople(tags, excludeIds = [], limit = 6) {
  if (!tags.length) return [];
  excludeIds = toObjectIds(excludeIds);
  const rows = await User.aggregate([
    { $match: { _id: { $nin: excludeIds }, isVerified: true, hashtags: { $in: tags } } },
    { $project: { name: 1, bio: 1, profilePicture: 1, equippedAvatarCosmetic: 1, equippedAvatarCosmeticExpiresAt: 1, hashtags: 1, followersCount: { $size: { $ifNull: ['$following', []] } } } },
    { $addFields: { sharedTags: { $setIntersection: ['$hashtags', tags] } } },
    { $addFields: { sharedCount: { $size: '$sharedTags' } } },
    { $sort: { sharedCount: -1, followersCount: -1 } },
    { $limit: limit },
    { $project: { name: 1, bio: 1, profilePicture: 1, equippedAvatarCosmetic: 1, equippedAvatarCosmeticExpiresAt: 1, sharedTags: { $slice: ['$sharedTags', 3] } } }
  ]);
  return rows;
}

// "Common creators": people followed by the accounts this person already
// follows, but that they don't follow yet - the classic "people you may
// know" via a shared network, ranked by how many of the accounts they
// follow also follow this person.
async function getMutualNetworkPeople(followingIds, excludeIds = [], limit = 6) {
  if (!followingIds.length) return [];
  excludeIds = toObjectIds(excludeIds);
  followingIds = toObjectIds(followingIds);
  return User.aggregate([
    { $match: { _id: { $in: followingIds }, following: { $exists: true, $ne: [] } } },
    { $unwind: '$following' },
    { $match: { following: { $nin: excludeIds } } },
    { $group: { _id: '$following', mutualCount: { $sum: 1 } } },
    { $sort: { mutualCount: -1 } },
    { $limit: limit },
    { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
    { $unwind: '$user' },
    { $match: { 'user.isVerified': true } },
    { $project: { _id: '$user._id', name: '$user.name', profilePicture: '$user.profilePicture', equippedAvatarCosmetic: '$user.equippedAvatarCosmetic', equippedAvatarCosmeticExpiresAt: '$user.equippedAvatarCosmeticExpiresAt', bio: '$user.bio', mutualCount: 1 } }
  ]);
}

// "Trending creators": whose recent posts (last 7 days) are pulling real
// engagement right now - a much better "trending" signal than lifetime
// follower count, which just re-surfaces the same big accounts forever.
async function getTrendingCreators(excludeIds = [], limit = 6) {
  excludeIds = toObjectIds(excludeIds);
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  return Post.aggregate([
    { $match: { status: 'published', createdAt: { $gte: since }, author: { $nin: excludeIds } } },
    { $addFields: { engagement: { $add: [{ $size: { $ifNull: ['$likes', []] } }, { $ifNull: ['$commentsCount', 0] }, { $ifNull: ['$sharesCount', 0] }] } } },
    { $group: { _id: '$author', engagement: { $sum: '$engagement' }, posts: { $sum: 1 } } },
    { $match: { engagement: { $gt: 0 } } },
    { $sort: { engagement: -1 } },
    { $limit: limit },
    { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
    { $unwind: '$user' },
    { $match: { 'user.isVerified': true } },
    { $project: { _id: '$user._id', name: '$user.name', profilePicture: '$user.profilePicture', equippedAvatarCosmetic: '$user.equippedAvatarCosmetic', equippedAvatarCosmeticExpiresAt: '$user.equippedAvatarCosmeticExpiresAt', bio: '$user.bio', engagement: 1 } }
  ]);
}

async function getNewJoiners(excludeIds = [], limit = 6) {
  return User.find({ _id: { $nin: excludeIds }, isVerified: true }).sort({ createdAt: -1 }).limit(limit).select('name bio profilePicture equippedAvatarCosmetic createdAt equippedAvatarCosmeticExpiresAt').lean();
}

async function getTrendingHashtags(limit = 10) {
  return Post.aggregate([
    { $match: { status: 'published', hashtags: { $exists: true, $ne: [] } } },
    { $unwind: '$hashtags' },
    { $group: { _id: '$hashtags', posts: { $sum: 1 }, latest: { $max: '$createdAt' } } },
    { $sort: { posts: -1, latest: -1 } },
    { $limit: limit },
    { $project: { _id: 0, tag: '$_id', posts: 1 } }
  ]);
}

async function getHashtagSuggestions(prefix) {
  const normalized = String(prefix || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 30);
  if (normalized.length < 2) return [];

  const startsWithPrefix = new RegExp(`^${normalized}`);
  return Post.aggregate([
    // Match the indexed hashtag array before unwind so prefix lookups use its multikey index.
    { $match: { status: 'published', hashtags: { $regex: startsWithPrefix } } },
    { $unwind: '$hashtags' },
    { $match: { hashtags: { $regex: startsWithPrefix } } },
    { $group: { _id: '$hashtags', posts: { $sum: 1 }, latest: { $max: '$createdAt' } } },
    { $sort: { posts: -1, latest: -1, _id: 1 } },
    { $limit: 8 },
    { $project: { _id: 0, tag: '$_id', posts: 1 } }
  ]);
}

module.exports = { getViralPosts, getPopularPeople, getTrendingHashtags, getHashtagSuggestions, getCommonInterestPeople, getMutualNetworkPeople, getTrendingCreators, getNewJoiners };
