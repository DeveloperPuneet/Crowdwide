const crypto = require('crypto');
const User = require('../models/User');
const { HOME_FAQ, homeStructuredData } = require('../utils/seo');
const LoginSession = require('../models/LoginSession');
const { isAdFree } = require('../services/adFree');
const { getGrowthStats } = require('../services/publicStats');
const { isStaging } = require('../services/environment');
const { mediaDetailsFor } = require('../utils/mediaDetails');
const Post = require('../models/Post');
const Event = require('../models/Event');
const Quest = require('../models/Quest');
const Community = require('../models/Community');
const { createSignedUpload, createImageThumbnail, getImageSize } = require('../services/storage');
const { uploadBuffer, streamFile, mediaUrl, clusterStatus } = require('../services/storageCluster');
const Comment = require('../models/Comment');
const PostShare = require('../models/PostShare');
const { extractHashtags, parseHashtagList } = require('../utils/hashtags');
const { getTrendingDiscussions } = require('../services/trending');
const { getPopularPeople, getTrendingHashtags, getHashtagSuggestions } = require('../services/discovery');
const { getFeedPage, refreshPersonalization, getInterestProfile, loadPagePosts } = require('../services/feedService');
const { getRecommendedCommunities } = require('../services/communityRecommendations');
const { isFeedTab } = require('../utils/feedRanker');
const { getPopularSearches, recordSearch } = require('../services/popularSearches');
const { notifyMentionedUsers } = require('../services/mentions');
const { extractFirstUrl, fetchLinkPreview } = require('../services/linkPreview');
const { checkPostingRestriction } = require('../utils/postingRestriction');
const { getHiddenAuthorIds, canSeeProfileDetails, hasPendingFollowRequest } = require('../utils/profilePrivacy');
const { getRestrictedCommunityIds } = require('../utils/communityPrivacy');
const { isRepeatPost } = require('../utils/spamDetection');
const { getWordLimits } = require('../services/siteConfig');
const countWords = require('../utils/wordCount');
const { searchPublishedPosts } = require('../services/postSearch');
const logger = require('../services/logger');
const { COMMUNITY_CATEGORIES, normalizeCommunityCategory } = require('../utils/communityCategories');
const { rewardWavesForAction } = require('../services/waves');
const SiteSetting = require('../models/SiteSetting');
const Survey = require('../models/Survey');
const { questionOfTheDay, answerPrefill, startOfDay, QUESTION_TAG } = require('../utils/questions');
const { awaySummary } = require('../services/reengagement');
const { recordContribution, effectiveStreak, zoneOf } = require('../services/streaks');
const { BADGES } = require('../utils/badges');
const { setupSummary } = require('../services/setup');
const surveyService = require('../services/surveys');
const { partnershipPages, PARTNERSHIP_PRIVACY_SECTION, PARTNERSHIP_TERMS_OF_USE_SECTION } = require('../utils/partnershipPages');
const { attachReplyPostCounts } = require('../services/replyPostCounts');
const { attachPollVoters } = require('../services/pollVoters');
const { queueAnalyticsEvent } = require('../services/analytics');
const { getHybridComposition, getExternalFeedItems } = require('../services/hybridFeed');

const addViewerLikeState = (posts, viewerId) => posts.map((post) => ({
	...post,
	liked: (post.likes || []).some((id) => String(id) === String(viewerId))
}));

async function getLiveStats() {
	if (!User.db.readyState) {
		return { members: 0, posts: 0, communities: 0, communitiesAreLive: false, topCommunities: [] };
	}

	const [members, posts, communities, topCommunities] = await Promise.all([
		User.countDocuments(),
		Post.countDocuments(),
		Community.countDocuments(),
		Community.find().sort({ membersCount: -1, createdAt: -1 }).limit(3).lean()
	]);

	return {
		members,
		posts,
		communities,
		communitiesAreLive: communities > 0,
		topCommunities: topCommunities.map((community) => ({
			name: community.name,
			slug: community.slug,
			members: community.membersCount || 0,
			description: community.description
		}))
	};
}

async function getTopWaveEarners() {
	if (!User.db.readyState) return [];
	return User.find({ isVerified: true, privacy: 'public', wavesBalance: { $gt: 0 } })
		.sort({ wavesBalance: -1, _id: 1 })
		.limit(5)
		.select('_id name profilePicture equippedAvatarCosmetic wavesBalance equippedAvatarCosmeticExpiresAt')
		.lean();
}

async function getVisibleBrandAmbassadors() {
	const siteSettings = await SiteSetting.getSingleton();
	return (siteSettings.brandAmbassadors || [])
		.filter((ambassador) => ambassador.isVisible && ambassador.name && ambassador.photoUrl)
		.sort((a, b) => a.displayOrder - b.displayOrder);
}

exports.home = async (req, res) => {
	// Signed-in, verified members go straight to their dashboard. `?landing=1`
	// lets them still view the public homepage on purpose.
	if (req.session?.user?.isVerified && !req.query.landing) {
		res.set('Cache-Control', 'no-store');
		return res.redirect(302, '/dashboard');
	}
	const fallbackData = {
		title: 'Find your people, join communities, share what you make',
		description: 'Crowdwide is a free social network for real discovery. Publish posts and articles, join communities around your interests and meet people who care about what you create.',
		faq: HOME_FAQ,
		pagePath: '/',
		currentUser: req.session?.user || null,
		stats: { members: 0, posts: 0, communities: 0, communitiesAreLive: false, topCommunities: [] },
		popularPeople: [],
		trendingPosts: [],
		latestPosts: [],
		topWaveEarners: [],
		brandAmbassadors: []
	};
	if (User.db.readyState !== 1) return res.render('pages/home', fallbackData);
	const eventSpotlight = await require('../services/events').getSpotlightEvent();
	fallbackData.eventSpotlight = eventSpotlight;
	try {
		const stats = await getLiveStats();
		const [popularPeople, brandAmbassadors, topWaveEarners, trendingPosts, latestPosts] = await Promise.all([
			getPopularPeople(4),
			getVisibleBrandAmbassadors(),
			getTopWaveEarners(),
			(async () => {
				const [excludeCommunities, excludeAuthors] = await Promise.all([
					getRestrictedCommunityIds(null),
					getHiddenAuthorIds(null)
				]);
				return getTrendingDiscussions({ excludeCommunities, excludeAuthors, limit: 4 });
			})(),
			(async () => {
				const [restrictedCommunityIds, hiddenAuthorIds] = await Promise.all([
					getRestrictedCommunityIds(null),
					getHiddenAuthorIds(null)
				]);
				const candidates = await Post.find({
					status: 'published',
					moderationStatus: { $ne: 'reported' },
					community: { $nin: restrictedCommunityIds },
					author: { $nin: hiddenAuthorIds },
					$or: [{ body: { $nin: [null, ''] } }, { 'poll.question': { $nin: [null, ''] } }, { 'media.0': { $exists: true } }]
				}).sort({ createdAt: -1, _id: -1 }).limit(16)
					.populate('author', 'name profilePicture equippedAvatarCosmetic isVerified suspendedUntil equippedAvatarCosmeticExpiresAt')
					.populate('community', 'name slug isPrivate')
					.lean();
				return candidates.filter((post) => post.author?.isVerified
					&& (!post.author.suspendedUntil || new Date(post.author.suspendedUntil) <= new Date())
					&& (!post.community || post.community.isPrivate !== true)).slice(0, 4);
			})()
		]);
		res.render('pages/home', {
			...fallbackData,
			stats,
			trendingPosts,
			latestPosts,
			popularPeople,
			topWaveEarners,
			brandAmbassadors,
			faq: HOME_FAQ,
			structuredData: homeStructuredData()
		});
	} catch (error) {
		logger.error('Unable to load live homepage stats', error);
		res.render('pages/home', fallbackData);
	}
};

exports.publicPosts = async (req, res) => {
	try {
		const allowedTypes = new Set(['post', 'article', 'poll']);
		const type = allowedTypes.has(req.query.type) ? req.query.type : '';
		const requestedPage = Number.parseInt(req.query.page, 10);
		const page = Math.min(Math.max(Number.isNaN(requestedPage) ? 1 : requestedPage, 1), 500);
		const pageSize = 20;
		const restrictedCommunityIds = await getRestrictedCommunityIds(null);
		const hiddenAuthorIds = await getHiddenAuthorIds(null);
		const filter = {
			status: 'published',
			moderationStatus: { $ne: 'reported' },
			community: { $nin: restrictedCommunityIds },
			author: { $nin: hiddenAuthorIds },
			...(type ? { type } : {})
		};
		const [results, total] = await Promise.all([
			Post.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * pageSize).limit(pageSize + 1)
				.populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt')
				.populate('coAuthors', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt')
				.populate('community', 'name slug isPrivate')
				.lean(),
			Post.countDocuments(filter)
		]);
		const hasMore = results.length > pageSize;
		const viewerId = req.session?.user?.id;
		const posts = await attachPollVoters(await attachReplyPostCounts(results.slice(0, pageSize)), viewerId);
		if (viewerId) {
			posts.forEach((post) => {
				post.liked = (post.likes || []).some((id) => String(id) === String(viewerId));
			});
		}
		const thirdPartyFeedAdAfter = posts.length >= 14 && !isAdFree(res.locals.currentUser) ? crypto.randomInt(14, 20) : 0;
		const pagePath = `/posts${type ? `?type=${type}` : ''}`;
		const title = type === 'article' ? 'Articles on Crowdwide'
			: type === 'poll' ? 'Polls on Crowdwide'
				: type === 'post' ? 'Posts on Crowdwide' : 'Discover posts on Crowdwide';
		const description = type === 'article' ? 'Read thoughtful articles shared by the Crowdwide community.'
			: type === 'poll' ? 'Explore polls and opinions from public Crowdwide communities.'
				: 'Discover public posts, articles, and polls from people and communities on Crowdwide.';
		const appUrl = String(res.locals.appUrl || process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
		res.render('pages/public-posts', {
			title,
			description,
			pagePath,
			canonicalUrl: `${appUrl}${pagePath}`,
			ogType: type === 'article' ? 'article' : 'website',
			noIndex: page > 1,
			type,
			posts,
			thirdPartyFeedAdAfter,
			page,
			hasMore,
			total,
			structuredData: {
				'@context': 'https://schema.org',
				'@type': 'CollectionPage',
				name: title,
				description,
				url: `${appUrl}${pagePath}`,
				mainEntity: {
					'@type': 'ItemList',
					numberOfItems: posts.length,
					itemListElement: posts.map((post, index) => ({
						'@type': 'ListItem',
						position: (page - 1) * pageSize + index + 1,
						url: `${appUrl}/posts/${post._id}`,
						name: `${post.type === 'article' ? 'Article' : post.type === 'poll' ? 'Poll' : 'Post'} by ${post.author?.name || 'Crowdwide member'}`
					}))
				}
			}
		});
	} catch (error) {
		logger.error('Unable to load public posts', error);
		res.status(500).render('pages/not-found', { title: 'Public posts are temporarily unavailable' });
	}
};

// Which feed tab a request is for. `view` is the tab; the older
// `?feed=personalized` link still opens "My community".
function resolveFeedView(query = {}) {
	if (isFeedTab(query.view)) return query.view;
	return query.feed === 'personalized' ? 'my-community' : 'for-you';
}

function composeHybridSlots(nativePosts, externalFeedItems, externalShare) {
	const native = nativePosts.slice();
	const external = externalFeedItems.slice();
	const externalCount = Math.min(external.length, Math.floor(16 * (externalShare || 0)));
	const nativeTarget = Math.max(0, 16 - externalCount);
	const slots = [];
	let externalIndex = 0;
	let nativeIndex = 0;
	for (let slot = 0; slot < 16 && (externalIndex < externalCount || nativeIndex < native.length); slot += 1) {
		const shouldUseExternal = externalIndex < externalCount
			&& (nativeIndex >= nativeTarget || (slot + 1) * externalCount / 16 > externalIndex);
		if (shouldUseExternal) slots.push({ kind: 'external', item: external[externalIndex++] });
		else if (nativeIndex < native.length) slots.push({ kind: 'native', item: native[nativeIndex++] });
		else if (externalIndex < externalCount) slots.push({ kind: 'external', item: external[externalIndex++] });
	}
	return slots;
}

exports.dashboard = async (req, res) => {
	try {
		const user = await User.findById(req.session.user.id).lean();
		const securitySessionCount = !user.twoFactorEnabled && !user.twoFactorPromptDismissedAt
			? LoginSession.countDocuments({ user: user._id }).catch((error) => { logger.warn('Could not check device sessions for 2FA reminder', error); return 0; })
			: Promise.resolve(0);
		const activeTab = resolveFeedView(req.query);
		const followingIds = (user.following || []).map(String);
		const [feed, communities, joinedCommunityDocs, people, followedPeople, followerPeople, wordLimits, trendingDiscussions, draftPosts, deviceSessionCount] = await Promise.all([
			getFeedPage({ userId: user._id, view: activeTab, page: 1, user }),
			getRecommendedCommunities(user, { limit: 5, getInterestProfile }),
			Community.find({ $or: [{ members: user._id }, { owner: user._id }] }).sort({ name: 1 }).lean(),
			User.find({ _id: { $ne: user._id, $nin: [...(user.following || []), ...(user.blockedUsers || [])] }, isVerified: true }).sort({ createdAt: -1 }).limit(5).select('name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean(),
			User.find({ _id: { $in: user.following || [], $ne: user._id } }).sort({ createdAt: -1 }).limit(20).select('name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean(),
			User.find({ following: user._id }).sort({ createdAt: -1 }).limit(20).select('name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean(),
			getWordLimits(),
			(async () => {
				const [excludeCommunities, excludeAuthors] = await Promise.all([getRestrictedCommunityIds(user._id), getHiddenAuthorIds(user._id)]);
				return getTrendingDiscussions({ excludeCommunities, excludeAuthors: [...excludeAuthors, ...(user.blockedUsers || []), ...(user.mutedUsers || [])], hiddenPosts: user.hiddenPosts || [] });
			})().catch((error) => { logger.warn('Trending discussions could not be loaded', error); return []; }),
			Post.find({ author: user._id, status: 'draft' }).sort({ updatedAt: -1 }).limit(10).select('body type community poll updatedAt').lean(),
			securitySessionCount
		]);
		// These lookups do not depend on each other, so they run together instead of one after another.
		const awayFrom = req.session.awayFrom;
		delete req.session.awayFrom;
		const qotd = questionOfTheDay();
		const joinedCommunityDocIds = joinedCommunityDocs.map((community) => community._id);
		const [openSurveys, [awayInfo, qotdAnswers], availableQuests] = await Promise.all([
			(async () => {
				// "Help in surveys": live surveys this browser has not answered yet.
				try {
					const live = await Survey.find({ status: 'published' }).sort({ createdAt: -1 }).limit(20).select('title questions epoch').lean();
					return live
						.filter((survey) => !surveyService.hasAnswered(req, survey))
						.map((survey) => ({ _id: String(survey._id), title: survey.title, questionCount: (survey.questions || []).length }));
				} catch (error) {
					logger.error('Open surveys could not be loaded for the dashboard', error);
					return [];
				}
			})(),
			(async () => {
				// "Welcome back" summary after a day or more away, and today's Question of the Day answers.
				try {
					return await Promise.all([
						awayFrom ? awaySummary(user, awayFrom) : null,
						Post.countDocuments({ hashtags: QUESTION_TAG, status: 'published', createdAt: { $gte: startOfDay() } })
					]);
				} catch (error) {
					logger.error('Welcome-back summary could not be loaded', error);
					return [null, 0];
				}
			})(),
			joinedCommunityDocIds.length
				? Quest.find({ participants: user._id, community: { $in: joinedCommunityDocIds }, status: { $nin: ['ended', 'archived'] } }).select('title community status').populate('community', 'name').sort({ createdAt: -1 }).lean()
				: []
		]);
		const eventSpotlight = await require('../services/events').getSpotlightEvent();
		// External items occupy the same For you feed slots; native posts remain in
		// the ranking pool and fill every slot when the external pool is short.
		let hybridComposition = { externalShare: 0, internalShare: 1 };
		let externalFeedItems = [];
		if (activeTab === 'for-you') {
			try {
				[hybridComposition, externalFeedItems] = await Promise.all([
					getHybridComposition(),
					getExternalFeedItems({ limit: 24 })
				]);
			} catch (hybridError) {
				logger.warn('Hybrid feed content is temporarily unavailable; showing the Crowdwide feed.', hybridError);
			}
		}
		const hybridSlots = activeTab === 'for-you' ? composeHybridSlots(feed.posts, externalFeedItems, hybridComposition.externalShare) : feed.posts.map((item) => ({ kind: 'native', item }));
		const hybridHasMore = activeTab === 'for-you' && Math.floor(16 * hybridComposition.externalShare) > 0 && externalFeedItems.length > Math.floor(16 * hybridComposition.externalShare);
		// The event button: open the post writer with the admin's hashtags or starter text.
		const joinedEvent = eventSpotlight?.phase === 'live' && req.query.event === String(eventSpotlight._id) ? eventSpotlight : null;
		const thirdPartyFeedAdAfter = isAdFree(user) ? 0 : crypto.randomInt(18, 25);
		const composerCommunities = joinedCommunityDocs;
		const selectedQuest = availableQuests.find((quest) => String(quest._id) === String(req.query.quest || ''));
		const coAuthorSuggestions = Array.from(new Map([...followedPeople, ...followerPeople].map((person) => [String(person._id), person])).values());
		res.render('pages/dashboard', {
			showEarnTip: Boolean(user.createdAt) && Date.now() - new Date(user.createdAt).getTime() < 7 * 24 * 60 * 60 * 1000,
			title: 'Your Crowdwide',
			pagePath: '/dashboard',
			noIndex: true,
			showDeviceSecurityPrompt: deviceSessionCount > 2,
			feed: { ...feed, hasMore: feed.hasMore || hybridHasMore, activeTab, visiblePosts: feed.posts, visibleItems: hybridSlots },
			hybridComposition,
			thirdPartyFeedAdAfter,
			openSurveys,
			awayInfo,
			streakInfo: effectiveStreak(user.streak, new Date(), zoneOf(user)),
			// Things skipped or not done yet (profile, interests, 2FA for staff...), shown as a checklist card.
			setup: setupSummary(user, { facts: { posts: user.streak?.lastDay ? 1 : 0, comments: 0 } }),
			qotd,
			qotdAnswers,
			composerPrefill: joinedEvent ? joinedEvent.prefill : req.query.ask === 'qotd' ? answerPrefill(qotd) : '',
			composerEventId: joinedEvent ? String(joinedEvent._id) : '',
			eventSpotlight,
			communities,
			composerCommunities,
			availableQuests,
			selectedQuestId: selectedQuest ? String(selectedQuest._id) : '',
			selectedCommunityId: selectedQuest ? String(selectedQuest.community?._id) : '',
			people,
			trendingDiscussions,
			draftPosts,
			coAuthorSuggestions,
			communityCategories: COMMUNITY_CATEGORIES,
			joinedCommunities: (user.joinedCommunities || []).map(String),
			following: followingIds,
			wordLimits,
			// The sidebar avatar/name used to read only the session copy of the
			// user, which is only updated by the settings-save handler - any
			// other path that touches profilePicture would leave the sidebar
			// showing a stale (or missing) photo until the next login. Using
			// the record we already fetched for this request keeps it correct
			// no matter which code path last changed it.
			profileUser: user
		});
	} catch (error) {
		logger.error('Unable to load dashboard', error);
		res.status(500).render('pages/not-found', { title: 'Dashboard unavailable', noIndex: true });
	}
};

exports.activityRecap = async (req, res) => {
	try {
		const user = await User.findById(req.session.user.id).select('joinedCommunities').lean();
		const now = new Date();
		const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));
		const range = { $gte: start, $lte: now };
		const userId = user._id;
		const monthGroup = {
			_id: { $dateToString: { format: '%Y-%m', date: '$createdAt', timezone: 'UTC' } },
			count: { $sum: 1 }
		};
		const [postMonths, commentMonths, shareMonths, topPosts, topCommentRows, topicRows] = await Promise.all([
			Post.aggregate([{ $match: { author: userId, status: 'published', createdAt: range } }, { $group: monthGroup }]),
			Comment.aggregate([{ $match: { author: userId, createdAt: range } }, { $group: monthGroup }]),
			PostShare.aggregate([{ $match: { user: userId, createdAt: range } }, { $group: monthGroup }]),
			Post.aggregate([
				{ $match: { author: userId, status: 'published', createdAt: range } },
				{ $addFields: { recapEngagement: { $add: [
					{ $size: { $ifNull: ['$likes', []] } },
					{ $ifNull: ['$commentsCount', 0] },
					{ $ifNull: ['$sharesCount', 0] },
					{ $size: { $ifNull: ['$reactions.celebrate', []] } },
					{ $size: { $ifNull: ['$reactions.insightful', []] } },
					{ $size: { $ifNull: ['$reactions.support', []] } },
					{ $size: { $ifNull: ['$reactions.funny', []] } }
				] } } },
				{ $sort: { recapEngagement: -1, createdAt: -1 } },
				{ $limit: 1 },
				{ $project: { body: 1, type: 1, createdAt: 1, recapEngagement: 1 } }
			]),
			Comment.aggregate([
				{ $match: { author: userId, createdAt: range } },
				{ $lookup: { from: 'comments', localField: '_id', foreignField: 'parent', as: 'replies' } },
				{ $addFields: { recapInteractions: { $add: [
					{ $size: { $ifNull: ['$likes', []] } },
					{ $size: { $ifNull: ['$replies', []] } },
					{ $sum: { $map: { input: { $ifNull: ['$reactions', []] }, as: 'reaction', in: { $size: { $ifNull: ['$$reaction.users', []] } } } } },
					{ $cond: ['$heartedByAuthor', 1, 0] }
				] } } },
				{ $sort: { recapInteractions: -1, createdAt: -1 } },
				{ $limit: 1 },
				{ $project: { body: 1, post: 1, createdAt: 1, recapInteractions: 1 } }
			]),
			Post.aggregate([
				{ $match: { author: userId, status: 'published', createdAt: range } },
				{ $unwind: '$hashtags' },
				{ $group: { _id: { month: { $dateToString: { format: '%Y-%m', date: '$createdAt', timezone: 'UTC' } }, tag: '$hashtags' }, count: { $sum: 1 } } },
				{ $sort: { '_id.month': 1, count: -1, '_id.tag': 1 } }
			])
		]);
		const monthCounts = (rows) => new Map(rows.map((row) => [row._id, row.count]));
		const postsByMonth = monthCounts(postMonths);
		const commentsByMonth = monthCounts(commentMonths);
		const sharesByMonth = monthCounts(shareMonths);
		const topicsByMonth = new Map();
		topicRows.forEach((row) => {
			const topics = topicsByMonth.get(row._id.month) || [];
			if (topics.length < 3) topics.push({ tag: row._id.tag, posts: row.count });
			topicsByMonth.set(row._id.month, topics);
		});
		const months = [];
		for (let offset = 0; offset < 12; offset += 1) {
			const date = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + offset, 1));
			const key = date.toISOString().slice(0, 7);
			months.push({
				key,
				label: new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' }).format(date),
				fullLabel: new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date),
				posts: postsByMonth.get(key) || 0,
				comments: commentsByMonth.get(key) || 0,
				shares: sharesByMonth.get(key) || 0,
				topics: topicsByMonth.get(key) || []
			});
		}
		const periodFormat = new Intl.DateTimeFormat('en', { month: 'short', year: 'numeric', timeZone: 'UTC' });
		const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
		const totals = {
			posts: postMonths.reduce((sum, row) => sum + row.count, 0),
			comments: commentMonths.reduce((sum, row) => sum + row.count, 0),
			shares: shareMonths.reduce((sum, row) => sum + row.count, 0),
			communities: (user.joinedCommunities || []).length
		};
		const topCommentData = topCommentRows[0];
		const topComment = topCommentData ? await Comment.findById(topCommentData._id).select('body post createdAt').populate('post', 'body').lean() : null;
		res.render('pages/activity-recap', {
			title: 'Your activity recap',
			pagePath: '/recap',
			noIndex: true,
			recap: {
				periodLabel: `${periodFormat.format(start)} – ${periodFormat.format(periodEnd)}`,
				totals,
				months,
				topPost: topPosts[0] ? { ...topPosts[0], engagement: topPosts[0].recapEngagement } : null,
				topComment: topComment ? { ...topComment, interactions: topCommentData.recapInteractions } : null,
				topTopics: topicRows.reduce((topics, row) => {
					const existing = topics.find((topic) => topic.tag === row._id.tag);
					if (existing) existing.posts += row.count;
					else topics.push({ tag: row._id.tag, posts: row.count });
					return topics;
				}, []).sort((a, b) => b.posts - a.posts).slice(0, 6)
			}
		});
	} catch (error) {
		logger.error('Unable to load personal activity recap', error);
		res.status(500).render('pages/not-found', { title: 'Recap unavailable', noIndex: true });
	}
};

// Attempts currently being processed, per member. Stops a second copy of the same composer attempt from
// running at the same time as the first (the unique index on the post is the backstop across servers).
const postsInFlight = new Set();

const POST_STATUS_MESSAGES = {
	draft: 'Draft saved. It is visible only to you.',
	pending: 'Posted - this community reviews posts before they appear, so a moderator needs to approve it first.',
	scheduled: 'Your post is scheduled.'
};

// What the in-page composer needs after a post exists: its id, what happened to it, and (when it is visible
// in the feed) the finished card, so the temporary "Posting..." card can be swapped for the real one.
async function createdPostPayload(post, userId, res, extra = {}) {
	const payload = { ok: true, id: String(post._id), status: post.status, url: `/posts/${post._id}`, ...extra };
	if (POST_STATUS_MESSAGES[post.status]) payload.message = POST_STATUS_MESSAGES[post.status];
	if (post.status === 'scheduled' && post.scheduledAt) payload.scheduledAt = new Date(post.scheduledAt).toISOString();
	if (post.status === 'published') {
		try {
			const user = await User.findById(userId).select('bookmarks').lean();
			const [card] = await loadPagePosts([{ id: String(post._id) }], user || { _id: userId, bookmarks: [] });
			if (card) {
				payload.html = await new Promise((resolve, reject) => res.render('partials/post-cards-fragment', { posts: [card], csrfToken: res.locals.csrfToken }, (error, html) => (error ? reject(error) : resolve(html))));
			}
		} catch (error) {
			logger.warn('Could not render the new post card; the composer will link to the post instead', error);
		}
	}
	return payload;
}

exports.createPost = async (req, res) => {
	const backTo = '/dashboard';
	const wantsJson = req.get('X-Requested-With') === 'XMLHttpRequest';
	// A rejected post never leaves a half-made record behind: plain forms get a flash message on the way back,
	// the in-page composer gets a JSON error and keeps the person's text so they can fix it and try again.
	const fail = (message) => {
		if (wantsJson) return res.status(422).json({ ok: false, error: message });
		req.session.flash = { type: 'error', message };
		return res.redirect(backTo);
	};
	// A retry of the same composer attempt (double tap, timeout, flaky connection) must not create a second post.
	const rawRequestId = typeof req.body?.clientRequestId === 'string' ? req.body.clientRequestId.trim() : '';
	const clientRequestId = /^[A-Za-z0-9_-]{8,64}$/.test(rawRequestId) ? rawRequestId : '';
	const requestKey = clientRequestId ? `${req.session.user.id}:${clientRequestId}` : '';
	const replyForExisting = async (existing) => {
		if (!wantsJson) return res.redirect(backTo);
		return res.json(await createdPostPayload(existing, req.session.user.id, res, { duplicate: true }));
	};
	if (clientRequestId) {
		const existing = await Post.findOne({ author: req.session.user.id, clientRequestId }).lean();
		if (existing) return replyForExisting(existing);
		if (postsInFlight.has(requestKey)) {
			if (wantsJson) return res.status(409).json({ ok: false, inProgress: true, error: 'Your post is still being sent. Give it a moment, then try again.' });
			return res.redirect(backTo);
		}
		postsInFlight.add(requestKey);
	}
	try {
		return await createPostOnce();
	} finally {
		if (requestKey) postsInFlight.delete(requestKey);
	}

	async function createPostOnce() {
	const restriction = await checkPostingRestriction(req.session.user.id);
	if (restriction) {
		return fail(restriction);
	}
	const body = req.body.body?.trim();
	let eventForPost = null;
	if (req.body.eventId) {
		if (!/^[a-f0-9]{24}$/i.test(String(req.body.eventId))) return fail('That event is no longer available.');
		const eventId = String(req.body.eventId);
		if (!/^[a-f0-9]{24}$/i.test(eventId)) return fail('That event is no longer available.');
		eventForPost = await Event.findOne({ _id: { $eq: eventId }, published: true, startAt: { $lte: new Date() }, endAt: { $gt: new Date() } }).select('_id').lean();
		if (!eventForPost) return fail('That event has ended or is no longer accepting posts.');
	}
	const requestedType = req.body.type === 'poll' ? 'poll' : 'auto';
	const wordLimits = await getWordLimits();
	const wordCount = countWords(body);
	// Only Poll is a manual choice. Regular writing is classified by length.
	const type = requestedType === 'poll' ? 'poll' : (wordCount > wordLimits.post ? 'article' : 'post');
	const wordLimit = type === 'article' ? wordLimits.article : wordLimits.post;
	if (!body || wordCount > wordLimit) {
		const label = type === 'article' ? 'Articles' : type === 'poll' ? 'Polls' : 'Posts';
		return fail(label + ' are limited to ' + wordLimit + ' words.');
	}
	if (req.body.saveAsDraft !== 'on' && await isRepeatPost(Post, req.session.user.id, body)) {
		return fail("You've already posted this recently. Try adding something new.");
	}
	const pollQuestion = req.body.pollQuestion?.trim();
	const pollOptions = (Array.isArray(req.body.pollOptions) ? req.body.pollOptions : [req.body.pollOptions])
		.map((option) => option?.trim()).filter(Boolean).filter((option, index, options) => options.indexOf(option) === index).slice(0, 4);
	if (type === 'poll' && (!pollQuestion || pollOptions.length < 2)) {
		return fail('Polls are available on posts and need at least two options.');
	}
	let status = 'published';
	let scheduledAt;
	let quest = null;
	let communityId = req.body.community || '';
	if (req.body.quest) {
		if (typeof req.body.quest !== 'string' || !/^[a-f\d]{24}$/i.test(req.body.quest)) {
			return fail('Choose a valid active quest.');
		}
		quest = await Quest.findOne({ _id: req.body.quest, status: { $nin: ['ended', 'archived'] } }).select('title community participants');
		if (!quest || (communityId && String(communityId) !== String(quest.community))) {
			return fail('Choose an active quest from the selected community.');
		}
		if (!quest.participants.some((id) => String(id) === String(req.session.user.id))) {
			return fail('Join the quest before posting for it.');
		}
		communityId = String(quest.community);
	}
	if (communityId) {
		const community = await Community.findById(communityId).select('members bannedWords owner moderators requireApproval');
		if (!community || (String(community.owner) !== String(req.session.user.id) && !community.members.some((id) => String(id) === String(req.session.user.id)))) {
			return fail('Join that community before posting there.');
		}
		const bodyLower = body.toLowerCase();
		if ((community.bannedWords || []).some((word) => word && bodyLower.includes(word))) {
			return fail('That post contains a word this community has blocked.');
		}
		const isStaff = String(community.owner) === String(req.session.user.id) || community.moderators.some((id) => String(id) === String(req.session.user.id));
		if (community.requireApproval && !isStaff) status = 'pending';
	}
	if (req.body.scheduledAt && req.body.saveAsDraft !== 'on') {
		scheduledAt = new Date(req.body.scheduledAt);
		if (Number.isNaN(scheduledAt.getTime()) || scheduledAt <= new Date()) {
			return fail('Choose a future time to schedule this post.');
		}
		if (status === 'pending') {
			return fail('Scheduled posts cannot wait for community approval. Publish it after approval instead.');
		}
		status = 'scheduled';
	}
	let pollEndsAt;
	if (type === 'poll' && req.body.pollEndsAt && req.body.saveAsDraft !== 'on') {
		pollEndsAt = new Date(req.body.pollEndsAt);
		const pollStartAt = scheduledAt || new Date();
		if (Number.isNaN(pollEndsAt.getTime()) || pollEndsAt <= pollStartAt) {
			return fail(scheduledAt
				? 'Choose a poll closing time after the scheduled publication time.'
				: 'Choose a future time to close this poll.');
		}
	}
	const media = [];
	for (const [fileIndex, file] of (req.files || []).entries()) {
		const stored = await uploadBuffer(file.buffer, file.originalname, file.mimetype, { kind: file.mediaKind, owner: req.session.user.id });
		const item = { url: mediaUrl(stored), storageKey: stored.id, kind: file.mediaKind, ...mediaDetailsFor(req.body, fileIndex) };
		if (file.mediaKind === 'image') {
			const thumbnail = await createImageThumbnail(file.buffer);
			const thumbnailFile = await uploadBuffer(thumbnail, `${file.originalname}.thumb.webp`, 'image/webp', { kind: 'thumbnail', parent: stored.id, owner: req.session.user.id });
			item.thumbnailUrl = mediaUrl(thumbnailFile);
			const size = await getImageSize(file.buffer);
			if (size) Object.assign(item, size);
		}
		media.push(item);
	}
	const coAuthorIds = Array.isArray(req.body.coAuthors) ? req.body.coAuthors : [req.body.coAuthors].filter(Boolean);
	const validCoAuthors = [...new Set(coAuthorIds.map((value) => String(value)).filter((value) => /^[a-f0-9]{24}$/i.test(value) && value !== String(req.session.user.id)))].slice(0, 5);
	const coAuthorDocs = validCoAuthors.length ? await User.find({ _id: { $in: validCoAuthors } }).select('_id').lean() : [];
	const coAuthorList = coAuthorDocs.map((userDoc) => userDoc._id);
	const isDraft = req.body.saveAsDraft === 'on';
	let createdPost;
	try {
		createdPost = await Post.create({ clientRequestId: clientRequestId || undefined, author: req.session.user.id, coAuthors: coAuthorList, body, contentWarning: req.body.contentWarning?.trim().slice(0, 120) || '', type, community: communityId || undefined, quest: quest?._id, questTitle: quest?.title || '', event: eventForPost?._id, media, hashtags: extractHashtags(body), poll: type === 'poll' ? { question: pollQuestion, endsAt: isDraft ? undefined : pollEndsAt, options: pollOptions.map((label) => ({ label, votes: [] })) } : undefined, status: isDraft ? 'draft' : status, scheduledAt: isDraft ? undefined : scheduledAt });
	} catch (error) {
		// Two copies of the same attempt reached the database at once (another server, a very fast double tap):
		// the unique (author, clientRequestId) index let only one through, so hand back that one.
		if (error?.code === 11000 && clientRequestId) {
			const existing = await Post.findOne({ author: req.session.user.id, clientRequestId }).lean();
			if (existing) return replyForExisting(existing);
		}
		throw error;
	}
	let firstPostPublished = false;
	if (!isDraft && status === 'published') {
		try {
			const firstPost = await User.updateOne(
				{ _id: req.session.user.id, firstPostPublishedAt: { $exists: false } },
				{ $set: { firstPostPublishedAt: new Date() } }
			);
			if (firstPost.modifiedCount === 1) {
				const earlierPublishedPost = await Post.exists({
					author: req.session.user.id,
					status: 'published',
					_id: { $lt: createdPost._id }
				});
				firstPostPublished = !earlierPublishedPost;
			}
			if (firstPostPublished && !wantsJson) queueAnalyticsEvent(req, 'first_post_published');
		} catch (error) {
			logger.warn('Could not record first-post analytics marker', error);
		}
		rewardWavesForAction({ userId: req.session.user.id, action: 'post', referenceType: 'post', referenceId: createdPost._id })
			.catch((error) => logger.error('Could not award Waves for published post', error));
	}
	if (!isDraft && status === 'published') recordContribution(req.session.user.id, { kind: 'post', hashtags: createdPost.hashtags });
	refreshPersonalization(req.session.user.id); // so the new post shows up, and shapes "for you", on the very next feed load
	if (!isDraft) await notifyMentionedUsers(body, req.session.user.id, createdPost._id, createdPost.community);
	if (!isDraft && !media.length) {
		// Fire-and-forget: unfurling a link must never delay or block the
		// response to the person posting, so this is deliberately not awaited.
		const firstUrl = extractFirstUrl(body);
		if (firstUrl) {
			fetchLinkPreview(firstUrl)
				.then((preview) => preview && Post.findByIdAndUpdate(createdPost._id, { linkPreview: preview }))
				.catch((error) => logger.error('Link preview update failed', error));
		}
	}
	if (wantsJson) return res.json(await createdPostPayload(createdPost.toObject(), req.session.user.id, res, { firstPostPublished }));
	if (isDraft) {
		req.session.flash = { type: 'success', message: 'Draft saved. It is visible only to you.' };
	} else if (status === 'scheduled') {
		req.session.flash = { type: 'success', message: `Scheduled for ${scheduledAt.toLocaleString()}.` };
	} else if (status === 'pending') {
		req.session.flash = { type: 'success', message: 'Posted - this community reviews posts before they appear, so a moderator needs to approve it first.' };
	}
	return res.redirect(backTo);
	}
};

exports.signedUpload = async (req, res) => {
	const allowed = ['image/', 'video/', 'audio/'];
	const kind = req.query.kind;
	const contentType = req.query.contentType || '';
	if (!allowed.some((prefix) => contentType.startsWith(prefix)) || !['image', 'video', 'audio'].includes(kind)) return res.status(400).json({ error: 'Unsupported media type.' });
	const result = await createSignedUpload({ userId: req.session.user.id, kind, contentType });
	if (!result.configured) return res.status(503).json({ error: 'Google Cloud Storage is not configured.' });
	res.json(result);
};

exports.health = (req, res) => {
	const databaseReady = User.db.readyState === 1;
	res.status(databaseReady ? 200 : 503).json({
		status: databaseReady ? 'ok' : 'degraded',
		service: 'crowdwide',
		database: databaseReady ? 'ready' : 'unavailable',
		timestamp: new Date().toISOString()
	});
};

exports.apiPosts = async (req, res) => {
	try {
		const parsedLimit = Number.parseInt(req.query.limit, 10);
		const limit = Math.min(Math.max(Number.isNaN(parsedLimit) ? 20 : parsedLimit, 1), 50);
		const typeFilter = ['post', 'article', 'poll'].includes(req.query.type) ? req.query.type : '';
		const communityFilter = /^[a-f\d]{24}$/i.test(req.query.community || '') ? String(req.query.community) : '';
		const beforeFilter = req.query.before && !Number.isNaN(new Date(req.query.before).getTime()) ? new Date(req.query.before) : null;
		// This endpoint has no auth (it's a public, CORS-open API), so every
		// private community is off-limits here regardless of who's asking -
		// there is no "viewer" to check membership for.
		const restrictedCommunityIds = await getRestrictedCommunityIds(null);
		if (communityFilter && restrictedCommunityIds.some((id) => String(id) === communityFilter)) {
			return res.json({ data: [], nextCursor: null });
		}
		// Keep user-provided filters out of the Mongo query. Apply the validated
		// filters to the bounded public result set below instead.
		const hiddenAuthorIds = await getHiddenAuthorIds(null);
		const candidates = await Post.find({
			status: 'published',
			community: { $nin: restrictedCommunityIds },
			author: { $nin: hiddenAuthorIds }
		}).sort({ createdAt: -1 }).limit(Math.min(limit * 10, 500))
			.populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt')
			.populate('community', 'name slug').lean();
		const posts = candidates.filter((post) =>
			(!typeFilter || post.type === typeFilter) &&
			(!communityFilter || String(post.community?._id || post.community) === communityFilter) &&
			(!beforeFilter || new Date(post.createdAt) < beforeFilter)
		).slice(0, limit);
		const baseUrl = process.env.APP_URL || 'http://localhost:3000';
		res.set('Access-Control-Allow-Origin', '*');
		res.json({ data: posts.map((post) => ({
			id: post._id,
			url: `${baseUrl}/posts/${post._id}`,
			body: post.body,
			type: post.type,
			author: post.author,
			community: post.community,
			hashtags: post.hashtags || [],
			media: post.media || [],
			createdAt: post.createdAt
		})), nextCursor: posts.length === limit ? posts[posts.length - 1].createdAt : null });
	} catch (error) {
		logger.error('apiPosts failed', error);
		res.status(500).json({ error: 'Internal server error.' });
	}
};

exports.media = (req, res) => streamFile(Number(req.params.cluster), req.params.id, req, res);

exports.mediaStatus = async (req, res) => res.json({ clusters: await clusterStatus() });

exports.createCommunity = async (req, res) => {
	const name = req.body.name?.trim();
	const category = normalizeCommunityCategory(req.body.category || 'general');
	if (!name || !category) {
		req.session.flash = { type: 'error', message: !name ? 'Give your community a name.' : 'Choose a category from the list.' };
		return res.redirect('/communities/mine');
	}
	const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
	const community = await Community.create({ owner: req.session.user.id, name, slug, category, isPrivate: req.body.isPrivate === 'on', hashtags: parseHashtagList(req.body.hashtags), description: req.body.description?.trim() || `A new Crowdwide community for ${name}.`, members: [req.session.user.id], memberRoles: [{ user: req.session.user.id, role: 'member' }], membersCount: 1 });
	rewardWavesForAction({ userId: req.session.user.id, action: 'communityCreate', referenceType: 'community', referenceId: community._id })
		.catch((error) => logger.error('Could not award Waves for creating a community', error));
	res.redirect('/dashboard');
};

exports.presenceStatus = async (req, res) => {
	try {
		if (!/^[a-f\d]{24}$/i.test(String(req.params.id || ''))) return res.status(404).json({ online: false });
		const online = await LoginSession.exists({ user: req.params.id, lastSeenAt: { $gte: new Date(Date.now() - 90 * 1000) } });
		return res.json({ online: Boolean(online) });
	} catch (error) {
		logger.warn('Presence status lookup failed', error);
		return res.status(503).json({ online: false });
	}
};

exports.presenceHeartbeat = async (req, res) => {
	try {
		await LoginSession.updateOne({ sessionId: req.sessionID, user: req.session.user.id }, { $set: { lastSeenAt: new Date() } }, { upsert: true });
		return res.json({ ok: true, at: Date.now() });
	} catch (error) {
		logger.warn('Presence heartbeat failed', error);
		return res.status(503).json({ ok: false });
	}
};

const PROFILE_PAGE_SIZE = 20;

exports.profile = async (req, res) => {
	const profileUser = await User.findById(req.params.id).select('name email bio hashtags links username profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt equippedBannerCosmetic equippedBannerCosmeticExpiresAt bannerImage privacy followRequests createdAt isVerified following profileViews wavesBalance streak badges timezone').lean();
	if (!profileUser) return res.status(404).render('pages/not-found', { title: 'Profile not found' });
	const bioMentionHandles = [...new Set((String(profileUser.bio || '').match(/@[A-Za-z0-9._-]{3,24}/g) || []).map((mention) => mention.slice(1).toLowerCase()))];
	const now = new Date();
	const viewerId = req.session.user.id;
	const isSelf = String(profileUser._id) === String(viewerId);
	const presenceCutoff = new Date(now.getTime() - 90 * 1000);
	// Independent profile prerequisites used to form a waterfall before the
	// main page queries. Resolve them together so database latency is paid once.
	const [bioMentionUsers, isOnline, inventory, viewerAccess, restrictedCommunityIds, updatedProfile] = await Promise.all([
		bioMentionHandles.length
			? User.find({ username: { $in: bioMentionHandles } }).select('_id username').lean()
			: Promise.resolve([]),
		LoginSession.exists({ user: profileUser._id, lastSeenAt: { $gte: presenceCutoff } }),
		isSelf ? User.findById(profileUser._id).select('ownedCosmetics').lean() : Promise.resolve(null),
		isSelf ? Promise.resolve(null) : User.findById(viewerId).select('following role').lean(),
		getRestrictedCommunityIds(viewerId),
		!isSelf && require('../utils/viewDedupe').shouldCount('profile', String(profileUser._id), req)
			? User.findByIdAndUpdate(profileUser._id, { $inc: { profileViews: 1 } }, { new: true }).select('profileViews').lean()
			: Promise.resolve(null)
	]);
	const bioMentionProfiles = Object.fromEntries(bioMentionUsers.map((person) => [person.username, String(person._id)]));
	if (profileUser.equippedAvatarCosmeticExpiresAt && new Date(profileUser.equippedAvatarCosmeticExpiresAt) <= now) { profileUser.equippedAvatarCosmetic = ''; profileUser.equippedAvatarCosmeticExpiresAt = null; }
	if (profileUser.equippedBannerCosmeticExpiresAt && new Date(profileUser.equippedBannerCosmeticExpiresAt) <= now) { profileUser.equippedBannerCosmetic = ''; profileUser.equippedBannerCosmeticExpiresAt = null; }
	profileUser.isOnline = Boolean(isOnline);
	if (updatedProfile) profileUser.profileViews = updatedProfile.profileViews;
	const activeCosmetics = (inventory?.ownedCosmetics || []).filter((entry) => (!entry.expiresAt || new Date(entry.expiresAt) > now) && require('../services/cosmeticsCatalog').some((item) => item.id === entry.cosmeticId));
	const locked = !canSeeProfileDetails({ profileUser, viewerId, viewerFollowing: viewerAccess?.following || [], viewerRole: viewerAccess?.role });
	let tab = ['posts', 'activity', 'likes', 'comments', 'saved', 'stats'].includes(req.query.tab) ? req.query.tab : 'posts';
	if (!isSelf && (tab === 'saved' || tab === 'stats')) tab = 'posts';
	if (locked) tab = 'posts';
	const postFilter = isSelf ? { author: profileUser._id } : { author: profileUser._id, status: 'published', community: { $nin: restrictedCommunityIds } };
	const publishedFilter = { author: profileUser._id, status: 'published', community: { $nin: restrictedCommunityIds } };
	const none = Promise.resolve([]);
	const [posts, followersCount, viewer, postCount, likedPosts, comments, engagementAgg, memberCommunities, wonQuests, listPostsTotal, listLikesTotal] = await Promise.all([
		locked ? none : Post.find(postFilter).sort({ createdAt: -1, _id: -1 }).limit(PROFILE_PAGE_SIZE).populate('community', 'name slug').lean(),
		User.countDocuments({ following: profileUser._id }),
		User.findById(viewerId).select('following bookmarks postCollections blockedUsers mutedUsers').lean(),
		Post.countDocuments(publishedFilter),
		locked ? none : Post.find({ likes: profileUser._id, status: 'published', community: { $nin: restrictedCommunityIds } }).sort({ updatedAt: -1, _id: -1 }).limit(PROFILE_PAGE_SIZE).populate('community', 'name slug').lean(),
		locked ? none : Comment.find({ author: profileUser._id }).sort({ createdAt: -1 }).limit(30).populate({ path: 'post', select: 'body author createdAt community', populate: { path: 'author', select: 'name' } }).lean(),
		locked ? none : Post.aggregate([
			{ $match: publishedFilter },
			{ $group: { _id: null, totalLikes: { $sum: { $size: { $ifNull: ['$likes', []] } } }, totalComments: { $sum: '$commentsCount' }, totalViews: { $sum: '$viewsCount' }, totalShares: { $sum: '$sharesCount' } } }
		]),
		locked ? none : Community.find({ _id: { $nin: restrictedCommunityIds }, $or: [{ members: profileUser._id }, { owner: profileUser._id }] }).select('name slug owner').sort({ name: 1 }).limit(60).lean(),
		locked ? none : Quest.find({ winner: profileUser._id, status: 'ended' }).sort({ endedAt: -1, updatedAt: -1 }).limit(20).populate('community', 'name slug').lean(),
		locked ? 0 : Post.countDocuments(postFilter),
		locked ? 0 : Post.countDocuments({ likes: profileUser._id, status: 'published', community: { $nin: restrictedCommunityIds } })
	]);
	const questAchievements = wonQuests.filter((quest) => quest.community && !restrictedCommunityIds.some((id) => String(id) === String(quest.community._id)));
	const profileStats = engagementAgg[0] || { totalLikes: 0, totalComments: 0, totalViews: 0, totalShares: 0 };
	// Comment.find can't filter by its parent post's community in the query
	// itself (no community field on Comment), so this is filtered in code:
	// a comment on a private-community post the viewer can't see would
	// otherwise leak that post's body via the profile's Comments tab.
	const visibleComments = comments.filter((comment) => !comment.post?.community || !restrictedCommunityIds.some((id) => String(id) === String(comment.post.community)));
	const populatedPosts = (await Post.populate(posts, { path: 'author', select: 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt' }));
	const populatedLikes = (await Post.populate(likedPosts, { path: 'author', select: 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt' }));
	const bookmarked = (viewer?.bookmarks || []).map(String);
	const posts_ = await attachPollVoters(await attachReplyPostCounts(populatedPosts.map((post) => ({ ...post, liked: (post.likes || []).some((id) => String(id) === String(viewerId)), bookmarked: bookmarked.includes(String(post._id)) }))), viewerId);
	const visibleLikes = await attachPollVoters(populatedLikes, viewerId);
	let savedPosts = [];
	if (isSelf && bookmarked.length) {
		savedPosts = await Post.find({ _id: { $in: bookmarked }, status: 'published' }).sort({ createdAt: -1 }).populate('community', 'name slug').lean();
		savedPosts = await Post.populate(savedPosts, { path: 'author', select: 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt' });
		savedPosts = savedPosts.map((post) => ({
			...post,
			bookmarked: true,
			collectionIds: (viewer?.postCollections || [])
				.filter((collection) => (collection.postIds || []).some((id) => String(id) === String(post._id)))
				.map((collection) => String(collection._id))
		}));
		savedPosts = await attachPollVoters(await attachReplyPostCounts(savedPosts), viewerId);
	}

	let activity = [];
	if (isSelf) {
		const myComments = await Comment.find({ author: profileUser._id }).sort({ createdAt: -1 }).limit(6).populate('post', 'body author').lean();
		activity = [
			...populatedLikes.slice(0, 6).map((post) => ({ kind: 'like', post, at: post.updatedAt })),
			...myComments.filter((comment) => comment.post).map((comment) => ({ kind: 'comment', comment, at: comment.createdAt }))
		].sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 6);
	}

	let statsDetail = null;
	if (isSelf && tab === 'stats') {
		const sixMonthsAgo = new Date();
		sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 5);
		sixMonthsAgo.setDate(1);
		sixMonthsAgo.setHours(0, 0, 0, 0);
		const [topPosts, byType, byMonth] = await Promise.all([
			Post.aggregate([
				{ $match: publishedFilter },
				{ $addFields: { likeCount: { $size: { $ifNull: ['$likes', []] } } } },
				{ $sort: { likeCount: -1, createdAt: -1 } },
				{ $limit: 5 },
				{ $project: { body: 1, likeCount: 1, commentsCount: 1, viewsCount: 1, sharesCount: 1, createdAt: 1 } }
			]),
			Post.aggregate([{ $match: publishedFilter }, { $group: { _id: '$type', count: { $sum: 1 } } }]),
			Post.aggregate([
				{ $match: { ...publishedFilter, createdAt: { $gte: sixMonthsAgo } } },
				{ $group: { _id: { y: { $year: '$createdAt' }, m: { $month: '$createdAt' } }, count: { $sum: 1 } } }
			])
		]);
		const months = [];
		for (let i = 5; i >= 0; i -= 1) {
			const d = new Date(sixMonthsAgo);
			d.setMonth(d.getMonth() + (5 - i));
			const match = byMonth.find((row) => row._id.y === d.getFullYear() && row._id.m === d.getMonth() + 1);
			months.push({ label: d.toLocaleDateString(undefined, { month: 'short' }), count: match ? match.count : 0 });
		}
		const typeCounts = { post: 0, article: 0, poll: 0 };
		byType.forEach((row) => { if (row._id in typeCounts) typeCounts[row._id] = row.count; });
		statsDetail = {
			topPosts,
			months,
			typeCounts,
			avgLikes: postCount ? Math.round((profileStats.totalLikes / postCount) * 10) / 10 : 0
		};
	}

	const appUrl = String(res.locals.appUrl || process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
	const profileUrl = `${appUrl}/u/${profileUser._id}`;
	res.render('pages/profile', {
		title: `${profileUser.name} on Crowdwide`,
		description: profileUser.bio || `See ${profileUser.name}'s public posts and activity on Crowdwide.`,
		pagePath: `/u/${profileUser._id}`,
		canonicalUrl: profileUrl,
		noIndex: profileUser.privacy !== 'public',
		structuredData: profileUser.privacy === 'public' ? {
			'@context': 'https://schema.org',
			'@type': 'Person',
			name: profileUser.name,
			url: profileUrl,
			description: profileUser.bio || undefined,
			...(profileUser.profilePicture ? { image: profileUser.profilePicture.startsWith('http') ? profileUser.profilePicture : `${appUrl}${profileUser.profilePicture}` } : {})
		} : undefined,
		profileUser: { ...profileUser, followRequests: undefined },
		bioMentionProfiles,
		cosmeticCatalog: require('../services/cosmeticsCatalog'),
		activeCosmetics,
		streakInfo: effectiveStreak(profileUser.streak, new Date(), zoneOf(profileUser)),
		// Everyone sees the badges earned; the owner also sees what is still to earn.
		badgeList: (() => {
			const earned = new Map((profileUser.badges || []).map((badge) => [badge.key, badge.earnedAt]));
			return BADGES.map((badge) => ({ ...badge, earned: earned.has(badge.key), earnedAt: earned.get(badge.key) })).filter((badge) => isSelf || badge.earned);
		})(),
		posts: posts_,
		profileTab: tab,
		profileLikes: visibleLikes,
		profileComments: visibleComments,
		savedPosts,
		postCollections: viewer?.postCollections || [],
		statsDetail,
		postCount,
		listTotals: { posts: listPostsTotal, likes: listLikesTotal, pageSize: PROFILE_PAGE_SIZE },
		followersCount,
		followingCount: (profileUser.following || []).length,
		profileStats,
		wavesBalance: Number(profileUser.wavesBalance || 0),
		memberCommunities: memberCommunities.map((community) => ({ ...community, isOwner: String(community.owner) === String(profileUser._id) })),
		questAchievements,
		isSelf,
		locked,
		isRequested: hasPendingFollowRequest(profileUser, viewerId),
		isFollowing: !isSelf && (viewer?.following || []).some((id) => String(id) === String(profileUser._id)),
		isFollowingBack: !isSelf && (profileUser.following || []).some((id) => String(id) === String(viewerId)),
		isBlocked: !isSelf && (viewer?.blockedUsers || []).some((id) => String(id) === String(profileUser._id)),
		isMuted: !isSelf && (viewer?.mutedUsers || []).some((id) => String(id) === String(profileUser._id)),
		activity
	});
};

// "Load more" for the profile's Posts and Likes lists (the first page is rendered by `profile`).
exports.profileMorePosts = async (req, res) => {
	try {
		const profileUser = await User.findById(req.params.id).select('privacy followRequests following').lean();
		if (!profileUser) return res.status(404).json({ error: 'Profile not found.' });
		const viewerId = req.session.user.id;
		const isSelf = String(profileUser._id) === String(viewerId);
		const viewerAccess = isSelf ? null : await User.findById(viewerId).select('following role').lean();
		if (!canSeeProfileDetails({ profileUser, viewerId, viewerFollowing: viewerAccess?.following || [], viewerRole: viewerAccess?.role })) return res.json({ html: '', done: true });
		const tab = req.query.tab === 'likes' ? 'likes' : 'posts';
		const page = Math.min(Math.max(Number.parseInt(req.query.page, 10) || 2, 2), 500);
		const restrictedCommunityIds = await getRestrictedCommunityIds(viewerId);
		const filter = tab === 'likes'
			? { likes: profileUser._id, status: 'published', community: { $nin: restrictedCommunityIds } }
			: (isSelf ? { author: profileUser._id } : { author: profileUser._id, status: 'published', community: { $nin: restrictedCommunityIds } });
		const [rows, total, viewer] = await Promise.all([
			Post.find(filter).sort(tab === 'likes' ? { updatedAt: -1, _id: -1 } : { createdAt: -1, _id: -1 }).skip((page - 1) * PROFILE_PAGE_SIZE).limit(PROFILE_PAGE_SIZE).populate('community', 'name slug').populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean(),
			Post.countDocuments(filter),
			User.findById(viewerId).select('bookmarks').lean()
		]);
		const bookmarked = (viewer?.bookmarks || []).map(String);
		const posts = await attachPollVoters(await attachReplyPostCounts(rows.map((post) => ({ ...post, liked: (post.likes || []).some((id) => String(id) === String(viewerId)), bookmarked: bookmarked.includes(String(post._id)) }))), viewerId);
		res.render('partials/post-cards-fragment', { posts, csrfToken: res.locals.csrfToken, hideSource: true }, (error, html) => {
			if (error) return res.status(500).json({ error: 'Could not load more posts.' });
			return res.json({ html, page, total, done: page * PROFILE_PAGE_SIZE >= total || !posts.length });
		});
	} catch (error) {
		logger.error('Unable to load more profile posts', error);
		res.status(500).json({ error: 'Could not load more posts.' });
	}
};

exports.search = async (req, res) => {
	if (!req.session?.user?.id) return exports.publicSearch(req, res);
	const q = (req.query.q || '').trim();
	const meilisearchEnabled = Boolean(String(process.env.MEILISEARCH_URL || '').trim());
	const [trendingHashtags, communityOptions, viewer, popularSearches] = await Promise.all([
		getTrendingHashtags(12),
		Community.find().sort({ name: 1 }).select('name _id').lean(),
		User.findById(req.session.user.id).select('blockedUsers mutedUsers searchHistory followedTopics').lean(),
		getPopularSearches({ limit: 8 })
	]);
	const recentSearches = (viewer?.searchHistory || []).slice(0, 8);
	const filters = {
		type: ['post', 'article', 'poll'].includes(req.query.type) ? req.query.type : '',
		community: /^[a-f\d]{24}$/i.test(req.query.community || '') ? req.query.community : '',
		media: req.query.media === 'with-media' ? 'with-media' : '',
		unanswered: req.query.unanswered === 'true',
		sort: ['relevance', 'newest', 'oldest', 'popular'].includes(req.query.sort) ? req.query.sort : meilisearchEnabled ? 'relevance' : 'newest',
		from: req.query.from || '',
		to: req.query.to || ''
	};
	const followedTopics = (viewer?.followedTopics || []).map((topic) => String(topic).toLowerCase());
	if (!q) return res.render('pages/search', { title: 'Search Crowdwide', pagePath: '/search', noIndex: true, query: '', users: [], communities: [], posts: [], hashtag: null, trendingHashtags, popularSearches, recentSearches, communityOptions, filters, meilisearchEnabled, followedTopics });
	const tag = q.startsWith('#') ? q.slice(1).toLowerCase().replace(/[^a-z0-9_]/g, '') : null;
	// "@name" is what mention links produce: match that person's handle (the
	// part of their email before the @) as well as their display name.
	const handle = q.startsWith('@') ? q.slice(1).toLowerCase().replace(/[^a-z0-9._-]/g, '') : null;
	const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const safe = escapeRegex(q);
	const regex = new RegExp(safe, 'i');
	if (q.length <= 200) {
		await User.findByIdAndUpdate(req.session.user.id, { $pull: { searchHistory: { query: { $regex: `^${safe}$`, $options: 'i' } } } });
		await User.findByIdAndUpdate(req.session.user.id, { $push: { searchHistory: { $each: [{ query: q, searchedAt: new Date() }], $position: 0, $slice: 20 } } });
	}
	const restrictedCommunityIds = await getRestrictedCommunityIds(req.session.user.id);
	const excludedAuthors = [...(viewer?.blockedUsers || []), ...(viewer?.mutedUsers || []), ...(await getHiddenAuthorIds(req.session.user.id))];
	const postFilter = { status: 'published', author: { $nin: excludedAuthors }, community: { $nin: restrictedCommunityIds }, ...(tag ? { hashtags: tag } : {}) };
	if (filters.type) postFilter.type = filters.type;
	if (filters.community) postFilter.community = filters.community;
	if (filters.media) postFilter.media = { $exists: true, $ne: [] };
	if (filters.unanswered) postFilter.commentsCount = 0;
	const createdAt = {};
	if (/^\d{4}-\d{2}-\d{2}$/.test(filters.from)) createdAt.$gte = new Date(`${filters.from}T00:00:00.000Z`);
	if (/^\d{4}-\d{2}-\d{2}$/.test(filters.to)) createdAt.$lte = new Date(`${filters.to}T23:59:59.999Z`);
	if (Object.keys(createdAt).length) postFilter.createdAt = createdAt;
	const postSort = filters.sort === 'oldest' ? { createdAt: 1 } : filters.sort === 'popular' ? { likes: -1, commentsCount: -1, createdAt: -1 } : { createdAt: -1 };
	const userMatch = tag
		? { hashtags: tag }
		: handle
			? { $or: [{ email: new RegExp(`^${escapeRegex(handle)}@`, 'i') }, { name: regex }] }
			: { $or: [{ name: regex }, { bio: regex }, { hashtags: q.toLowerCase() }] };
	const indexedPostIds = await searchPublishedPosts({
		query: tag ? '' : q,
		filters: {
			...filters,
			tag,
			from: createdAt.$gte,
			to: createdAt.$lte,
			blockedAuthors: viewer?.blockedUsers || [],
			mutedAuthors: viewer?.mutedUsers || [],
			restrictedCommunities: restrictedCommunityIds
		}
	});
	if (indexedPostIds === null && filters.sort === 'relevance') filters.sort = 'newest';
	const postQuery = Post.find({
		...postFilter,
		...(indexedPostIds === null ? (tag ? {} : { body: regex }) : { _id: { $in: indexedPostIds } })
	});
	if (indexedPostIds === null) postQuery.sort(postSort).limit(20);
	else postQuery.select('body author community likes commentsCount viewsCount createdAt').limit(1000);
	const [users, communities, posts] = await Promise.all([
		User.find({ isVerified: true, _id: { $nin: [...(viewer?.blockedUsers || []), ...(viewer?.mutedUsers || [])] }, ...userMatch }).limit(10).select('name bio hashtags profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean(),
		Community.find({ ...(tag ? { hashtags: tag } : { $or: [{ name: regex }, { description: regex }, { hashtags: q.toLowerCase() }] }) }).limit(10).lean(),
		postQuery.populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').populate('community', 'name slug').lean()
	]);
	if (indexedPostIds !== null) {
		const rank = new Map(indexedPostIds.map((id, index) => [id, index]));
		posts.sort((a, b) => (rank.get(String(a._id)) ?? Infinity) - (rank.get(String(b._id)) ?? Infinity));
		posts.splice(20);
	}
	const visiblePosts = await attachPollVoters(posts, req.session.user.id);
	// Feeds "Popular searches" for everyone. Never awaited: it must not slow
	// the results page down or break it.
	recordSearch({ userId: req.session.user.id, query: q, hits: users.length + communities.length + posts.length });
	res.render('pages/search', { title: `“${q}” on Crowdwide`, pagePath: '/search', noIndex: true, query: q, users, communities, posts: visiblePosts, hashtag: tag, trendingHashtags, popularSearches, recentSearches, communityOptions, filters, meilisearchEnabled, followedTopics });
};

exports.publicSearch = async (req, res) => {
	const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : '';
	const shared = {
		query: q,
		users: [],
		communities: [],
		posts: [],
		hashtag: null,
		trendingHashtags: [],
		popularSearches: [],
		recentSearches: [],
		communityOptions: [],
		filters: { type: '', community: '', media: '', unanswered: false, sort: 'newest', from: '', to: '' },
		meilisearchEnabled: false,
		followedTopics: []
	};
	if (!q) {
		const [trendingHashtags, popularSearches] = await Promise.all([
			getTrendingHashtags(12),
			getPopularSearches({ limit: 8 })
		]);
		return res.render('pages/search', {
			...shared,
			trendingHashtags,
			popularSearches,
			title: 'Search people, posts, and communities',
			description: 'Discover public people, posts, and communities on Crowdwide.',
			pagePath: '/search',
			noIndex: true
		});
	}

	const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const safe = escapeRegex(q);
	const regex = new RegExp(safe, 'i');
	const tag = q.startsWith('#') ? q.slice(1).toLowerCase().replace(/[^a-z0-9_]/g, '') : null;
	const handle = q.startsWith('@') ? q.slice(1).toLowerCase().replace(/[^a-z0-9._-]/g, '') : null;
	const [restrictedCommunityIds, hiddenAuthorIds] = await Promise.all([
		getRestrictedCommunityIds(null),
		getHiddenAuthorIds(null)
	]);
	const userMatch = tag
		? { hashtags: tag }
		: handle
			? { $or: [{ email: new RegExp(`^${escapeRegex(handle)}@`, 'i') }, { name: regex }] }
			: { $or: [{ name: regex }, { bio: regex }, { hashtags: q.toLowerCase() }] };
	const communityMatch = tag
		? { hashtags: tag }
		: { $or: [{ name: regex }, { description: regex }, { hashtags: q.toLowerCase() }] };
	const meilisearchEnabled = false;
	const filters = {
		type: ['post', 'article', 'poll'].includes(req.query.type) ? req.query.type : '',
		community: /^[a-f\d]{24}$/i.test(req.query.community || '') ? req.query.community : '',
		media: req.query.media === 'with-media' ? 'with-media' : '',
		unanswered: req.query.unanswered === 'true',
		sort: ['newest', 'oldest', 'popular'].includes(req.query.sort) ? req.query.sort : 'newest',
		from: /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : '',
		to: /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : ''
	};
	const postMatch = {
		status: 'published',
		moderationStatus: { $ne: 'reported' },
		author: { $nin: hiddenAuthorIds },
		community: { $nin: restrictedCommunityIds }
	};
	const postSort = filters.sort === 'oldest' ? { createdAt: 1 } : filters.sort === 'popular' ? { likes: -1, commentsCount: -1, createdAt: -1 } : { createdAt: -1 };
	const [users, communities, communityOptions, postCandidates] = await Promise.all([
		User.find({ isVerified: true, privacy: 'public', ...userMatch }).limit(10).select('name bio hashtags profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean(),
		Community.find({ isPrivate: false, ...communityMatch }).limit(10).lean(),
		Community.find({ isPrivate: false }).sort({ name: 1 }).select('name _id').lean(),
		Post.find(postMatch).sort(postSort).limit(200).populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').populate('community', 'name slug').lean()
	]);
	const fromDate = filters.from ? new Date(`${filters.from}T00:00:00.000Z`) : null;
	const toDate = filters.to ? new Date(`${filters.to}T23:59:59.999Z`) : null;
	const posts = postCandidates.filter((post) => {
		if (filters.type && post.type !== filters.type) return false;
		if (filters.community && String(post.community?._id || post.community) !== filters.community) return false;
		if (filters.media && !(Array.isArray(post.media) && post.media.length)) return false;
		if (filters.unanswered && Number(post.commentsCount || 0) !== 0) return false;
		if (fromDate && new Date(post.createdAt) < fromDate) return false;
		if (toDate && new Date(post.createdAt) > toDate) return false;
		if (tag) return (post.hashtags || []).includes(tag);
		return String(post.body || '').toLowerCase().includes(q.toLowerCase());
	}).slice(0, 20);
	const appUrl = String(res.locals.appUrl || process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
	const pagePath = `/search?q=${encodeURIComponent(q)}`;
	const title = `Search results for “${q}” on Crowdwide`;
	const resultCount = users.length + communities.length + posts.length;
	const description = resultCount
		? `Find ${resultCount} public ${resultCount === 1 ? 'result' : 'results'} for “${q}” across people, communities, and posts on Crowdwide.`
		: `Search Crowdwide for “${q}” across public people, communities, and posts.`;
	return res.render('pages/search', {
		...shared,
		title,
		description,
		pagePath,
		canonicalUrl: `${appUrl}${pagePath}`,
		noIndex: resultCount === 0 || Object.keys(req.query).some((key) => key !== 'q'),
		query: q,
		users,
		communities,
		communityOptions,
		filters,
		meilisearchEnabled,
		posts,
		hashtag: tag,
		structuredData: resultCount ? {
			'@context': 'https://schema.org',
			'@type': 'SearchResultsPage',
			name: title,
			description,
			url: `${appUrl}${pagePath}`,
			mainEntity: {
				'@type': 'ItemList',
				numberOfItems: resultCount,
				itemListElement: [
					...users.map((person, index) => ({ '@type': 'ListItem', position: index + 1, url: `${appUrl}/u/${person._id}`, name: `${person.name} on Crowdwide` })),
					...communities.map((community, index) => ({ '@type': 'ListItem', position: users.length + index + 1, url: `${appUrl}/communities/${community.slug}`, name: community.name })),
					...posts.map((post, index) => ({ '@type': 'ListItem', position: users.length + communities.length + index + 1, url: `${appUrl}/posts/${post._id}`, name: `Post by ${post.author?.name || 'Crowdwide member'}` }))
				]
			}
		} : undefined
	});
};

exports.clearSearchHistory = async (req, res) => {
	await User.findByIdAndUpdate(req.session.user.id, { searchHistory: [] });
	res.redirect('/search');
};

exports.hashtagSuggestions = async (req, res) => {
	const prefix = (req.query.q || '').replace(/^#/, '').toLowerCase().replace(/[^a-z0-9_]/g, '');
	res.set('Cache-Control', 'no-store');
	res.json(await getHashtagSuggestions(prefix));
};

exports.userSuggestions = async (req, res) => {
	const prefix = (req.query.q || '').replace(/^@/, '').toLowerCase().replace(/[^a-z0-9._-]/g, '');
	if (!prefix) return res.json([]);
	const safe = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const regex = new RegExp(`^${safe}`, 'i');
	const viewer = await User.findById(req.session.user.id).select('blockedUsers').lean();
	const users = await User.find({ isVerified: true, _id: { $ne: req.session.user.id, $nin: viewer?.blockedUsers || [] }, $or: [{ name: regex }, { username: regex }, { email: regex }] }).limit(8).select('name email username profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean();
	res.json(users.map((user) => ({ id: user._id, name: user.name, handle: user.username || user.email.split('@')[0], profilePicture: user.profilePicture })));
};

exports.followersPage = async (req, res) => {
	const profileUser = await User.findById(req.params.id).select('name profilePicture equippedAvatarCosmetic privacy equippedAvatarCosmeticExpiresAt').lean();
	if (!profileUser) return res.status(404).render('pages/not-found', { title: 'Profile not found' });
	const viewer = await User.findById(req.session.user.id).select('following role').lean();
	if (!canSeeProfileDetails({ profileUser, viewerId: req.session.user.id, viewerFollowing: viewer?.following, viewerRole: viewer?.role })) return res.render('pages/connections', { title: `${profileUser.name}'s connections`, pagePath: `/u/${profileUser._id}/followers`, noIndex: true, profileUser, mode: 'followers', list: [], followingSet: [], suggestions: [], locked: true });
	const followingSet = new Set((viewer.following || []).map(String));
	const [followers, suggestions] = await Promise.all([
		User.find({ following: profileUser._id }).select('name bio profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').limit(60).lean(),
		getPopularPeople(6, [profileUser._id, req.session.user.id])
	]);
	res.render('pages/connections', { title: `People following ${profileUser.name}`, pagePath: `/u/${profileUser._id}/followers`, noIndex: true, profileUser, mode: 'followers', list: followers, followingSet: Array.from(followingSet), suggestions });
};

exports.followingPage = async (req, res) => {
	const profileUser = await User.findById(req.params.id).select('name profilePicture equippedAvatarCosmetic following privacy equippedAvatarCosmeticExpiresAt').lean();
	if (!profileUser) return res.status(404).render('pages/not-found', { title: 'Profile not found' });
	const viewer = await User.findById(req.session.user.id).select('following role').lean();
	if (!canSeeProfileDetails({ profileUser, viewerId: req.session.user.id, viewerFollowing: viewer?.following, viewerRole: viewer?.role })) return res.render('pages/connections', { title: `${profileUser.name}'s connections`, pagePath: `/u/${profileUser._id}/following`, noIndex: true, profileUser: { _id: profileUser._id, name: profileUser.name }, mode: 'following', list: [], followingSet: [], suggestions: [], locked: true });
	const followingSet = new Set((viewer.following || []).map(String));
	const [following, suggestions] = await Promise.all([
		User.find({ _id: { $in: profileUser.following || [] } }).select('name bio profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').limit(60).lean(),
		getPopularPeople(6, [...(profileUser.following || []), req.session.user.id])
	]);
	res.render('pages/connections', { title: `People ${profileUser.name} follows`, pagePath: `/u/${profileUser._id}/following`, noIndex: true, profileUser, mode: 'following', list: following, followingSet: Array.from(followingSet), suggestions });
};

exports.guide = (req, res) => {
	const topics = [
		{
			heading: 'Creating your account',
			tips: [
				'Use a real name or a consistent handle - people are more likely to follow and reply to an identity they recognize.',
				'Verify your email right away; posting, following, and joining communities all require a verified account.',
				'Turn on two-factor authentication from Settings → Security, and download your recovery codes somewhere safe in case you lose your authenticator app.'
			]
		},
		{
			heading: 'Growing your profile',
			tips: [
				'Write a short bio that says what you post about - specific beats vague ("I write about longboard repair" beats "into stuff").',
				'Add up to four links to your profile (portfolio, other socials, a project) so people can go deeper after a good post.',
				'Upload a profile picture and a banner image - profiles with a real photo get more follows than blank initials.',
				'Post consistently rather than in bursts. The feed favors accounts that show up regularly, especially newer ones.'
			]
		},
		{
			heading: 'Writing posts that get seen',
			tips: [
				'Lead with the interesting part in your first sentence - it is what shows in feed previews.',
				'Add 2-4 relevant hashtags (like #woodworking or #mongodb) so your post surfaces in hashtag search and community discovery, not just your followers\' feeds.',
				'Attach one clear image, short video, or audio clip when it adds real context - posts with media get more attention while still loading fast.',
				'Post inside a relevant community when one fits. Community posts reach people who already care about the topic, not just your existing followers.'
			]
		},
		{
			heading: 'Growing a community',
			tips: [
				'Pick a specific name, description, and category - specific communities are easier to discover and easier to explain to new members.',
				'Add hashtags to your community so it turns up in hashtag search and the Explore page.',
				'Upload a banner and profile picture for your community - a visual identity makes it feel worth joining.',
				'Write clear community guidelines. New members are more likely to participate well when expectations are explicit.',
				'Add trusted members as moderators (by their username or email) once the community grows past what you can review alone.',
				'Turn on "review posts before they appear" if you want to keep quality high while the community is small - you can turn it off later.'
			]
		},
		{
			heading: 'Following, blocking, and your feed',
			tips: [
				'Your home feed mixes posts from people you follow, posts from people connected to your network, new voices from small communities, and a little of what is currently popular - so following a handful of people already shapes it.',
				'Use Follow on any profile to add their posts to your feed; use Block if someone is bothering you - blocking also removes any follow relationship between you.',
				'Check your Followers and Following lists from your profile - both pages suggest new people worth connecting with.'
			]
		},
		{
			heading: 'Staying secure',
			tips: [
				'Use a unique password for Crowdwide, and change it from Settings → Security if you ever suspect it was exposed elsewhere.',
				'Review your signed-in devices in Settings → Security and log out anything you do not recognize.',
				'Keep your two-factor recovery codes somewhere safe (a password manager is ideal) - each code only works once.'
			]
		}
	];
	res.render('pages/guide', { title: 'Guide & tips', pagePath: '/guide', description: 'Practical tips for getting the most out of Crowdwide - growing a profile, growing a community, and staying secure.', topics });
};

exports.moreFeedPosts = async (req, res) => {
	try {
		const view = resolveFeedView(req.query);
		const requestedPage = Number.parseInt(req.query.page, 10);
		const page = Math.min(Math.max(Number.isNaN(requestedPage) ? 2 : requestedPage, 2), 500);
		// Same expanded ranked list as page 1, so pages
		// never repeat or skip posts and private-community posts stay hidden.
		const feed = await getFeedPage({ userId: req.session.user.id, view, page });
		let entries = feed.posts.map((item) => ({ kind: 'native', item }));
		let externalHasMore = false;
		if (view === 'for-you') {
			try {
				const composition = await getHybridComposition();
				const externalPerPage = Math.floor(16 * composition.externalShare);
				if (externalPerPage > 0) {
					const fetched = await getExternalFeedItems({ limit: externalPerPage + 1, skip: (page - 1) * externalPerPage });
					externalHasMore = fetched.length > externalPerPage;
					entries = composeHybridSlots(feed.posts, fetched.slice(0, externalPerPage), composition.externalShare);
				}
			} catch (hybridError) {
				logger.warn('Could not load external items for the next feed page.', hybridError);
			}
		}
		res.render('partials/post-cards-fragment', { entries, posts: feed.posts, csrfToken: res.locals.csrfToken }, (err, html) => {
			if (err) return res.status(500).json({ error: 'Could not load more posts.' });
			return res.json({ html: entries.length ? html : '', done: (!feed.hasMore && !externalHasMore) || !entries.length, page: feed.page });
		});
	} catch (error) {
		logger.error('Unable to load more feed posts', error);
		res.status(500).json({ error: 'Could not load more posts.' });
	}
};

exports.infoPage = async (req, res) => {
	const pages = {
		'/about': {
			title: 'About Crowdwide',
			heading: 'The internet can feel human again.',
			intro: 'Crowdwide is a social discovery platform for people who want more signal, more context, and more room for new voices - built around communities and curiosity instead of follower counts.',
			growthChart: true,
			sections: [
				['Our idea', 'The best communities are not built around reach. They are built around recognition: the feeling that someone else is paying attention to the same fascinating thing you are. Crowdwide organizes around communities and hashtags first, so a good post from a brand-new account has the same chance of being found as one from an account with a huge following.'],
				['How the feed works', 'Your home feed blends posts from people you follow, fresh posts from small and new communities, and a small slice of what is currently resonating widely. New accounts and new communities are deliberately given feed space, not buried under popularity, because a network only stays interesting if new voices can still break through.'],
				['Communities, not just followers', 'Communities on Crowdwide can be public or private, can carry their own hashtags and banner/avatar images, and can set their own guidelines. Owners can add moderators, and communities may optionally require posts to be reviewed before they appear.'],
				['Our promise', 'We are building tools that reward curiosity, thoughtful participation, and the quality of a connection over the size of a following. If a feature does not help people find each other or make something worth returning to, it does not belong here.']
			]
		},
		'/about/developer': {
			title: 'About the developer',
			heading: 'Built with care, in public.',
			intro: 'Crowdwide is an independent project focused on making online discovery feel generous and useful again.',
			sections: [
				['A small team mindset', 'Every feature starts with a simple question: does this help people find each other and make something worth returning to?'],
				['What is being built next', 'Active areas of work include richer community moderation tools, hashtag discovery, and a feed that better balances people you follow with people you have not met yet.'],
				['Get in touch', 'For product feedback, bug reports, accessibility concerns, or partnership ideas, reach out at <a href="mailto:developerpuneet2010@gmail.com">developerpuneet2010@gmail.com</a>.']
			]
		},
		'/privacy': {
			title: 'Privacy Policy',
			heading: 'Your data deserves context.',
			updated: 'Last updated September 2026',
			intro: 'This policy explains what Crowdwide collects, why it is needed, which outside services touch your data, and the choices available to you. Crowdwide is built to work across your devices, which means some information has to be stored so the service can function.',
			sections: [
				['What we collect', 'Account details you provide (name, email, password hash, bio, links), content you create (posts, comments, communities, hashtags), media you upload (images, video, audio, avatars, banners), your social graph (who you follow, block, and which communities/groups you join), messages you send in direct messages and group chats, and limited technical information such as IP address, device/browser identifiers, and session activity used to keep accounts secure.'],
				['How we use it', 'We use this information to authenticate accounts, deliver verification and security emails, operate core features like feeds, search, notifications, and messaging, rank and personalize your "For you" feed, prevent abuse and spam, enforce our Terms and Community Guidelines, and improve the product over time. We do not sell your data. TinyAds may display third-party ads on eligible pages. An active Waves Ad-Free plan suppresses TinyAds ads for the duration of the plan.'],
				['Where it is stored', 'Account data, posts, comments, communities, and messages are stored in MongoDB. Media (images, video, audio, avatars, and community banners) is stored in MongoDB GridFS - optionally distributed across multiple MongoDB clusters for extra capacity - or, on deployments configured to use it, in a Google Cloud Storage bucket served through a CDN URL. Your session is tracked server-side via connect-mongo so signing out or expiring a session invalidates it immediately.'],
				['Third-party services we use', 'Crowdwide relies on a small number of outside services to operate, and only sends them what each feature needs: <strong>Google (Gmail API or SMTP, via Nodemailer)</strong> to deliver verification, password-reset, login-alert, and security emails to your inbox, plus the optional weekly digest and come-back reminders (a question to answer after a day away, a discussion worth reading after three days, and one last "what you missed" note after a week - at most one every two days, only if you have not visited, with a one-click unsubscribe and a switch in Settings); <strong>Google Cloud Storage</strong>, on deployments that enable it, to host uploaded media; <strong>GIPHY</strong> to power GIF search in chats and comments, when a deployment enables it - your search text is sent to GIPHY the way it would be on giphy.com; <strong>a self-hosted ClamAV virus scanner</strong>, on deployments that enable it, to scan uploaded files for malware before they are stored, entirely on infrastructure we control; <strong>web push (VAPID)</strong> to deliver browser push notifications to devices where you have explicitly turned them on in Settings; and <strong>TinyAds</strong> to provide ads on eligible pages. If you choose <strong>Continue with Google</strong> or <strong>Continue with GitHub</strong> (when a deployment enables them), that provider confirms your identity and shares only your name and verified email address with us; we store your name, that email, and the provider\'s account id so you can sign in again, and we never receive your Google or GitHub password.'],
				['Link previews', 'When you post a link, Crowdwide\'s server fetches a small amount of publicly available metadata (title, description, preview image) from that page to build a preview card. This is a short, size-limited request made from our server, guarded against reaching private/internal addresses, and does not send it any of your account information.'],
				['Cookies and sessions', 'Crowdwide uses a single session cookie to keep you signed in, plus a CSRF token used to protect forms from cross-site attacks. Both are required for the app to function. TinyAds may use cookies or similar technologies when its ads are displayed; an active Waves Ad-Free plan prevents those ads from loading.'],
				['Security measures', 'Passwords are hashed with bcrypt and never stored in plain text. Optional two-factor authentication (TOTP, with one-time recovery codes) adds a second layer to sign-in. Traffic is protected with security headers (Helmet), CSRF protection on forms, and rate limiting on sign-in, messaging, and API endpoints to slow down automated abuse. Critical server errors can trigger an internal alert email so problems are caught quickly - this alert never includes your password or message content.'],
				['Data sharing', 'We do not sell or rent your personal information. We only share it: with the service providers listed above, strictly to operate the features they support; with other members, to the extent your privacy settings and normal use of the product make it visible (e.g. a public profile, a post in a community you joined); or where we are legally required to disclose it, such as in response to a valid legal request.'],
				['Data retention', 'We keep your account data for as long as your account is active. Deleted posts, comments, and messages are removed from normal views immediately and are not recoverable through the product. AI conversations and memories remain until you delete them or your account is deleted. When you delete your account (see "Your choices" below), your profile, content, and media are removed; some minimal records (such as security or moderation logs) may be retained briefly where needed to prevent abuse or meet legal obligations.'],
				['Your choices', 'You can edit or remove your profile details, links, and media at any time from Settings. You can download a copy of your data - profile, posts, and comments - from Settings → Account, and you can permanently delete your account and its content from the same page. You can revoke browser push notifications at any time from your browser or from Settings. For anything else, contact us at <a href="mailto:developerpuneet2010@gmail.com">developerpuneet2010@gmail.com</a>.'],
				['Children', 'Crowdwide is not directed at children under 13, and we do not knowingly collect information from children under 13. If we learn that we have collected information from a child under 13, we will delete it.'],
				['Changes to this policy', 'If this policy changes in a material way, we will update the date above and make a reasonable effort to let members know, such as through a notice in the product.']
			]
		},
		'/terms': {
			title: 'Terms of Service',
			heading: 'A few promises in both directions.',
			updated: 'Last updated September 2026',
			intro: 'These terms describe the expectations for using Crowdwide and the responsibilities we share as a community. By creating an account, you agree to these terms, along with our Privacy Policy and Community Guidelines.',
			sections: [
				['Eligibility', 'You must be old enough to use online services in your country to create an account (Crowdwide is not directed at children under 13 - see the Privacy Policy). By creating an account, you confirm the information you provide is accurate and that you are not barred from using Crowdwide under applicable law.'],
				['Your account', 'You are responsible for the activity on your account and for keeping your password (and two-factor recovery codes, if enabled) secure. Tell us right away at <a href="mailto:developerpuneet2010@gmail.com">developerpuneet2010@gmail.com</a> if you suspect unauthorized access. One account per person; impersonation and automated (bot) account creation are not allowed.'],
				['Use with care', 'Do not use Crowdwide to harass, deceive, impersonate, exploit, or harm people. Do not upload content you do not have the right to share, upload malware, spam communities or direct messages, or attempt to circumvent moderation, rate limits, virus scanning, or other security controls. Do not scrape, reverse-engineer, or overload the service outside of the published API and its rate limits.'],
				['Your content', 'You retain ownership of the content you post. You give Crowdwide a limited license to store, display, and process it only as needed to operate the service - for example, generating thumbnails, rendering link previews, or serving it through feeds, search, and notifications. You are responsible for having the rights to anything you upload.'],
				['Copyright', 'If you believe content on Crowdwide infringes your copyright, contact <a href="mailto:developerpuneet2010@gmail.com">developerpuneet2010@gmail.com</a> with a description of the work, the infringing content\'s location, and your contact details, and we will review and act on valid requests, including removing content and, for repeat infringement, removing accounts.'],
				['Communities and moderation', 'Community owners and moderators are responsible for keeping their communities within these terms and Crowdwide\'s Community Guidelines, including reviewing reported content and managing membership. Platform moderators and admins may review reported content, apply posting restrictions, or suspend accounts that clearly violate these terms.'],
				['Third-party features', 'Some features rely on outside services - for example GIF search (GIPHY) or push notifications (web push) - and are described in the Privacy Policy. These features are optional or depend on the deployment\'s configuration, and using them means your request also reaches that provider as described there.'],
				['API access', 'Where Crowdwide exposes a public or developer API (see Developer docs), you agree to respect its rate limits and use it only for legitimate purposes - not to scrape private data, impersonate the service, or degrade it for other members.'],
				['Termination', 'We may suspend or remove accounts or content that clearly violate these terms or the Community Guidelines, with an appeal option shown in Settings → Moderation where applicable. You may delete your own account at any time from Settings; doing so removes your profile, content, and media as described in the Privacy Policy.'],
				['Disclaimers', 'Crowdwide is evolving. Features may change, and we will make a reasonable effort to communicate material changes. The service is provided "as is" and "as available," without warranties of any kind, express or implied, including fitness for a particular purpose or uninterrupted availability.'],
				['Limitation of liability', 'To the fullest extent permitted by law, Crowdwide and its operator are not liable for indirect, incidental, or consequential damages arising from your use of the service. Nothing here limits liability where the law does not allow it to be limited.'],
				['Changes to these terms', 'We may update these terms as the product evolves. We will update the date above and make a reasonable effort to communicate material changes. Continuing to use Crowdwide after changes take effect means you accept the updated terms.'],
				['Contact', 'Questions about these terms can be sent to <a href="mailto:developerpuneet2010@gmail.com">developerpuneet2010@gmail.com</a>.']
			]
		},
		'/waves/terms': {
			title: 'Waves Terms',
			heading: 'Waves are platform currency.',
			updated: 'Version 2026-10-07 · product rules; not financial or legal advice',
			intro: 'Waves are a virtual, closed-loop Crowdwide feature. They are not money, cryptocurrency, stored value, or a promise of cash or other consideration.',
			sections: [
				['Ways to use Waves', 'Waves may be earned through eligible Crowdwide activity or administrator adjustments; transferred to another eligible member subject to limits; or spent on features Crowdwide explicitly offers, including Ad-Free plans and public community promotions. These are internal ledger transactions, not real-money payments.'],
				['Community promotions', 'Verified owners in good standing may spend the price shown before purchase to place a public community in clearly labeled Explore and Communities discovery placements for the configured duration. Private communities cannot be promoted. Payment does not guarantee impressions, visits, new members, or engagement. Waves are reversed if activation fails; once active, a promotion is not refundable except for a platform adjustment.'],
				['Transfers and limits', 'Transfers cannot be made to yourself and may be limited by per-transaction and daily caps. Crowdwide may temporarily hold transfers or restrict Waves activity to investigate suspected farming, fake engagement, bots, coordinated accounts, or other abuse.'],
				['No cash value or redemption', 'Waves cannot be sold, redeemed, withdrawn, or exchanged for money or external goods. A Waves balance is not a payout balance.'],
				['Integrity and reversals', 'Members must not use fake accounts, bots, self-interaction, reciprocal engagement rings, or other manipulation to earn or transfer Waves. Crowdwide may reverse invalid rewards, hold transactions, or suspend affected accounts after review. Financial/economy actions are recorded in the platform ledger and administrative audit log.'],
				['Changes and closure', 'Crowdwide may change reward amounts, limits, eligible actions, or availability. We will not silently represent Waves as real-money value. Questions may be sent through <a href="/contact">Contact</a>.']
			]
		},
		'/community-guidelines': {
			title: 'Community guidelines',
			heading: 'Make room for people.',
			intro: 'Crowdwide works when people can participate without being diminished, manipulated, or pushed out. These guidelines apply across every community.',
			sections: [
				['Bring curiosity', 'Ask honest questions, share context, and disagree with ideas without attacking the people behind them.'],
				['Protect boundaries', 'Respect privacy, consent, and the right of others to leave a conversation or block someone who is bothering them.'],
				['No harassment or hate', 'Targeted harassment, hate speech, threats, and doxxing are never allowed and will result in account removal.'],
				['Community-specific rules', 'Individual communities may set their own guidelines, banned words, and review-before-posting policies. Owners and moderators can remove members and posts that break those rules.'],
				['Spam and manipulation', 'Do not post repetitive or unwanted content, use bots or fake accounts, or upload malware - uploads are scanned for known threats before they are stored. Automated spam is filtered and repeated attempts can lead to posting restrictions.'],
				['Consequences', 'Depending on severity, a violation can result in content removal, a posting restriction, a timed suspension, or a permanent ban. Suspended accounts can see the reason and duration in Settings → Moderation and can file an appeal if they believe it was a mistake.'],
				['Report problems', 'If something feels unsafe or clearly violates these guidelines, use the block feature and report it to <a href="mailto:developerpuneet2010@gmail.com">developerpuneet2010@gmail.com</a> so it can be reviewed.']
			]
		},
		'/accessibility': {
			title: 'Accessibility',
			heading: 'Designed for more ways of being here.',
			intro: 'We want Crowdwide to be usable by as many people as possible across devices, abilities, and connection speeds.',
			sections: [
				['Our approach', 'We use semantic HTML, keyboard-friendly controls, readable contrast, responsive layouts down to small phone screens, and meaningful labels as a baseline.'],
				['Media', 'Images support alt text, and video/audio use standard browser controls that work with assistive technology.'],
				['Forms and navigation', 'Sign-in, sign-up, posting, and settings forms use labeled fields and visible focus states so they can be completed with a keyboard alone. Errors are announced next to the field they belong to, not only by color.'],
				['Known limits', 'Some richer surfaces (live chat, the admin panel) are still being brought up to the same standard as the rest of the product - this is ongoing work, not a finished state.'],
				['Tell us what is missing', 'Accessibility is ongoing work. Please report a barrier with the page URL and a description of what happened to <a href="mailto:developerpuneet2010@gmail.com">developerpuneet2010@gmail.com</a> so we can investigate.']
			]
		},
		'/contact': {
			title: 'Contact Crowdwide',
			heading: 'Bring us a thought.',
			intro: 'Questions, feedback, bug reports, and thoughtful criticism are welcome.',
			contactEmail: 'developerpuneet2010@gmail.com',
			sections: [
				['Product feedback', 'Tell us what you were trying to do, what happened, and what would have made the experience better.'],
				['Bug reports', 'Include the page you were on, what you expected, and what happened instead. Screenshots help a lot.'],
				['Safety and privacy', 'For account, privacy, or safety concerns, include enough detail for us to locate the issue without sending passwords or private credentials.'],
				['Response time', 'This is an independently run project, so replies are not instant - but every message is read.']
			]
		},
		'/help': {
			title: 'Help center',
			heading: 'Answers, not tickets.',
			intro: 'Common questions about accounts, posting, communities, messaging, and moderation. For anything not covered here, reach out from the Contact page.',
			sections: [
				['Why do I need to verify my email?', 'Posting, following, joining communities, and messaging all require a verified account - it is the main defense against spam and impersonation. Check your inbox (and spam folder) for the verification email, or request a new one from the sign-in screen.'],
				['How does the "For you" feed decide what to show me?', 'It blends posts from people you follow and communities you have joined with a deliberate share of posts from outside your network - new accounts, small communities, and anything matching your interests - so a good post from someone you have never heard of still has a real chance of reaching you. See the <a href="/guide">Guide & tips</a> page for how to shape it.'],
				['Can I make my community private?', 'Yes - set this when creating a community, or from its settings afterward if you are the owner. Private community posts never appear in search, the public API, RSS feeds, or to anyone who has not joined.'],
				['How do moderators review reported posts?', 'A report puts a post in the community\'s (or platform-wide) moderation queue. Moderators can mark it as reviewed, warn or suspend the author, or remove the content, depending on their role. Repeated violations can lead to posting restrictions or account suspension - see the <a href="/community-guidelines">Community Guidelines</a>.'],
				['What happens if my account is suspended?', 'You will see the reason and duration in Settings → Moderation, along with an appeal option if you believe it was a mistake. A suspension blocks posting and messaging but does not delete your content.'],
				['Can I get my data out of Crowdwide?', 'Yes - Settings → Account has a "Download your data" option that exports your profile, posts, and comments. You can also delete your account and its content from the same page at any time.'],
				['Does Crowdwide have GIFs in chat?', 'Yes, in direct messages, group chats, and comments, when the server has GIF search configured. If you don\'t see a GIF button, it has not been enabled on this deployment.'],
				['How do group invite links work?', 'Any group admin can generate an invite link from the group\'s info page. Anyone with the link who is signed in can join, up to the group\'s member limit - resetting the link invalidates the old one immediately.'],
				['Is there a mobile app?', 'Crowdwide currently runs as a responsive website that works in any mobile browser; there is no separate native app at this time.']
			]
		}
	};
	Object.assign(pages, partnershipPages({ appUrl: process.env.APP_URL }));
	// Cross-references so the general legal pages cover the partner program too.
	if (pages['/privacy']) pages['/privacy'] = { ...pages['/privacy'], updated: 'Last updated October 2026', sections: [...pages['/privacy'].sections, PARTNERSHIP_PRIVACY_SECTION] };
	if (pages['/terms']) pages['/terms'] = { ...pages['/terms'], updated: 'Last updated October 2026', sections: [...pages['/terms'].sections, PARTNERSHIP_TERMS_OF_USE_SECTION] };
	pages['/about'].showPartners = true;
	const page = pages[req.path] || pages['/about'];
	let growthStats = null;
	if (page.growthChart) {
		try { growthStats = await getGrowthStats(); } catch (error) { logger.error('Growth stats failed', error); }
	}
	res.render('pages/info', { ...page, showPartners: Boolean(page.showPartners), growthChart: Boolean(growthStats), growthStats, pagePath: req.path, description: page.intro });
};

exports.followedTopicsPage = async (req, res) => {
	const user = await User.findById(req.session.user.id).select('followedTopics').lean();
	const topics = (user?.followedTopics || []).sort();
	const [posts, trendingHashtags] = await Promise.all([
		topics.length ? Post.find({ status: 'published', hashtags: { $in: topics }, moderationStatus: { $ne: 'reported' } }).sort({ createdAt: -1 }).limit(30).populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').populate('community', 'name slug').lean() : [],
		getTrendingHashtags(12)
	]);
	res.render('pages/topics', { title: 'Topics you follow', pagePath: '/topics', noIndex: true, topics, posts: addViewerLikeState(posts, req.session.user.id), trendingHashtags });
};

exports.conversationsPage = async (req, res) => {
	const user = await User.findById(req.session.user.id).select('followedDiscussions').lean();
	const commentPosts = await Comment.find({ author: req.session.user.id }).distinct('post');
	const ids = [...new Set([...(user?.followedDiscussions || []).map(String), ...commentPosts.map(String)])];
	const posts = await Post.find({ $or: [{ author: req.session.user.id }, { _id: { $in: ids } }] }).sort({ updatedAt: -1 }).limit(50).populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').populate('community', 'name slug').lean();
	res.render('pages/conversations', { title: 'Your Conversations', pagePath: '/conversations', noIndex: true, posts: addViewerLikeState(posts, req.session.user.id) });
};

exports.recentlyViewedPage = async (req, res) => {
	const user = await User.findById(req.session.user.id).select('recentViews').lean();
	const ids = (user?.recentViews || []).slice(0, 20).map((entry) => entry.post).filter(Boolean);
	const posts = ids.length ? await Post.find({ _id: { $in: ids }, status: 'published' }).populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').populate('community', 'name slug').lean() : [];
	const order = new Map(ids.map((id, index) => [String(id), index]));
	posts.sort((a, b) => (order.get(String(a._id)) ?? 999) - (order.get(String(b._id)) ?? 999));
	res.render('pages/recently-viewed', { title: 'Recently Viewed', pagePath: '/recently-viewed', noIndex: true, posts: addViewerLikeState(posts, req.session.user.id) });
};

exports.robots = (req, res) => {
	if (isStaging()) return res.type('text/plain').send('User-agent: *\nDisallow: /');
	res.type('text/plain').send(`User-agent: *
Allow: /
Allow: /auth/register
Disallow: /welcome
Disallow: /auth/
Disallow: /account/
Disallow: /notifications
Disallow: /messages/
Disallow: /groups/
Disallow: /settings/
Disallow: /wallet
Disallow: /recap
Disallow: /badges
Disallow: /explore
Disallow: /people
Disallow: /communities/mine
Disallow: /api/
Disallow: /media/
Sitemap: ${String(process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '')}/sitemap.xml`);
};

exports.sitemap = async (req, res) => {
	try {
		const baseUrl = String(process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
		const restrictedCommunityIds = await getRestrictedCommunityIds(null);
		const hiddenAuthorIds = await getHiddenAuthorIds(null);
		const [posts, publicProfiles, publicCommunities, replyParents] = await Promise.all([
			Post.find({
				status: 'published',
				moderationStatus: { $ne: 'reported' },
				community: { $nin: restrictedCommunityIds },
				author: { $nin: hiddenAuthorIds }
			}).sort({ updatedAt: -1 }).limit(1000).select('_id updatedAt').lean(),
			User.find({ privacy: 'public', isVerified: true }).sort({ updatedAt: -1 }).limit(500).select('_id updatedAt').lean(),
			Community.find({ isPrivate: false }).sort({ updatedAt: -1 }).limit(500).select('slug updatedAt').lean(),
			Post.distinct('replyTo', {
				replyTo: { $ne: null },
				status: 'published',
				moderationStatus: { $ne: 'reported' },
				community: { $nin: restrictedCommunityIds },
				author: { $nin: hiddenAuthorIds }
			})
		]);
		const publicReplyParents = replyParents.length ? await Post.find({
			_id: { $in: replyParents },
			status: 'published',
			moderationStatus: { $ne: 'reported' },
			community: { $nin: restrictedCommunityIds },
			author: { $nin: hiddenAuthorIds }
		}).limit(1000).select('_id').lean() : [];
		const pages = ['/', '/auth/register', '/top', '/question', '/posts', '/posts?type=post', '/posts?type=article', '/posts?type=poll', '/about', '/about/developer', '/privacy', '/terms', '/partnerships', '/partnerships/terms', '/partnerships/brand-guidelines', '/waves/terms', '/community-guidelines', '/accessibility', '/contact', '/help', '/docs', '/guide'];
		const urls = [
			...pages.map((page) => `<url><loc>${escapeXml(`${baseUrl}${page}`)}</loc></url>`),
			...posts.map((post) => `<url><loc>${escapeXml(`${baseUrl}/posts/${post._id}`)}</loc>${post.updatedAt ? `<lastmod>${new Date(post.updatedAt).toISOString()}</lastmod>` : ''}</url>`),
			...publicReplyParents.map((post) => `<url><loc>${escapeXml(`${baseUrl}/posts/${post._id}/replies-with-posts`)}</loc></url>`),
			...publicProfiles.map((profile) => `<url><loc>${escapeXml(`${baseUrl}/u/${profile._id}`)}</loc>${profile.updatedAt ? `<lastmod>${new Date(profile.updatedAt).toISOString()}</lastmod>` : ''}</url>`),
			...publicCommunities.filter((community) => community.slug).map((community) => `<url><loc>${escapeXml(`${baseUrl}/communities/${community.slug}`)}</loc>${community.updatedAt ? `<lastmod>${new Date(community.updatedAt).toISOString()}</lastmod>` : ''}</url>`)
		];
		res.set('Cache-Control', 'public, max-age=3600');
		res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`);
	} catch (error) {
		logger.error('Sitemap generation failed', error);
		res.status(500).type('text/plain').send('The sitemap is temporarily unavailable.');
	}
};

// Public developer docs (kept in sync by hand with API.md in the repo - this
// is the same information, laid out for the browser instead of a markdown
// reader). Nothing here is fetched or templated from a database, so there is
// no controller logic beyond picking the template.
exports.docs = (req, res) => {
	res.render('pages/docs', { title: 'Developer docs', pagePath: '/docs', description: "Crowdwide's public, unauthenticated API for published posts, plus RSS feeds and sitemap - no API key or login required." });
};

function escapeXml(value = '') {
	return String(value).replace(/[<>&'"]/g, (character) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[character]));
}

function buildRssFeed({ title, link, description, posts, baseUrl }) {
	const items = posts.map((post) => `<item><title>${escapeXml(`${post.type === 'article' ? 'Article' : post.type === 'poll' ? 'Poll' : 'Post'} by ${post.author?.name || 'Crowdwide member'}`)}</title><link>${baseUrl}/posts/${post._id}</link><guid isPermaLink="true">${baseUrl}/posts/${post._id}</guid><description>${escapeXml(post.body || '')}</description><pubDate>${new Date(post.createdAt).toUTCString()}</pubDate><author>${escapeXml(post.author?.name || 'Crowdwide member')}</author></item>`).join('');
	return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${escapeXml(title)}</title><link>${link}</link><description>${escapeXml(description)}</description><lastBuildDate>${new Date().toUTCString()}</lastBuildDate>${items}</channel></rss>`;
}

exports.rss = async (req, res) => {
	try {
		const baseUrl = process.env.APP_URL || 'http://localhost:3000';
		// Public, unauthenticated feed - every private community is off-limits
		// here regardless of who's requesting it, same as apiPosts below.
		const restrictedCommunityIds = await getRestrictedCommunityIds(null);
		const posts = await Post.find({ status: 'published', community: { $nin: restrictedCommunityIds }, author: { $nin: await getHiddenAuthorIds(null) } }).sort({ createdAt: -1 }).limit(30).populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean();
		res.type('application/rss+xml').send(buildRssFeed({ title: 'Crowdwide', link: baseUrl, description: 'Published posts and articles from Crowdwide.', posts, baseUrl }));
	} catch (error) {
		logger.error('Global RSS feed failed', error);
		res.status(500).type('text/plain').send('This feed is temporarily unavailable.');
	}
};

exports.profileRss = async (req, res) => {
	try {
		const baseUrl = process.env.APP_URL || 'http://localhost:3000';
		const profileUser = await User.findById(req.params.id).select('name isVerified privacy').lean();
		if (!profileUser || profileUser.privacy === 'followers') return res.status(404).render('pages/not-found', { title: 'Member not found' });
		const restrictedCommunityIds = await getRestrictedCommunityIds(null);
		const posts = await Post.find({ author: profileUser._id, status: 'published', community: { $nin: restrictedCommunityIds } }).sort({ createdAt: -1 }).limit(30).populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean();
		res.type('application/rss+xml').send(buildRssFeed({
			title: `${profileUser.name} on Crowdwide`,
			link: `${baseUrl}/u/${profileUser._id}`,
			description: `Public posts from ${profileUser.name} on Crowdwide.`,
			posts,
			baseUrl
		}));
	} catch (error) {
		logger.error('Profile RSS feed failed', error);
		res.status(500).type('text/plain').send('This feed is temporarily unavailable.');
	}
};

exports.communityRss = async (req, res) => {
	try {
		const baseUrl = process.env.APP_URL || 'http://localhost:3000';
		const community = await Community.findOne({ slug: req.params.slug }).select('name slug isPrivate').lean();
		// A private community has no public feed at all - not even an empty
		// one, since a 200-with-nothing response still confirms the slug
		// exists and is private. 404 either way, same as a nonexistent one.
		if (!community || community.isPrivate) return res.status(404).render('pages/not-found', { title: 'Community not found' });
		const posts = await Post.find({ community: community._id, status: 'published' }).sort({ createdAt: -1 }).limit(30).populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean();
		res.type('application/rss+xml').send(buildRssFeed({
			title: `${community.name} on Crowdwide`,
			link: `${baseUrl}/communities/${community.slug}`,
			description: `Posts from the ${community.name} community on Crowdwide.`,
			posts,
			baseUrl
		}));
	} catch (error) {
		logger.error('Community RSS feed failed', error);
		res.status(500).type('text/plain').send('This feed is temporarily unavailable.');
	}
};
