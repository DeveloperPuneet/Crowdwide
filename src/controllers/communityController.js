const Community = require('../models/Community');
const User = require('../models/User');
const Post = require('../models/Post');
const Comment = require('../models/Comment');
const Quest = require('../models/Quest');
const crypto = require('node:crypto');
const { uploadBuffer, mediaUrl } = require('../services/storageCluster');
const { parseHashtagList } = require('../utils/hashtags');
const { getViralPosts, getLatestPosts, getTrendingPosts, getPopularPeople, getCommonInterestPeople, getMutualNetworkPeople, getTrendingCreators, getNewJoiners } = require('../services/discovery');
const { getInterestProfile, topInterestTags, refreshPersonalization } = require('../services/feedService');
const { COMMUNITY_CATEGORIES, normalizeCommunityCategory } = require('../utils/communityCategories');
const { rewardWavesForAction } = require('../services/waves');
const { attachReplyPostCounts } = require('../services/replyPostCounts');
const { attachPollVoters } = require('../services/pollVoters');
const { reconcileCommunityMembers } = require('../services/communityMembership');
const { getCommunityPromotionOffer, getActiveCommunityPromotions, promoteCommunity } = require('../services/communityPromotion');
const { isAdFree } = require('../services/adFree');
const logger = require('../services/logger');

const COMMUNITY_POSTS_PER_PAGE = 30;

const loadCommunity = async (req, res, next) => {
  const community = await Community.findById(req.params.id);
  if (!community) {
    req.session.flash = { type: 'error', message: 'That community could not be found.' };
    return res.redirect('/communities');
  }
  req.community = community;
  next();
};

const moderationOnly = async (req, res, next) => {
  const community = req.community || await Community.findById(req.params.id);
  const isOwner = community && String(community.owner) === String(req.session.user.id);
  const isModerator = community?.moderators?.some((id) => String(id) === String(req.session.user.id));
  if (!community || (!isOwner && !isModerator)) {
    req.session.flash = { type: 'error', message: 'You do not have moderation access to this community.' };
    return res.redirect('/dashboard');
  }
  req.community = community;
  req.isOwner = isOwner;
  next();
};

const ownerOnly = async (req, res, next) => {
  const community = await Community.findOne({ _id: req.params.id, owner: req.session.user.id }).select('+inviteCode');
  if (!community) {
    req.session.flash = { type: 'error', message: 'Only the community owner can manage this community.' };
    return res.redirect('/dashboard');
  }
  req.community = community;
  req.isOwner = true;
  next();
};

exports.ownerOnly = ownerOnly;
exports.moderationOnly = moderationOnly;
exports.loadCommunity = loadCommunity;

const getRisingCommunities = async (limit = 12) => {
  const now = new Date();
  const lastWeek = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const communities = await Community.find({ isPrivate: false, membersCount: { $gte: 1 } })
    .select('name slug description category hashtags membersCount avatarImage createdAt')
    .sort({ membersCount: -1, createdAt: -1 })
    .lean();

  if (!communities.length) return [];

  const communityIds = communities.map((community) => community._id);
  const recentActivity = await Post.aggregate([
    { $match: { status: 'published', community: { $in: communityIds }, createdAt: { $gte: lastWeek } } },
    { $group: {
        _id: '$community',
        count: { $sum: 1 },
        likes: { $sum: { $size: '$likes' } },
        commentSignals: { $sum: '$commentsCount' },
        shares: { $sum: '$sharesCount' },
        views: { $sum: '$viewsCount' }
      }
    }
  ]);

  const activityByCommunity = new Map(recentActivity.map((entry) => [String(entry._id), entry]));

  return communities
    .map((community) => {
      const stats = activityByCommunity.get(String(community._id)) || { count: 0, likes: 0, commentSignals: 0, shares: 0, views: 0 };
      const communityScore = ((stats.count * 12) + (stats.likes * 1.3) + (stats.commentSignals * 2.5) + (stats.shares * 3.2) + (stats.views * 0.1) + ((community.membersCount || 0) * 0.18));
      return {
        ...community,
        recentPosts: stats.count,
        recentLikes: stats.likes,
        recentComments: stats.commentSignals,
        recentShares: stats.shares,
        recentViews: stats.views,
        score: Number(communityScore.toFixed(2))
      };
    })
    .filter((community) => community.recentPosts > 0 || (community.membersCount || 0) >= 25)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
};

exports.communityMap = async (req, res) => {
  const filter = {
    isPrivate: false,
    $or: [
      {
        showOnMap: true,
        locationLabel: { $type: 'string', $ne: '' },
        locationLat: { $gte: -90, $lte: 90 },
        locationLng: { $gte: -180, $lte: 180 }
      },
      {
        $or: [
          { locationLat: { $exists: false } },
          { locationLat: null },
          { locationLng: { $exists: false } },
          { locationLng: null },
          { locationLabel: { $exists: false } },
          { locationLabel: null },
          { locationLabel: '' }
        ]
      }
    ]
  };
  const [mapCommunities, categories] = await Promise.all([
    Community.find(filter).sort({ membersCount: -1, name: 1 }).limit(500).select('name slug description category hashtags membersCount avatarImage showOnMap locationLabel locationLat locationLng').lean(),
    Community.distinct('category', filter)
  ]);
  const hasSharedLocation = (community) => Boolean(
    community.showOnMap
    && community.locationLabel
    && Number.isFinite(community.locationLat)
    && Number.isFinite(community.locationLng)
  );
  const mappedCommunities = mapCommunities.filter(hasSharedLocation);
  const unmappedCommunities = mapCommunities.filter((community) => !hasSharedLocation(community));
  res.render('pages/community-map', {
    title: 'Community Galaxy',
    description: 'Explore public Crowdwide communities by location, interests, and category.',
    pagePath: '/community-map',
    noIndex: true,
    includeLeaflet: true,
    mapApiKey: process.env.MAPTILER_API_KEY || '',
    mapCommunities,
    mappedCommunities,
    unmappedCommunities,
    categories: categories.filter(Boolean).sort()
  });
};

exports.risingCommunities = async (req, res) => {
  const risingCommunities = await getRisingCommunities();
  res.render('pages/rising-communities', {
    title: 'Rising communities',
    description: 'Discover communities growing fastest this week on Crowdwide.',
    pagePath: '/communities/rising',
    noIndex: true,
    risingCommunities
  });
};

exports.explore = async (req, res) => {
  const query = req.query.q?.trim();
  const category = req.query.category?.trim().toLowerCase();
  const filter = {};
  if (query) {
    const tag = query.startsWith('#') ? query.slice(1).toLowerCase() : null;
    filter.$or = tag ? [{ hashtags: tag }, { name: new RegExp(query, 'i') }] : [{ name: new RegExp(query, 'i') }, { description: new RegExp(query, 'i') }, { hashtags: query.toLowerCase() }];
  }
  if (category) filter.category = category;
  const isBrowsing = Boolean(query || category);
  const [communities, categories, newPeople, popularPeople, latestPosts, trendingPosts, risingCommunities, promotedCommunities] = await Promise.all([
    Community.find(filter).sort({ membersCount: -1, createdAt: -1 }).limit(30).lean(),
    Community.distinct('category'),
    isBrowsing ? Promise.resolve([]) : User.find({ _id: { $ne: req.session.user.id }, isVerified: true }).sort({ createdAt: -1 }).limit(6).select('name bio profilePicture createdAt').lean(),
    isBrowsing ? Promise.resolve([]) : getPopularPeople(6, [req.session.user.id]),
    isBrowsing ? Promise.resolve([]) : getLatestPosts(4),
    isBrowsing ? Promise.resolve([]) : getTrendingPosts(4),
    isBrowsing ? Promise.resolve([]) : getRisingCommunities(4),
    isBrowsing ? Promise.resolve([]) : getActiveCommunityPromotions()
  ]);
  const promotedIds = new Set(promotedCommunities.map((community) => String(community._id)));
  const communityList = isBrowsing
    ? communities
    : communities.filter((community) => !promotedIds.has(String(community._id)));
  res.render('pages/explore', { title: 'Explore', pagePath: '/explore', noIndex: true, communities: communityList, categories, query: query || '', category: category || '', newPeople, popularPeople, latestPosts, trendingPosts, risingCommunities, promotedCommunities, isBrowsing });
};

// A dedicated, always-full-width page for people recommendations - the
// small "People to follow" panel this replaced lived inside the
// discover-column aside, which the site's own layout hides between roughly
// 900-1150px viewport widths (and only reappears stacked far below the
// feed on narrower screens), so it was effectively unusable on a lot of
// real devices. This page has no such column to disappear into.
exports.peopleToFollow = async (req, res) => {
  const user = await User.findById(req.session.user.id).select('following joinedCommunities blockedUsers mutedUsers bookmarks hashtags searchHistory createdAt recentViews').lean();
  const followingIds = (user.following || []).map(String);
  const excludeIds = [req.session.user.id, ...followingIds, ...(user.blockedUsers || []).map(String)];
  const profile = await getInterestProfile(user);
  const tags = Array.from(new Set([...(user.hashtags || []), ...topInterestTags(profile.interests, 10)]));

  const [commonInterests, mutualNetwork, trending, newJoiners] = await Promise.all([
    getCommonInterestPeople(tags, excludeIds, 8),
    getMutualNetworkPeople(followingIds, excludeIds, 8),
    getTrendingCreators(excludeIds, 8),
    getNewJoiners(excludeIds, 8)
  ]);

  res.render('pages/people', {
    title: 'People to follow',
    pagePath: '/people',
    noIndex: true,
    commonInterests,
    mutualNetwork,
    trending,
    newJoiners,
    hasInterests: tags.length > 0
  });
};

exports.directory = async (req, res) => {
  const [communities, trendingCommunityPosts, latestCommunityPosts, newPosts, promotedCommunities] = await Promise.all([
    Community.find().sort({ membersCount: -1, createdAt: -1 }).limit(60).lean(),
    getTrendingPosts(8, { communityOnly: true }),
    getLatestPosts(8, { communityOnly: true }),
    Post.find({ status: 'published', community: { $exists: true, $ne: null } }).sort({ createdAt: -1 }).limit(20).populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').populate('community', 'name slug').lean(),
    getActiveCommunityPromotions()
  ]);
  const promotedIds = new Set(promotedCommunities.map((community) => String(community._id)));
  const regularCommunities = communities.filter((community) => !promotedIds.has(String(community._id)));
  const latestCommunityIds = new Set(regularCommunities.slice().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 8).map((community) => String(community._id)));
  const growing = regularCommunities.filter((community) => !latestCommunityIds.has(String(community._id))).sort((a, b) => (b.membersCount || 0) - (a.membersCount || 0));
  res.render('pages/communities', {
    title: 'Communities',
    pagePath: '/communities',
    noIndex: true,
    promotedCommunities,
    largerCommunities: regularCommunities.slice(0, 8),
    newCommunities: regularCommunities.filter((community) => latestCommunityIds.has(String(community._id))),
    growingCommunities: growing.slice(0, 8),
    trendingCommunityPosts,
    latestCommunityPosts,
    newPosts,
    viralArticles: trendingCommunityPosts.filter((post) => post.type === 'article').map((post) => ({ ...post, likesTotal: Array.isArray(post.likes) ? post.likes.length : Number(post.likesTotal || 0) })),
    latestArticles: newPosts.filter((post) => post.type === 'article'),
    latestPosts: newPosts.filter((post) => post.type !== 'article')
  });
};

exports.mine = async (req, res) => {
  const communities = await Community.find({ owner: req.session.user.id }).sort({ createdAt: -1 }).lean();
  res.render('pages/my-communities', {
    title: 'Your communities',
    pagePath: '/communities/mine',
    noIndex: true,
    communities,
    communityCategories: COMMUNITY_CATEGORIES
  });
};

exports.memberDirectory = async (req, res) => {
  const community = await Community.findOne({ slug: req.params.slug }).populate('owner', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean();
  if (!community) return res.status(404).render('pages/not-found', { title: 'Community not found' });
  if (community.isPrivate) {
    const joined = (community.members || []).some((id) => String(id) === String(req.session.user.id));
    if (!joined) return res.status(403).render('pages/community-request', { title: `Request to join ${community.name}`, pagePath: `/communities/${community.slug}`, noIndex: true, community, requested: false });
  }
  const activeSince = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const [members, postCounts, commentCounts] = await Promise.all([
    User.find({ _id: { $in: community.members || [] } }).select('name profilePicture equippedAvatarCosmetic bio followedTopics createdAt isVerified equippedAvatarCosmeticExpiresAt').sort({ name: 1 }).lean(),
    Post.aggregate([
      { $match: { community: community._id, status: 'published' } },
      { $group: {
        _id: '$author',
        posts: { $sum: 1 },
        recentPosts: { $sum: { $cond: [{ $gte: ['$createdAt', activeSince] }, 1, 0] } },
        lastPostAt: { $max: '$createdAt' }
      } }
    ]),
    Comment.aggregate([
      { $lookup: { from: 'posts', localField: 'post', foreignField: '_id', as: 'postDoc' } },
      { $match: { 'postDoc.community': community._id } },
      { $group: {
        _id: '$author',
        comments: { $sum: 1 },
        recentComments: { $sum: { $cond: [{ $gte: ['$createdAt', activeSince] }, 1, 0] } },
        lastCommentAt: { $max: '$createdAt' }
      } }
    ])
  ]);
  const postsByAuthor = new Map(postCounts.map((row) => [String(row._id), row.posts]));
  const commentsByAuthor = new Map(commentCounts.map((row) => [String(row._id), row.comments]));
  const recentPostsByAuthor = new Map(postCounts.map((row) => [String(row._id), row.recentPosts]));
  const recentCommentsByAuthor = new Map(commentCounts.map((row) => [String(row._id), row.recentComments]));
  const lastPostByAuthor = new Map(postCounts.map((row) => [String(row._id), row.lastPostAt]));
  const lastCommentByAuthor = new Map(commentCounts.map((row) => [String(row._id), row.lastCommentAt]));
  const ownerId = String(community.owner?._id || community.owner);
  const moderatorIds = new Set((community.moderators || []).map(String));
  (community.memberRoles || []).forEach((entry) => {
    if (entry.role === 'moderator') moderatorIds.add(String(entry.user));
  });
  const rows = members.map((member) => ({
    ...member,
    posts: postsByAuthor.get(String(member._id)) || 0,
    comments: commentsByAuthor.get(String(member._id)) || 0,
    recentPosts: recentPostsByAuthor.get(String(member._id)) || 0,
    recentComments: recentCommentsByAuthor.get(String(member._id)) || 0,
    lastActivityAt: [lastPostByAuthor.get(String(member._id)), lastCommentByAuthor.get(String(member._id))]
      .filter(Boolean).map((value) => new Date(value)).sort((a, b) => b - a)[0] || null,
    contributionScore: (postsByAuthor.get(String(member._id)) || 0) * 3 + (commentsByAuthor.get(String(member._id)) || 0),
    communityRole: String(member._id) === ownerId ? 'owner' : moderatorIds.has(String(member._id)) ? 'moderator' : 'member'
  })).sort((a, b) => b.contributionScore - a.contributionScore || b.recentPosts + b.recentComments - (a.recentPosts + a.recentComments) || a.name.localeCompare(b.name));
  const memberStats = {
    total: rows.length,
    moderators: rows.filter((member) => member.communityRole === 'moderator').length,
    activeThisMonth: rows.filter((member) => member.recentPosts + member.recentComments > 0).length,
    contributions: rows.reduce((total, member) => total + member.posts + member.comments, 0)
  };
  res.render('pages/community-members', { title: `${community.name} members`, pagePath: `/communities/${community.slug}/members`, noIndex: true, community, members: rows, memberStats });
};

exports.detail = async (req, res) => {
  const community = await Community.findOne({ slug: req.params.slug }).populate('owner', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean();
  if (!community) return res.status(404).render('pages/not-found', { title: 'Community not found' });
  const members = await reconcileCommunityMembers(community);
  const joined = community.members.some((id) => String(id) === String(req.session.user.id));
  const requested = community.joinRequests?.some((request) => String(request.user) === String(req.session.user.id));
  const moderatorIds = (community.moderators || []).map(String);
  const isOwner = community.owner && String(community.owner._id) === String(req.session.user.id);
  // A private community's posts and member list are for members only - the
  // "Request to join" flow below is the only thing a non-member should see.
  if (community.isPrivate && !joined) {
    return res.render('pages/community-request', { title: `Request to join ${community.name}`, pagePath: `/communities/${community.slug}`, noIndex: true, community, requested });
  }
  const pinnedIds = Array.from(new Set((community.pinnedPosts || []).map(String)));
  const [pinnedPosts, totalPostCount, quests] = await Promise.all([
    pinnedIds.length ? Post.find({ _id: { $in: pinnedIds }, community: community._id, status: 'published' }).populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').populate('coAuthors', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').populate({ path: 'quotedPost', select: 'body author', populate: { path: 'author', select: 'name' } }).populate({ path: 'replyTo', select: 'body author', populate: { path: 'author', select: 'name' } }).lean() : Promise.resolve([]),
    Post.countDocuments({ community: community._id, status: 'published' }),
    Quest.find({ community: community._id }).sort({ createdAt: -1 }).populate('creator', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').populate('participants', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').populate('completedBy', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').populate('winner', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean()
  ]);
  const pinnedById = new Map(pinnedPosts.map((post) => [String(post._id), post]));
  const orderedPinnedPosts = pinnedIds.map((id) => pinnedById.get(id)).filter(Boolean);
  const unpinnedPostCount = Math.max(0, totalPostCount - orderedPinnedPosts.length);
  const firstPageUnpinnedLimit = Math.max(0, COMMUNITY_POSTS_PER_PAGE - orderedPinnedPosts.length);
  const totalPages = Math.max(1, 1 + Math.ceil(Math.max(0, unpinnedPostCount - firstPageUnpinnedLimit) / COMMUNITY_POSTS_PER_PAGE));
  const requestedPage = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const page = Math.min(requestedPage, totalPages);
  const pageSize = page === 1 ? firstPageUnpinnedLimit : COMMUNITY_POSTS_PER_PAGE;
  const recentPosts = pageSize ? await Post.find({
    community: community._id,
    status: 'published',
    ...(pinnedIds.length ? { _id: { $nin: orderedPinnedPosts.map((post) => post._id) } } : {})
  })
    .sort({ createdAt: -1, _id: -1 })
    .skip(page === 1 ? 0 : firstPageUnpinnedLimit + (page - 2) * COMMUNITY_POSTS_PER_PAGE)
    .limit(pageSize)
    .populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt')
    .populate('coAuthors', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt')
    .populate({ path: 'quotedPost', select: 'body author', populate: { path: 'author', select: 'name' } })
    .populate({ path: 'replyTo', select: 'body author', populate: { path: 'author', select: 'name' } })
    .lean() : [];
  const posts = await attachPollVoters(await attachReplyPostCounts([
    ...(page === 1 ? orderedPinnedPosts : []),
    ...recentPosts
  ]), req.session.user.id);
  // Full post cards need the viewer's like state, as in the main feed.
  const viewerKey = String(req.session.user.id);
  posts.forEach((post) => { post.liked = (post.likes || []).some((id) => String(id) === viewerKey); });
  res.render('pages/community-detail', {
    title: community.name,
    description: community.description || `Discover ${community.name}, a public community on Crowdwide.`,
    pagePath: `/communities/${community.slug}`,
    canonicalUrl: `${String(res.locals.appUrl || process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '')}/communities/${community.slug}`,
    noIndex: false,
    community,
    posts,
    postPage: page,
    postTotalPages: totalPages,
    totalPostCount,
    members,
    moderatorIds,
    joined,
    requested,
    isOwner,
    locked: false,
    quests,
    showCommunityAd: !isAdFree(res.locals.currentUser),
    structuredData: {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: community.name,
      description: community.description || `A public community on Crowdwide`,
      url: `${String(res.locals.appUrl || process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '')}/communities/${community.slug}`,
      ...(community.avatarImage ? { image: community.avatarImage.startsWith('http') ? community.avatarImage : `${String(res.locals.appUrl || process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '')}${community.avatarImage}` } : {})
    }
  });
};
exports.manage = async (req, res) => {
  const [members, posts, pendingPosts, requests, moderators, quests, communityPromotionOffer] = await Promise.all([
    User.find({ _id: { $in: req.community.members } }).select('name email profilePicture').lean(),
    Post.find({ community: req.community._id, status: 'published' }).sort({ createdAt: -1 }).limit(20).populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean(),
    Post.find({ community: req.community._id, status: 'pending' }).sort({ createdAt: -1 }).limit(30).populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean(),
    User.find({ _id: { $in: req.community.joinRequests.map((request) => request.user) } }).select('name email').lean(),
    User.find({ _id: { $in: req.community.moderators } }).select('name email').lean(),
    Quest.find({ community: req.community._id }).sort({ createdAt: -1 }).populate('creator', 'name').populate('participants', 'name').populate('completedBy', 'name').populate('winner', 'name').lean(),
    getCommunityPromotionOffer(),
  ]);
  const base = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
  res.render('pages/community-owner', { title: `${req.community.name} controls`, pagePath: `/communities/${req.community._id}/manage`, noIndex: true, includeLeaflet: true, mapApiKey: process.env.MAPTILER_API_KEY || '', community: req.community, communityCategories: COMMUNITY_CATEGORIES, inviteUrl: req.community.inviteCode ? `${base.replace(/\/$/, '')}/communities/invite/${req.community.inviteCode}` : '', members, posts, pendingPosts, requests, moderators, quests, communityPromotionOffer, isOwner: req.isOwner ?? String(req.community.owner) === String(req.session.user.id) });
};

exports.promoteCommunity = async (req, res) => {
  try {
    const result = await promoteCommunity({ communityId: req.community._id, userId: req.session.user.id });
    req.session.flash = {
      type: 'success',
      message: `Your community is promoted for ${result.durationHours} hours for ${result.wavesCost} Waves.`
    };
  } catch (error) {
    logger.warn('Community promotion could not be completed', {
      userId: req.session.user.id,
      communityId: req.community._id,
      error
    });
    const expected = /Only the community owner|Private communities|already has an active|already being processed|temporarily held|Suspended accounts|active posting restriction|verified account|not have enough Waves|currently unavailable|not configured|contact support/i.test(error.message);
    req.session.flash = {
      type: 'error',
      message: expected ? error.message : 'The community promotion could not be completed. Please try again later.'
    };
  }
  return res.redirect(`/communities/${req.community._id}/manage#promotion`);
};

exports.createQuest = async (req, res) => {
  const title = req.body.title?.trim();
  if (!title) {
    req.session.flash = { type: 'error', message: 'A quest needs a title.' };
    return res.redirect(`/communities/${req.community._id}/manage`);
  }
  const quest = await Quest.create({
    community: req.community._id,
    creator: req.session.user.id,
    title: title.slice(0, 80),
    description: req.body.description?.trim().slice(0, 260) || '',
    goal: req.body.goal?.trim().slice(0, 150) || '',
    reward: req.body.reward?.trim().slice(0, 120) || '',
    achievementTag: req.body.achievementTag?.trim().slice(0, 60) || '',
    status: 'open'
  });
  req.session.flash = { type: 'success', message: `Quest “${quest.title}” is live.` };
  res.redirect(`/communities/${req.community._id}/manage`);
};

exports.toggleQuestParticipation = async (req, res) => {
  const quest = await Quest.findOne({ _id: req.params.questId, community: req.community._id });
  if (!quest) {
    req.session.flash = { type: 'error', message: 'That quest no longer exists.' };
    return res.redirect(`/communities/${req.community.slug}`);
  }
  if (!req.community.members.some((id) => String(id) === String(req.session.user.id))) {
    req.session.flash = { type: 'error', message: 'Join the community before joining its quests.' };
    return res.redirect(`/communities/${req.community.slug}`);
  }
  if (['ended', 'archived'].includes(quest.status)) {
    req.session.flash = { type: 'error', message: 'This quest has already ended.' };
    return res.redirect(req.get('referer') || `/communities/${req.community.slug}`);
  }
  const userId = req.session.user.id;
  const isJoined = quest.participants.some((id) => String(id) === String(userId));
  if (isJoined) {
    quest.participants.pull(userId);
    quest.completedBy.pull(userId);
    if (String(quest.winner) === String(userId)) quest.winner = null;
    req.session.flash = { type: 'success', message: 'You left this quest.' };
  } else {
    quest.participants.addToSet(userId);
    req.session.flash = { type: 'success', message: 'You joined the quest.' };
  }
  quest.status = quest.completedBy.length ? 'completed' : (quest.participants.length ? 'active' : 'open');
  if (quest.status === 'completed' && !quest.winner && quest.completedBy.length) quest.winner = quest.completedBy[0];
  await quest.save();
  res.redirect(req.get('referer') || `/communities/${req.community.slug}`);
};

exports.completeQuest = async (req, res) => {
  const quest = await Quest.findOne({ _id: req.params.questId, community: req.community._id });
  if (!quest) {
    req.session.flash = { type: 'error', message: 'That quest no longer exists.' };
    return res.redirect(`/communities/${req.community.slug}`);
  }
  if (!req.community.members.some((id) => String(id) === String(req.session.user.id))) {
    req.session.flash = { type: 'error', message: 'Join the community before completing its quests.' };
    return res.redirect(`/communities/${req.community.slug}`);
  }
  if (['ended', 'archived'].includes(quest.status)) {
    req.session.flash = { type: 'error', message: 'This quest is already closed.' };
    return res.redirect(req.get('referer') || `/communities/${req.community.slug}`);
  }
  const userId = req.session.user.id;
  const isJoined = quest.participants.some((id) => String(id) === String(userId));
  if (!isJoined) {
    req.session.flash = { type: 'error', message: 'Join the quest before marking it complete.' };
    return res.redirect(req.get('referer') || `/communities/${req.community.slug}`);
  }
  const isCompleted = quest.completedBy.some((id) => String(id) === String(userId));
  if (isCompleted) quest.completedBy.pull(userId);
  else quest.completedBy.addToSet(userId);
  if (quest.completedBy.length) {
    quest.status = 'completed';
    quest.winner = quest.completedBy[0];
  } else {
    quest.status = 'active';
    quest.winner = null;
  }
  await quest.save();
  if (!isCompleted) {
    rewardWavesForAction({ userId, action: 'questCompletion', referenceType: 'quest', referenceId: quest._id })
      .catch((error) => logger.error('Could not award Waves for quest completion', error));
  }
  req.session.flash = { type: 'success', message: isCompleted ? 'Quest marked as not completed.' : 'Quest marked as complete.' };
  res.redirect(req.get('referer') || `/communities/${req.community.slug}`);
};

exports.endQuest = async (req, res) => {
  const quest = await Quest.findOne({ _id: req.params.questId, community: req.community._id });
  if (!quest) {
    req.session.flash = { type: 'error', message: 'That quest no longer exists.' };
    return res.redirect(`/communities/${req.community._id}/manage`);
  }
  const winnerId = req.body.winnerId || quest.completedBy[0] || quest.participants[0];
  const validWinner = quest.participants.some((id) => String(id) === String(winnerId));
  quest.winner = validWinner ? winnerId : null;
  quest.status = 'ended';
  quest.endedAt = new Date();
  quest.rewarded = quest.rewarded || false;
  await quest.save();
  const winner = quest.winner ? await User.findById(quest.winner).select('name').lean() : null;
  req.session.flash = { type: 'success', message: winner ? `Quest closed. Winner: ${winner.name}` : 'Quest closed without a winner.' };
  res.redirect(`/communities/${req.community._id}/manage`);
};

exports.rewardQuestWinner = async (req, res) => {
  const quest = await Quest.findOne({ _id: req.params.questId, community: req.community._id });
  if (!quest) {
    req.session.flash = { type: 'error', message: 'That quest no longer exists.' };
    return res.redirect(`/communities/${req.community._id}/manage`);
  }
  if (!quest.winner) {
    req.session.flash = { type: 'error', message: 'Choose a winner before marking the reward.' };
    return res.redirect(`/communities/${req.community._id}/manage`);
  }
  quest.rewarded = true;
  quest.rewardSentAt = new Date();
  await quest.save();
  req.session.flash = { type: 'success', message: 'Reward marked as sent.' };
  res.redirect(`/communities/${req.community._id}/manage`);
};

exports.update = async (req, res) => {
  const showOnMap = req.body.showOnMap === 'on';
  const locationLabel = req.body.locationLabel?.trim().slice(0, 100) || '';
  const rawLocationLat = String(req.body.locationLat || '').trim();
  const rawLocationLng = String(req.body.locationLng || '').trim();
  const parsedLocationLat = Number(rawLocationLat);
  const parsedLocationLng = Number(rawLocationLng);
  if (showOnMap && (!locationLabel || !rawLocationLat || !rawLocationLng || !Number.isFinite(parsedLocationLat) || parsedLocationLat < -90 || parsedLocationLat > 90 || !Number.isFinite(parsedLocationLng) || parsedLocationLng < -180 || parsedLocationLng > 180)) {
    req.session.flash = { type: 'error', message: 'Choose a general location on the map and enter its city or region before listing this community.' };
    return res.redirect(`/communities/${req.community._id}/manage`);
  }
  const locationLat = Number.isFinite(parsedLocationLat) ? Number(parsedLocationLat.toFixed(2)) : undefined;
  const locationLng = Number.isFinite(parsedLocationLng) ? Number(parsedLocationLng.toFixed(2)) : undefined;
  req.community.name = req.body.name?.trim() || req.community.name;
  req.community.description = req.body.description?.trim() || req.community.description;
  req.community.guidelines = req.body.guidelines?.trim().slice(0, 4000) || req.community.guidelines;
  const category = normalizeCommunityCategory(req.body.category, req.community.category);
  if (!category) {
    req.session.flash = { type: 'error', message: 'Choose a category from the list.' };
    return res.redirect(`/communities/${req.community._id}/manage`);
  }
  req.community.category = category;
  req.community.isPrivate = req.body.isPrivate === 'on';
  if (!req.community.isPrivate) req.community.inviteCode = undefined;
  req.community.showOnMap = showOnMap;
  req.community.locationLabel = showOnMap ? locationLabel : '';
  req.community.locationLat = showOnMap ? locationLat : undefined;
  req.community.locationLng = showOnMap ? locationLng : undefined;
  req.community.requireApproval = req.body.requireApproval === 'on';
  req.community.bannedWords = (req.body.bannedWords || '').split(',').map((word) => word.trim().toLowerCase()).filter(Boolean).slice(0, 100);
  if (req.body.hashtags !== undefined) req.community.hashtags = parseHashtagList(req.body.hashtags);

  const avatar = req.files?.avatarImage?.[0];
  const banner = req.files?.bannerImage?.[0];
  if (avatar) {
    const stored = await uploadBuffer(avatar.buffer, avatar.originalname, avatar.mimetype, { kind: 'community-avatar', community: String(req.community._id) });
    req.community.avatarImage = mediaUrl(stored);
  }
  if (banner) {
    const stored = await uploadBuffer(banner.buffer, banner.originalname, banner.mimetype, { kind: 'community-banner', community: String(req.community._id) });
    req.community.coverImage = mediaUrl(stored);
  }

  await req.community.save();
  req.session.flash = { type: 'success', message: 'Community details updated.' };
  res.redirect(`/communities/${req.community._id}/manage`);
};

exports.createInvite = async (req, res) => {
  if (!req.community.isPrivate) {
    req.session.flash = { type: 'error', message: 'Invite links are only available for private communities.' };
    return res.redirect(`/communities/${req.community._id}/manage`);
  }
  req.community.inviteCode = crypto.randomBytes(32).toString('hex');
  await req.community.save();
  req.session.flash = { type: 'success', message: 'Invite link created. Anyone with the link can join immediately.' };
  res.redirect(`/communities/${req.community._id}/manage`);
};

exports.revokeInvite = async (req, res) => {
  req.community.inviteCode = undefined;
  await req.community.save();
  req.session.flash = { type: 'success', message: 'Community invite link turned off.' };
  res.redirect(`/communities/${req.community._id}/manage`);
};

exports.invitePreview = async (req, res) => {
  const community = await Community.findOne({ inviteCode: req.params.code, isPrivate: true }).select('name slug description').lean();
  if (!community) return res.status(404).render('pages/not-found', { title: 'Invite link not found' });
  res.render('pages/community-invite', {
    title: `Join ${community.name}`,
    pagePath: `/communities/invite/${req.params.code}`,
    noIndex: true,
    community,
    inviteJoinUrl: `/communities/invite/${req.params.code}/join`
  });
};

exports.joinByInvite = async (req, res) => {
  const community = await Community.findOne({ inviteCode: req.params.code, isPrivate: true });
  if (!community) {
    req.session.flash = { type: 'error', message: 'That invite link is invalid or has expired.' };
    return res.redirect('/explore');
  }
  const userId = req.session.user.id;
  if (!community.members.some((id) => String(id) === String(userId))) {
    community.members.addToSet(userId);
    if (!community.memberRoles.some((entry) => String(entry.user) === String(userId))) community.memberRoles.push({ user: userId, role: 'member' });
    community.joinRequests = community.joinRequests.filter((request) => String(request.user) !== String(userId));
    community.membersCount = community.members.length;
    await community.save();
    await User.findByIdAndUpdate(userId, { $addToSet: { joinedCommunities: community._id } });
    rewardWavesForAction({ userId, action: 'communityJoin', referenceType: 'community', referenceId: community._id })
      .catch((error) => logger.error('Could not award Waves for joining a community', error));
    refreshPersonalization(userId);
  }
  req.session.flash = { type: 'success', message: `You joined ${community.name}.` };
  res.redirect(`/communities/${community.slug}`);
};

exports.addModerator = async (req, res) => {
  const identifier = req.body.identifier?.trim();
  if (!identifier) return res.redirect(`/communities/${req.community._id}/manage`);
  const lookup = identifier.includes('@') ? { email: identifier.toLowerCase() } : { name: new RegExp(`^${identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') };
  const person = await User.findOne(lookup).select('_id').lean();
  if (!person) {
    req.session.flash = { type: 'error', message: 'No Crowdwide member matches that username or email.' };
    return res.redirect(`/communities/${req.community._id}/manage`);
  }
  if (String(person._id) === String(req.community.owner)) {
    req.session.flash = { type: 'error', message: 'The community owner already has full moderation access.' };
    return res.redirect(`/communities/${req.community._id}/manage`);
  }
  req.community.members = req.community.members || [];
  req.community.memberRoles = req.community.memberRoles || [];
  req.community.moderators = req.community.moderators || [];
  const alreadyMember = req.community.members.some((id) => String(id) === String(person._id));
  if (!alreadyMember) {
    req.community.members.addToSet(person._id);
    req.community.membersCount = req.community.members.length;
    await User.findByIdAndUpdate(person._id, { $addToSet: { joinedCommunities: req.community._id } });
  }
  const role = req.community.memberRoles.find((entry) => String(entry.user) === String(person._id));
  if (role) role.role = 'moderator';
  else req.community.memberRoles.push({ user: person._id, role: 'moderator' });
  req.community.moderators.addToSet(person._id);
  await req.community.save();
  req.session.flash = { type: 'success', message: 'Moderator added.' };
  res.redirect(`/communities/${req.community._id}/manage`);
};

exports.reviewPost = async (req, res) => {
  const post = await Post.findOne({ _id: req.params.postId, community: req.community._id, status: 'pending' });
  if (post) {
    post.status = req.body.decision === 'approve' ? 'published' : 'rejected';
    await post.save();
  }
  const reviewMessage = !post ? 'Another moderator already reviewed this post.' : post.status === 'published' ? 'Post approved and published.' : 'Post rejected.';
  if (req.get('X-Requested-With') === 'XMLHttpRequest') {
    const pending = await Post.countDocuments({ community: req.community._id, status: 'pending' });
    return res.json({ ok: true, message: reviewMessage, remove: true, pending });
  }
  res.redirect(`/communities/${req.community._id}/manage`);
};

exports.togglePinPost = async (req, res) => {
  const post = await Post.findOne({ _id: req.params.postId, community: req.community._id, status: 'published' }).select('_id').lean();
  if (!post) return req.get('X-Requested-With') === 'XMLHttpRequest' ? res.json({ ok: false, message: 'That post is no longer published.' }) : res.redirect(`/communities/${req.community._id}/manage`);
  req.community.pinnedPosts = req.community.pinnedPosts || [];
  const isPinned = req.community.pinnedPosts.some((id) => String(id) === String(post._id));
  let result;
  if (isPinned) { req.community.pinnedPosts.pull(post._id); result = { type: 'success', message: 'Post unpinned.' }; }
  else if (req.community.pinnedPosts.length < 3) { req.community.pinnedPosts.addToSet(post._id); result = { type: 'success', message: 'Post pinned.' }; }
  else result = { type: 'error', message: 'A community can have up to three pinned posts.' };
  await req.community.save();
  if (req.get('X-Requested-With') === 'XMLHttpRequest') {
    return res.json({ ok: result.type === 'success', message: result.message, pinned: req.community.pinnedPosts.some((id) => String(id) === String(post._id)), remove: false });
  }
  req.session.flash = result;
  res.redirect(`/communities/${req.community._id}/manage`);
};

exports.requestJoin = async (req, res) => {
  const wantsJson = req.get?.('X-Requested-With') === 'XMLHttpRequest';
  const community = await Community.findById(req.params.id);
  if (!community && wantsJson) return res.status(404).json({ ok: false, error: 'Community not found.' });
  if (!community) return res.redirect('/explore');
  const userId = req.session.user.id;
  if (community.members.some((id) => String(id) === String(userId))) {
    if (wantsJson) return res.json({ ok: true, joined: true, requested: false, membersCount: community.membersCount });
    return res.redirect(`/communities/${community.slug}`);
  }
  if (community.isPrivate) {
    if (!community.joinRequests.some((request) => String(request.user) === String(userId))) community.joinRequests.push({ user: userId });
    await community.save();
    if (wantsJson) return res.json({ ok: true, joined: false, requested: true, membersCount: community.membersCount });
    req.session.flash = { type: 'success', message: 'Join request sent to the community moderators.' };
    return res.redirect(`/communities/${community.slug}`);
  } else {
    community.members.push(userId);
    community.memberRoles.push({ user: userId, role: 'member' });
    community.membersCount = community.members.length;
    await community.save();
    await User.findByIdAndUpdate(userId, { $addToSet: { joinedCommunities: community._id } });
    rewardWavesForAction({ userId, action: 'communityJoin', referenceType: 'community', referenceId: community._id })
      .catch((error) => logger.error('Could not award Waves for joining a community', error));
    refreshPersonalization(userId);
  }
  if (wantsJson) return res.json({ ok: true, joined: true, requested: false, membersCount: community.membersCount });
  res.redirect(req.get('referer') || `/communities/${community.slug}`);
};

exports.leaveCommunity = async (req, res) => {
  const wantsJson = req.get?.('X-Requested-With') === 'XMLHttpRequest';
  const community = await Community.findById(req.params.id);
  if (!community && wantsJson) return res.status(404).json({ ok: false, error: 'Community not found.' });
  if (!community) return res.redirect('/explore');
  const userId = req.session.user.id;
  if (String(community.owner) === String(userId)) {
    if (wantsJson) return res.status(400).json({ ok: false, error: 'The community owner cannot leave their community.' });
    req.session.flash = { type: 'error', message: 'The community owner cannot leave their community.' };
    return res.redirect(`/communities/${community.slug}`);
  }
  if (!community.members.some((id) => String(id) === String(userId))) {
    if (wantsJson) return res.status(400).json({ ok: false, error: 'You are not a member of this community.' });
    req.session.flash = { type: 'error', message: 'You are not a member of this community.' };
    return res.redirect(`/communities/${community.slug}`);
  }

  community.members.pull(userId);
  community.moderators.pull(userId);
  community.memberRoles = community.memberRoles.filter((entry) => String(entry.user) !== String(userId));
  community.joinRequests = community.joinRequests.filter((request) => String(request.user) !== String(userId));
  community.membersCount = community.members.length;
  await community.save();
  await User.findByIdAndUpdate(userId, { $pull: { joinedCommunities: community._id } });
  refreshPersonalization(userId);
  if (wantsJson) return res.json({ ok: true, joined: false, requested: false, membersCount: community.membersCount });
  req.session.flash = { type: 'success', message: `You left ${community.name}.` };
  res.redirect(`/communities/${community.slug}`);
};

exports.cancelJoinRequest = async (req, res) => {
  const wantsJson = req.get?.('X-Requested-With') === 'XMLHttpRequest';
  const community = await Community.findById(req.params.id);
  if (!community && wantsJson) return res.status(404).json({ ok: false, error: 'Community not found.' });
  if (!community) return res.redirect('/explore');
  const userId = req.session.user.id;
  const hadRequest = community.joinRequests.some((request) => String(request.user) === String(userId));
  if (hadRequest) {
    community.joinRequests = community.joinRequests.filter((request) => String(request.user) !== String(userId));
    await community.save();
    if (wantsJson) return res.json({ ok: true, joined: false, requested: false, membersCount: community.membersCount });
    req.session.flash = { type: 'success', message: 'Your join request was cancelled.' };
  } else {
    if (wantsJson) return res.status(400).json({ ok: false, error: 'You do not have a pending request for this community.' });
    req.session.flash = { type: 'error', message: 'You do not have a pending request for this community.' };
  }
  res.redirect(`/communities/${community.slug}`);
};

exports.reviewRequest = async (req, res) => {
  const request = req.community.joinRequests.find((item) => String(item.user) === req.params.userId);
  if (request && req.body.decision === 'approve') {
    req.community.members.addToSet(request.user);
    req.community.memberRoles.push({ user: request.user, role: 'member' });
    req.community.membersCount = req.community.members.length;
    await User.findByIdAndUpdate(request.user, { $addToSet: { joinedCommunities: req.community._id } });
    rewardWavesForAction({ userId: request.user, action: 'communityJoin', referenceType: 'community', referenceId: req.community._id })
      .catch((error) => logger.error('Could not award Waves for joining a community', error));
  }
  req.community.joinRequests = req.community.joinRequests.filter((item) => String(item.user) !== req.params.userId);
  await req.community.save();
  res.redirect(`/communities/${req.community._id}/manage`);
};

exports.setModerator = async (req, res) => {
  if (!req.isOwner || String(req.params.userId) === String(req.community.owner)) {
    req.session.flash = { type: 'error', message: 'Only the owner can change moderator roles.' };
    return res.redirect(`/communities/${req.community._id}/manage`);
  }
  if (!['member', 'moderator'].includes(req.body.role)) return res.redirect(`/communities/${req.community._id}/manage`);
  const member = req.community.members.some((id) => String(id) === req.params.userId);
  if (!member) {
    req.session.flash = { type: 'error', message: 'Only community members can receive a moderator role.' };
    return res.redirect(`/communities/${req.community._id}/manage`);
  }
  req.community.memberRoles = req.community.memberRoles || [];
  req.community.moderators = req.community.moderators || [];
  if (req.body.role === 'moderator') req.community.moderators.addToSet(req.params.userId);
  else req.community.moderators.pull(req.params.userId);
  const role = req.community.memberRoles.find((entry) => String(entry.user) === req.params.userId);
  if (role) role.role = req.body.role;
  else req.community.memberRoles.push({ user: req.params.userId, role: req.body.role });
  await req.community.save();
  req.session.flash = { type: 'success', message: req.body.role === 'moderator' ? 'Moderator added.' : 'Moderator removed.' };
  res.redirect(`/communities/${req.community._id}/manage`);
};

exports.removeMember = async (req, res) => {
  const memberId = req.params.memberId;
  if (String(memberId) === String(req.community.owner)) {
    req.session.flash = { type: 'error', message: 'The community owner cannot be removed.' };
    return res.redirect(`/communities/${req.community._id}/manage`);
  }
  req.community.members.pull(memberId);
  req.community.moderators.pull(memberId);
  req.community.memberRoles = req.community.memberRoles.filter((entry) => String(entry.user) !== String(memberId));
  req.community.membersCount = req.community.members.length;
  await req.community.save();
  await User.findByIdAndUpdate(memberId, { $pull: { joinedCommunities: req.community._id } });
  req.session.flash = { type: 'success', message: 'Member removed from the community.' };
  res.redirect(`/communities/${req.community._id}/manage`);
};

// Live view of the review queue for community moderators: lets the manage page drop
// posts another moderator already handled and show newly submitted ones.
exports.reviewQueueState = async (req, res) => {
  const pending = await Post.find({ community: req.community._id, status: 'pending' }).sort({ createdAt: 1 }).limit(100).select('_id').lean();
  res.json({ ok: true, ids: pending.map((post) => String(post._id)) });
};
