const mongoose = require('mongoose');
const Post = require('../models/Post');
const Community = require('../models/Community');
const { isAdFree } = require('../services/adFree');
const logger = require('../services/logger');
const Comment = require('../models/Comment');
const Notification = require('../models/Notification');
const User = require('../models/User');
const Report = require('../models/Report');
const Message = require('../models/Message');
const GroupConversation = require('../models/GroupConversation');
const GroupMessage = require('../models/GroupMessage');
const { previewText } = require('../services/chat');
const { extractHashtags } = require('../utils/hashtags');
const countWords = require('../utils/wordCount');
const { preview } = require('../utils/textPreview');
const { gifFromBody } = require('../services/gif');
const {
  refreshPersonalization,
  recordInterestInteraction,
  removeInterestInteraction,
  loadPagePosts
} = require('../services/feedService');
const { notifyMentionedUsers } = require('../services/mentions');
const { sendPushToUser } = require('../services/push');
const { checkPostingRestriction } = require('../utils/postingRestriction');
const { uploadBuffer, mediaUrl } = require('../services/storageCluster');
const { createImageThumbnail, getImageSize } = require('../services/storage');
const { mediaDetailsFor } = require('../utils/mediaDetails');
const { getWordLimits } = require('../services/siteConfig');
const { toggleReaction } = require('../utils/reactions');
const { sendUnreadNotificationSummary } = require('../services/mailer');
const { notificationPreferenceAllows } = require('../utils/notificationPreferences');
const { rewardWavesForAction } = require('../services/waves');
const { recordContribution } = require('../services/streaks');
const { handleReplyReceived } = require('../services/lifecycle');
const { attachReplyPostCounts } = require('../services/replyPostCounts');
const { attachPollVoters } = require('../services/pollVoters');
const { getHiddenAuthorIds } = require('../utils/profilePrivacy');
const { getRestrictedCommunityIds } = require('../utils/communityPrivacy');
const MAX_REPLY_POST_WORDS = 50;
const isCommentObjectId = (value) => /^[a-f\d]{24}$/i.test(String(value || ''));
exports.isCommentObjectId = isCommentObjectId;

const redirectBack = (req, res, payload = {}) => {
  if (req.get('X-Requested-With') === 'XMLHttpRequest') return res.json({ ok: true, ...payload });
  return res.redirect(req.get('referer') || '/dashboard');
};

const canAccessPost = async (post, userId) => {
  if (!post) return false;
  if (post.status !== 'published' && String(post.author) !== String(userId)) return false;
  // Posts on a private profile (outside any community) are for approved followers only.
  if (!post.community && String(post.author) !== String(userId) && mongoose.isValidObjectId(post.author) && (!userId || mongoose.isValidObjectId(userId))) {
    if (!userId) {
      const authorPrivacy = await User.findById(post.author).select('privacy').lean();
      return authorPrivacy?.privacy !== 'followers';
    }
    const author = await User.findById(post.author).select('privacy').lean();
    if (author?.privacy === 'followers') {
      const approved = await User.exists({ _id: userId, following: post.author });
      const staff = await User.exists({ _id: userId, role: { $in: ['admin', 'moderator'] } });
      if (!approved && !staff) return false;
    }
  }
  if (post.community) {
    const restricted = await Community.exists({ _id: post.community, isPrivate: true, members: { $ne: userId } });
    if (restricted) return false;
  }
  return true;
};
exports.canAccessPost = canAccessPost;

async function notify(recipient, actor, type, message, post, community, actorName, url, commentId) {
  if (!recipient || String(recipient) === String(actor)) return;
  const recipientUser = await User.findById(recipient).select('name email notificationPreferences mutedDiscussions').lean();
  if (post && (recipientUser?.mutedDiscussions || []).some((id) => String(id) === String(post))) return;
  const preferenceKey = type === 'like' ? 'likes' : (type === 'follow' || type === 'follow_request') ? 'follows' : type === 'message' ? 'messages' : ['comment', 'reply', 'mention', 'post_reply'].includes(type) ? 'comments' : 'security';
  if (!notificationPreferenceAllows(recipientUser?.notificationPreferences, preferenceKey, type)) return;
  await Notification.create({ recipient, actor, type, message, post, community, ...(url ? { url } : {}), ...(commentId ? { comment: commentId } : {}) });
  if (recipientUser?.notificationPreferences?.emailUnreadSummary !== false) {
    const unread = await Notification.countDocuments({ recipient, readAt: null });
    if (unread >= 5) {
      const claim = await User.updateOne({
        _id: recipient,
        'notificationPreferences.emailUnreadSummary': { $ne: false },
        $or: [{ unreadSummarySentAt: null }, { unreadSummarySentAt: { $exists: false } }]
      }, { $set: { unreadSummarySentAt: new Date() } });
      if (claim.modifiedCount) {
        const summary = await Notification.find({ recipient, readAt: null }).sort({ createdAt: -1 }).limit(5).populate('actor', 'name').lean();
        sendUnreadNotificationSummary(recipientUser, summary).catch((error) => logger.error('Unread notification email failed', error));
      }
    }
  }
  sendPushToUser(recipient, {
    title: 'Crowdwide',
    body: actorName ? `${actorName} ${message}` : message,
    url: url || (post ? `/posts/${post}` : '/notifications')
  }).catch((error) => logger.error('Push notification failed', error));
}
exports.notify = notify;

exports.toggleLike = async (req, res) => {
  const post = await Post.findById(req.params.id);
  if (!(await canAccessPost(post, req.session.user.id))) return redirectBack(req, res, { ok: false });
  const alreadyLiked = post.likes.some((id) => String(id) === String(req.session.user.id));
  if (alreadyLiked) post.likes.pull(req.session.user.id);
  else {
    post.likes.addToSet(req.session.user.id);
    await notify(post.author, req.session.user.id, 'like', 'liked your post.', post._id, post.community, req.session.user.name);
  }
  await post.save();
  if (alreadyLiked) await removeInterestInteraction(req.session.user.id, post._id, 'like');
  else await recordInterestInteraction(req.session.user.id, post._id, 'like');
  if (!alreadyLiked && String(post.author) !== String(req.session.user.id)) {
    rewardWavesForAction({ userId: post.author, actorId: req.session.user.id, action: 'receivedLike', referenceType: 'post', referenceId: post._id })
      .catch((error) => logger.error('Could not award Waves for received post like', error));
  }
  redirectBack(req, res, { liked: !alreadyLiked, likes: post.likes.length });
};

exports.reportPost = async (req, res) => {
  const post = await Post.findById(req.params.id).select('_id author status community').lean();
  if (!(await canAccessPost(post, req.session.user.id))) return redirectBack(req, res, { reported: false });
  const reason = req.body.reason?.trim();
  if (post && reason) {
    let evidenceUrl;
    if (req.file) {
      const stored = await uploadBuffer(req.file.buffer, req.file.originalname, req.file.mimetype, { kind: 'report-evidence', owner: req.session.user.id });
      evidenceUrl = mediaUrl(stored);
    }
    await Report.updateOne(
      { reporter: req.session.user.id, targetType: 'post', target: post._id },
      { $setOnInsert: { reporter: req.session.user.id, targetType: 'post', target: post._id, reason, evidenceUrl } },
      { upsert: true }
    );
  }
  return redirectBack(req, res, { reported: Boolean(post && reason) });
};

exports.reportComment = async (req, res) => {
  const comment = await Comment.findById(req.params.id).populate('post', 'author status community').lean();
  if (!comment || !comment.post || !(await canAccessPost(comment.post, req.session.user.id))) return redirectBack(req, res, { reported: false });
  const reason = String(req.body.reason || '').trim().slice(0, 500);
  if (!reason) {
    req.session.flash = { type: 'error', message: 'Choose a reason to report this comment.' };
    return res.redirect(`/posts/${comment.post._id}#comment-${comment._id}`);
  }
  if (String(comment.author) === String(req.session.user.id)) {
    req.session.flash = { type: 'error', message: 'You cannot report your own comment.' };
    return res.redirect(`/posts/${comment.post._id}#comment-${comment._id}`);
  }
  const contextText = `Comment: ${comment.body || '[GIF comment]'}`.slice(0, 3000);
  await Report.updateOne(
    { reporter: req.session.user.id, targetType: 'comment', target: comment._id },
    { $setOnInsert: { reporter: req.session.user.id, targetType: 'comment', target: comment._id, reason, contextText } },
    { upsert: true }
  );
  req.session.flash = { type: 'success', message: 'Comment reported to the moderation team.' };
  return res.redirect(`/posts/${comment.post._id}#comment-${comment._id}`);
};

const parseRevision = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : null;
};

exports.editPost = async (req, res) => {
  const wantsJson = req.get('X-Requested-With') === 'XMLHttpRequest';
  const body = req.body.body?.trim();
  const post = await Post.findOne({ _id: req.params.id, author: req.session.user.id });
  if (!post) return redirectBack(req, res, { ok: false, error: 'Post not found or you do not own it.' });
  const wordLimits = await getWordLimits();
  const wordCount = countWords(body);
  const type = post.type === 'article' && wordCount < wordLimits.post ? 'post' : post.type;
  const wordLimit = post.replyTo ? MAX_REPLY_POST_WORDS : post.type === 'article' ? wordLimits.article : wordLimits.post;
  const existingWordCount = countWords(post.body);
  if (!body || (wordCount > wordLimit && wordCount > existingWordCount)) {
    const error = `${post.type === 'article' ? 'Articles' : 'Posts'} are limited to ${wordLimit} words.`;
    req.session.flash = { type: 'error', message: error };
    return redirectBack(req, res, { ok: false, error });
  }
  // Compare-and-set on the revision: the text is only written if nobody saved in between.
  const currentRevision = post.revision || 0;
  const submittedRevision = parseRevision(req.body.revision);
  const conflict = async () => {
    // If the text already stored is exactly what was sent, an earlier try of this same save got through (the
    // reply was lost, or the person retried after a timeout): that is a success, not a conflict.
    const latest = await Post.findById(post._id).select('body revision').lean();
    const latestRevision = latest ? (latest.revision || 0) : currentRevision;
    if (latest && latest.body === body) {
      if (wantsJson) return res.json({ ok: true, edited: true, revision: latestRevision, alreadySaved: true });
      return res.redirect(`/posts/${post._id}`);
    }
    const error = 'This post was changed somewhere else, so your save was not applied. Reload to see the latest text.';
    if (wantsJson) return res.status(409).json({ ok: false, conflict: true, revision: latestRevision, error });
    req.session.flash = { type: 'error', message: error };
    return res.redirect(`/posts/${post._id}/edit`);
  };
  if (submittedRevision !== null && submittedRevision !== currentRevision) return conflict();
  const updated = await Post.findOneAndUpdate(
    { _id: post._id, author: req.session.user.id, revision: currentRevision === 0 ? { $in: [0, null] } : currentRevision },
    { $set: { body, type }, $inc: { revision: 1 } },
    { new: true }
  ).select('revision');
  if (!updated) return conflict();
  if (wantsJson) return res.json({ ok: true, edited: true, revision: updated.revision });
  return res.redirect(`/posts/${post._id}`);
};

exports.editPostPage = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).render('pages/not-found', { title: 'Post not found' });
  const post = await Post.findOne({ _id: req.params.id, author: req.session.user.id })
    .populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt')
    .populate('community', 'name slug isPrivate')
    .lean();
  if (!post) {
    req.session.flash = { type: 'error', message: 'Post not found or you do not own it.' };
    return res.redirect(`/posts/${req.params.id}`);
  }
  const limits = await getWordLimits();
  res.render('pages/post-compose', {
    title: 'Edit post',
    pagePath: `/posts/${post._id}/edit`,
    noIndex: true,
    editorMode: 'edit',
    post,
    sourcePost: post,
    wordLimit: post.replyTo ? MAX_REPLY_POST_WORDS : post.type === 'article' ? limits.article : limits.post
  });
};

exports.deletePost = async (req, res) => {
  const post = await Post.findOneAndDelete({ _id: req.params.id, author: req.session.user.id });
  if (!post) return redirectBack(req, res, { ok: false, error: 'Post not found or you do not own it.' });
  await Comment.deleteMany({ post: post._id });
  return redirectBack(req, res, { deleted: true });
};

function renderPartial(res, view, data) {
  return new Promise((resolve, reject) => res.render(view, data, (error, html) => (error ? reject(error) : resolve(html))));
}

exports.comment = async (req, res) => {
  const restriction = await checkPostingRestriction(req.session.user.id);
  if (restriction) return redirectBack(req, res, { ok: false, error: restriction });
  const body = String(req.body.body || '').trim();
  const gif = gifFromBody(req.body);
  const post = await Post.findById(req.params.id);
  if (!(await canAccessPost(post, req.session.user.id)) || (!body && !gif) || body.length > 2000) return redirectBack(req, res, { ok: false, error: 'Add a comment (up to 2,000 characters) or pick a GIF.' });
  let parent = null;
  let quotedComment = null;
  const requestedQuote = req.body.quotedComment;
  if (requestedQuote && /^[a-f\d]{24}$/i.test(String(requestedQuote))) {
    quotedComment = await Comment.findOne({ _id: requestedQuote, post: post._id }).select('_id').lean();
  }
  let replyRecipient = null;
  const requestedParent = req.body.parent;
  if (requestedParent) {
    // A reply's parent must be a comment on this same post.
    const parentComment = /^[a-f\d]{24}$/i.test(String(requestedParent))
      ? await Comment.findOne({ _id: requestedParent, post: post._id }).select('author').lean()
      : null;
    if (!parentComment) return redirectBack(req, res, { ok: false, error: 'That comment is no longer available.' });
    parent = requestedParent;
    replyRecipient = parentComment.author;
  }
  let comment;
  try {
    comment = await Comment.create({ post: post._id, author: req.session.user.id, body, parent, quotedComment: quotedComment?._id || null, ...(gif ? { gif } : {}) });
  } catch (error) {
    throw error;
  }
  if (String(post.author) !== String(req.session.user.id)) {
    rewardWavesForAction({ userId: req.session.user.id, action: 'comment', referenceType: 'comment', referenceId: comment._id })
      .catch((error) => logger.error('Could not award Waves for comment', error));
  }
  post.commentsCount += 1;
  await post.save();
  await recordInterestInteraction(req.session.user.id, post._id, 'comment');
  if (String(post.author) !== String(req.session.user.id)) {
    rewardWavesForAction({ userId: post.author, actorId: req.session.user.id, action: 'receivedComment', referenceType: 'post-comment', referenceId: post._id })
      .catch((error) => logger.error('Could not award Waves for received comment', error));
  }
  await notify(replyRecipient || post.author, req.session.user.id, parent ? 'reply' : 'comment', parent ? 'replied to your comment.' : 'commented on your post.', post._id, post.community, req.session.user.name, `/posts/${post._id}?focusComment=${comment._id}#comment-${comment._id}`, comment._id);
  if (body) await notifyMentionedUsers(body, req.session.user.id, post._id, post.community, 'mentioned you in a comment.', { commentId: comment._id, url: `/posts/${post._id}?focusComment=${comment._id}#comment-${comment._id}` });
  // Streak/badges for the commenter, and the one-time "first reply" email for the post's author.
  recordContribution(req.session.user.id, { kind: 'comment' });
  handleReplyReceived({ postId: post._id, postAuthorId: post.author, replierId: req.session.user.id, replierName: req.session.user.name, replyText: body });
  if (req.get('X-Requested-With') === 'XMLHttpRequest') {
    // Send the finished comment back as HTML so the page can drop it into the
    // thread without reloading.
    await comment.populate({ path: 'quotedComment', select: 'body author', populate: { path: 'author', select: 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt' } });
    const node = { ...comment.toObject(), author: { _id: req.session.user.id, name: req.session.user.name, profilePicture: req.session.user.profilePicture, equippedAvatarCosmetic: res.locals.currentUser?.equippedAvatarCosmetic || '', equippedAvatarCosmeticExpiresAt: res.locals.currentUser?.equippedAvatarCosmeticExpiresAt || null }, children: [] };
    const canPinComments = [post.author, ...(post.coAuthors || [])].some((id) => String(id) === String(req.session.user.id));
    const html = await renderPartial(res, 'partials/comment-node', { node, depth: parent ? 1 : 0, postId: post._id, postAuthorId: post.author, amaEnabled: !!post.ama?.enabled, csrfToken: res.locals.csrfToken, canReply: true, canPinComments });
    return res.json({ ok: true, html: html.trim(), id: comment._id, parent, commentsCount: post.commentsCount });
  }
  res.redirect(`${req.get('referer') || '/dashboard'}#post-${post._id}`);
};

exports.editComment = async (req, res) => {
  const body = req.body.body?.trim();
  const comment = await Comment.findOne({ _id: req.params.id, author: req.session.user.id });
  if (!comment) return redirectBack(req, res, { ok: false, error: 'Comment not found or you do not own it.' });
  if (!body || body.length > 2000) return redirectBack(req, res, { ok: false, error: 'Comment must be between 1 and 2,000 characters.' });
  comment.body = body;
  await comment.save();
  return redirectBack(req, res, { edited: true });
};

exports.deleteComment = async (req, res) => {
  const comment = await Comment.findOneAndDelete({ _id: req.params.id, author: req.session.user.id });
  if (!comment) return redirectBack(req, res, { ok: false, error: 'Comment not found or you do not own it.' });
  const descendants = await Comment.deleteMany({ parent: comment._id });
  const post = await Post.findById(comment.post);
  if (post) {
    if (post.pinnedComment && (
      String(post.pinnedComment) === String(comment._id)
      || await Comment.exists({ _id: post.pinnedComment, parent: comment._id })
    )) post.pinnedComment = null;
    post.commentsCount = Math.max(0, (post.commentsCount || 0) - 1 - descendants.deletedCount);
    await post.save();
  }
  return redirectBack(req, res, { deleted: true });
};

exports.toggleCommentLike = async (req, res) => {
  const comment = await Comment.findById(req.params.id).populate('post', 'author status community');
  if (!comment || !(await canAccessPost(comment.post, req.session.user.id))) return redirectBack(req, res, { ok: false });
  const alreadyLiked = comment.likes.some((id) => String(id) === String(req.session.user.id));
  if (alreadyLiked) comment.likes.pull(req.session.user.id);
  else comment.likes.addToSet(req.session.user.id);
  await comment.save();
  return redirectBack(req, res, { liked: !alreadyLiked, likes: comment.likes.length });
};

// The post author's own "special like" on a comment - like a creator heart on
// YouTube. Only the post's author can set it; it is separate from ordinary
// likes and notifies the comment's author.
exports.toggleAuthorHeart = async (req, res) => {
  const comment = await Comment.findById(req.params.id).populate('post', 'author status community');
  if (!comment || !comment.post || !(await canAccessPost(comment.post, req.session.user.id))) return redirectBack(req, res, { ok: false });
  if (String(comment.post.author) !== String(req.session.user.id)) return redirectBack(req, res, { ok: false, error: 'Only the post author can heart a comment.' });
  comment.heartedByAuthor = !comment.heartedByAuthor;
  await comment.save();
  if (comment.heartedByAuthor) await notify(comment.author, req.session.user.id, 'comment', 'hearted your comment.', comment.post._id, comment.post.community, req.session.user.name, `/posts/${comment.post._id}`);
  return redirectBack(req, res, { hearted: comment.heartedByAuthor });
};

exports.togglePinnedComment = async (req, res) => {
  const comment = await Comment.findById(req.params.id).populate('post', 'author coAuthors status community pinnedComment');
  if (!comment || !comment.post || !(await canAccessPost(comment.post, req.session.user.id))) return redirectBack(req, res, { ok: false });
  const publishers = [comment.post.author, ...(comment.post.coAuthors || [])];
  if (!publishers.some((id) => String(id) === String(req.session.user.id))) {
    return redirectBack(req, res, { ok: false, error: 'Only a post publisher can pin a comment.' });
  }
  const isPinned = String(comment.post.pinnedComment || '') === String(comment._id);
  comment.post.pinnedComment = isPinned ? null : comment._id;
  await comment.post.save();
  return redirectBack(req, res, { pinned: !isPinned, pinnedComment: isPinned ? null : String(comment._id) });
};

exports.toggleCommentReaction = async (req, res) => {
  const comment = await Comment.findById(req.params.id).populate('post', 'author status community');
  if (!comment || !comment.post || !(await canAccessPost(comment.post, req.session.user.id))) return redirectBack(req, res, { ok: false });
  const result = toggleReaction(comment.reactions.map((entry) => entry.toObject()), req.body.emoji, req.session.user.id);
  if (!result) return redirectBack(req, res, { ok: false, error: 'Unsupported reaction.' });
  comment.set('reactions', result.reactions);
  await comment.save();
  if (result.reacted) await notify(comment.author, req.session.user.id, 'comment', `reacted ${req.body.emoji} to your comment.`, comment.post._id, comment.post.community, req.session.user.name, `/posts/${comment.post._id}`);
  return redirectBack(req, res, { ok: true, reactions: result.summary });
};

exports.toggleAma = async (req, res) => {
  const post = await Post.findById(req.params.id);
  if (!post || String(post.author) !== String(req.session.user.id)) return redirectBack(req, res, { ok: false, error: 'Only the host can manage this AMA.' });
  const enabled = req.body.enabled === 'true' || req.body.enabled === 'on';
  post.ama.enabled = enabled;
  if (enabled) {
    post.ama.startedAt = new Date();
    post.ama.endedAt = undefined;
  } else {
    post.ama.endedAt = new Date();
  }
  await post.save();
  return redirectBack(req, res, { amaEnabled: enabled });
};

exports.answerAmaComment = async (req, res) => {
  const answer = String(req.body.answer || '').trim().slice(0, 4000);
  const comment = await Comment.findById(req.params.id).populate('post', 'author ama');
  if (!comment || !comment.post || String(comment.post.author) !== String(req.session.user.id)) return redirectBack(req, res, { ok: false, error: 'Only the AMA host can answer this question.' });
  if (!comment.post.ama?.enabled) return redirectBack(req, res, { ok: false, error: 'This AMA is not active.' });
  if (!answer) return redirectBack(req, res, { ok: false, error: 'Add a public answer.' });
  comment.answeredByHost = true;
  comment.hostAnswer = answer;
  await comment.save();
  return redirectBack(req, res, { answered: true });
};

exports.toggleFollowTopic = async (req, res) => {
  const topic = String(req.params.topic || req.body.topic || '').trim().toLowerCase().replace(/^#/, '').replace(/[^a-z0-9_-]/g, '').slice(0, 40);
  if (!topic) return redirectBack(req, res, { ok: false });
  const user = await User.findById(req.session.user.id);
  if (!user) return redirectBack(req, res, { ok: false });
  const exists = user.followedTopics.some((tag) => String(tag).toLowerCase() === topic);
  if (exists) user.followedTopics.pull(topic); else user.followedTopics.addToSet(topic);
  await user.save();
  return redirectBack(req, res, { followedTopic: !exists, topic });
};

exports.toggleDiscussionPreference = async (req, res) => {
  const post = await Post.findById(req.params.id).select('_id');
  if (!post) return redirectBack(req, res, { ok: false });
  const user = await User.findById(req.session.user.id);
  if (!user) return redirectBack(req, res, { ok: false });
  const action = req.params.action;
  if (action === 'follow') {
    const exists = user.followedDiscussions.some((id) => String(id) === String(post._id));
    if (exists) user.followedDiscussions.pull(post._id); else user.followedDiscussions.addToSet(post._id);
    await user.save();
    return redirectBack(req, res, { followingDiscussion: !exists });
  }
  if (action === 'mute') {
    const exists = user.mutedDiscussions.some((id) => String(id) === String(post._id));
    if (exists) user.mutedDiscussions.pull(post._id); else user.mutedDiscussions.addToSet(post._id);
    await user.save();
    return redirectBack(req, res, { mutedDiscussion: !exists });
  }
  if (action === 'hide') {
    const exists = user.hiddenPosts.some((id) => String(id) === String(post._id));
    if (exists) user.hiddenPosts.pull(post._id); else user.hiddenPosts.addToSet(post._id);
    await user.save();
    return redirectBack(req, res, { hiddenPost: !exists });
  }
  return redirectBack(req, res, { ok: false });
};

exports.toggleBookmark = async (req, res) => {
  const post = await Post.findById(req.params.id).select('author status community').lean();
  if (!(await canAccessPost(post, req.session.user.id))) {
    if (req.get('X-Requested-With') === 'XMLHttpRequest') return res.status(404).json({ ok: false, error: 'That post is no longer available.' });
    return redirectBack(req, res, { ok: false });
  }
  const user = await User.findById(req.session.user.id);
  if (!user) {
    if (req.get('X-Requested-With') === 'XMLHttpRequest') return res.status(401).json({ ok: false, error: 'Sign in again to save posts.' });
    return redirectBack(req, res);
  }
  const collectionId = req.body.collectionId;
  const collection = collectionId ? user.postCollections.id(collectionId) : null;
  if (collectionId && !collection) {
    if (req.get('X-Requested-With') === 'XMLHttpRequest') return res.status(404).json({ ok: false, error: 'That collection no longer exists.' });
    return redirectBack(req, res, { ok: false, error: 'That collection no longer exists.' });
  }
  const exists = user.bookmarks.some((id) => String(id) === req.params.id);
  if (collection) {
    const add = req.body.add === 'true' || req.body.add === 'on';
    if (add) {
      collection.postIds.addToSet(req.params.id);
      user.bookmarks.addToSet(req.params.id);
    } else {
      collection.postIds.pull(req.params.id);
    }
  } else if (req.body.saved !== undefined) {
    const saved = req.body.saved === 'true' || req.body.saved === 'on';
    if (saved) {
      user.bookmarks.addToSet(req.params.id);
    } else {
      user.bookmarks.pull(req.params.id);
      user.postCollections.forEach((entry) => entry.postIds.pull(req.params.id));
    }
  } else if (exists) {
    user.bookmarks.pull(req.params.id);
    user.postCollections.forEach((collection) => collection.postIds.pull(req.params.id));
  } else {
    user.bookmarks.addToSet(req.params.id);
  }
  await user.save();
  const bookmarked = user.bookmarks.some((id) => String(id) === req.params.id);
  if (!exists && bookmarked) await recordInterestInteraction(req.session.user.id, req.params.id, 'save');
  else if (exists && !bookmarked) await removeInterestInteraction(req.session.user.id, req.params.id, 'save');
  redirectBack(req, res, {
    bookmarked,
    collectionIds: user.postCollections
      .filter((entry) => entry.postIds.some((id) => String(id) === req.params.id))
      .map((entry) => String(entry._id)),
    collections: user.postCollections.map((entry) => ({ id: String(entry._id), name: entry.name, count: entry.postIds.length })),
    ...(collection ? {
      collectionId: String(collection._id),
      inCollection: collection.postIds.some((id) => String(id) === req.params.id),
      collectionCount: collection.postIds.length
    } : {})
  });
};

exports.createPostCollection = async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 40);
  if (!name) {
    if (req.get('X-Requested-With') === 'XMLHttpRequest') return res.status(400).json({ ok: false, error: 'Collection name is required.' });
    return redirectBack(req, res, { ok: false, error: 'Collection name is required.' });
  }
  const user = await User.findById(req.session.user.id);
  if (!user) {
    if (req.get('X-Requested-With') === 'XMLHttpRequest') return res.status(401).json({ ok: false, error: 'Sign in again to manage collections.' });
    return redirectBack(req, res, { ok: false });
  }
  if ((user.postCollections || []).length >= 50) {
    if (req.get('X-Requested-With') === 'XMLHttpRequest') return res.status(400).json({ ok: false, error: 'Collection limit reached.' });
    return redirectBack(req, res, { ok: false, error: 'Collection limit reached.' });
  }
  const postId = req.body.postId;
  const post = postId ? await Post.findById(postId).select('author status community').lean() : null;
  if (postId && !(await canAccessPost(post, req.session.user.id))) {
    if (req.get('X-Requested-With') === 'XMLHttpRequest') return res.status(404).json({ ok: false, error: 'That post is no longer available.' });
    return redirectBack(req, res, { ok: false, error: 'That post is no longer available.' });
  }
  const collectionData = { name, postIds: post ? [post._id] : [], createdAt: new Date(), updatedAt: new Date() };
  user.postCollections.push(collectionData);
  const addedBookmark = Boolean(post && !user.bookmarks.some((id) => String(id) === String(post._id)));
  if (addedBookmark) {
    user.bookmarks.addToSet(post._id);
  }
  await user.save();
  if (addedBookmark) await recordInterestInteraction(req.session.user.id, post._id, 'save');
  if (req.get('X-Requested-With') === 'XMLHttpRequest') {
    const collection = user.postCollections[user.postCollections.length - 1];
    return res.json({
      ok: true,
      collection: { id: String(collection._id), name: collection.name, postIds: collection.postIds.map(String), count: collection.postIds.length },
      bookmarked: post ? user.bookmarks.some((id) => String(id) === String(post._id)) : undefined
    });
  }
  redirectBack(req, res, { ok: true });
};

exports.renamePostCollection = async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 40);
  const user = await User.findById(req.session.user.id);
  const collection = user?.postCollections?.id(req.params.collectionId);
  if (!name || !collection) {
    if (req.get('X-Requested-With') === 'XMLHttpRequest') return res.status(collection ? 400 : 404).json({ ok: false, error: collection ? 'Collection name is required.' : 'That collection no longer exists.' });
    return redirectBack(req, res, { ok: false });
  }
  collection.name = name;
  collection.updatedAt = new Date();
  await user.save();
  if (req.get('X-Requested-With') === 'XMLHttpRequest') return res.json({ ok: true, collection: { id: String(collection._id), name: collection.name } });
  redirectBack(req, res, { ok: true });
};

exports.deletePostCollection = async (req, res) => {
  const user = await User.findById(req.session.user.id);
  const collection = user?.postCollections?.id(req.params.collectionId);
  if (!collection) {
    if (req.get('X-Requested-With') === 'XMLHttpRequest') return res.status(404).json({ ok: false, error: 'That collection no longer exists.' });
    return redirectBack(req, res, { ok: false });
  }
  user.postCollections.pull(collection._id);
  await user.save();
  if (req.get('X-Requested-With') === 'XMLHttpRequest') return res.json({ ok: true, collectionId: req.params.collectionId });
  redirectBack(req, res, { ok: true });
};

exports.setPostCollectionMembership = async (req, res) => {
  const user = await User.findById(req.session.user.id);
  const collection = user?.postCollections?.id(req.params.collectionId);
  const post = await Post.findById(req.params.postId).select('_id author status community').lean();
  if (!collection || !post || !(await canAccessPost(post, req.session.user.id))) return redirectBack(req, res, { ok: false });
  const add = req.body.add === 'true' || req.body.add === 'on';
  const wasBookmarked = user.bookmarks.some((id) => String(id) === String(post._id));
  if (add) {
    if (!wasBookmarked) user.bookmarks.addToSet(req.params.postId);
    collection.postIds.addToSet(req.params.postId);
  } else collection.postIds.pull(req.params.postId);
  collection.updatedAt = new Date();
  await user.save();
  if (add && !wasBookmarked) await recordInterestInteraction(req.session.user.id, post._id, 'save');
  redirectBack(req, res, { ok: true });
};

// Copying the link or using the phone's share sheet does NOT count as a share:
// only sending a post to a person or group inside Crowdwide does (see
// shareController.send). This endpoint just hands back the public link.
exports.share = async (req, res) => {
  const existing = await Post.findById(req.params.id).select('author status community sharesCount');
  if (!(await canAccessPost(existing, req.session.user.id))) return redirectBack(req, res, { ok: false });
  if (req.get('X-Requested-With') !== 'XMLHttpRequest') return redirectBack(req, res);
  res.json({ url: `${process.env.APP_URL || 'http://localhost:3000'}/posts/${req.params.id}`, shares: existing.sharesCount || 0 });
};

exports.votePoll = async (req, res) => {
  const post = await Post.findById(req.params.id);
  const optionIndex = Number(req.body.optionIndex);
  const userId = req.session.user.id;
  if (!Number.isInteger(optionIndex) || optionIndex < 0 || !(await canAccessPost(post, userId)) || !post.poll?.options?.[optionIndex]) {
    return redirectBack(req, res, { ok: false, error: 'That poll is unavailable.' });
  }
  const now = new Date();
  if (post.poll.closedAt || (post.poll.endsAt && new Date(post.poll.endsAt) <= now)) {
    return redirectBack(req, res, { ok: false, error: 'This poll has closed. The final results are shown below.' });
  }
  const alreadyVoted = post.poll.options.some((option) => (option.votes || []).some((id) => String(id?._id || id) === String(userId)));
  if (alreadyVoted) return redirectBack(req, res, { voted: false, alreadyVoted: true });

  // Keep the deadline and one-vote rule atomic: a request that reaches MongoDB
  // after the closing time cannot slip through using an earlier in-memory read.
  const updated = await Post.findOneAndUpdate({
    _id: post._id,
    status: 'published',
    [`poll.options.${optionIndex}.label`]: { $exists: true },
    'poll.options.votes': { $ne: userId },
    'poll.closedAt': null,
    $or: [
      { 'poll.endsAt': { $exists: false } },
      { 'poll.endsAt': null },
      { 'poll.endsAt': { $gt: now } }
    ]
  }, { $addToSet: { [`poll.options.${optionIndex}.votes`]: userId } }, { new: true });
  if (!updated) {
    const latest = await Post.findById(req.params.id).select('poll status').lean();
    if (latest?.poll?.closedAt || (latest?.poll?.endsAt && new Date(latest.poll.endsAt) <= new Date())) {
      return redirectBack(req, res, { ok: false, error: 'This poll has closed. The final results are shown below.' });
    }
    const latestAlreadyVoted = latest?.poll?.options?.some((option) => (option.votes || []).some((id) => String(id?._id || id) === String(userId)));
    if (latestAlreadyVoted) return redirectBack(req, res, { voted: false, alreadyVoted: true });
    return redirectBack(req, res, { ok: false, error: 'Your vote could not be saved. Please refresh and try again.' });
  }
  await recordInterestInteraction(userId, post._id, 'pollVote');
  return redirectBack(req, res, { voted: true });
};

exports.closePoll = async (req, res) => {
  const now = new Date();
  const post = await Post.findOneAndUpdate({
    _id: req.params.id,
    author: req.session.user.id,
    type: 'poll',
    status: 'published',
    'poll.closedAt': null,
    $or: [
      { 'poll.endsAt': { $exists: false } },
      { 'poll.endsAt': null },
      { 'poll.endsAt': { $gt: now } }
    ]
  }, { $set: { 'poll.closedAt': now } }, { new: true });
  if (!post) return redirectBack(req, res, { ok: false, error: 'This poll is already closed or is not yours to close.' });
  if (req.get('X-Requested-With') !== 'XMLHttpRequest') {
    req.session.flash = { type: 'success', message: 'Poll closed. Final results are now visible.' };
    return res.redirect(req.get('referer') || `/posts/${req.params.id}`);
  }
  return res.json({ ok: true, closed: true });
};

exports.updatePollDeadline = async (req, res) => {
  const rawDeadline = String(req.body.endsAt || '').trim();
  const endsAt = rawDeadline ? new Date(rawDeadline) : null;
  const now = new Date();
  if (!endsAt || Number.isNaN(endsAt.getTime()) || endsAt <= now) {
    return redirectBack(req, res, { ok: false, error: 'Choose a new poll closing time in the future.' });
  }
  const post = await Post.findOneAndUpdate({
    _id: req.params.id,
    author: req.session.user.id,
    type: 'poll',
    status: 'published',
    'poll.closedAt': null,
    $or: [
      { 'poll.endsAt': { $exists: false } },
      { 'poll.endsAt': null },
      { 'poll.endsAt': { $gt: now } }
    ]
  }, { $set: { 'poll.endsAt': endsAt } }, { new: true });
  if (!post) return redirectBack(req, res, { ok: false, error: 'This poll is already closed or is not yours to edit.' });
  req.session.flash = { type: 'success', message: 'Poll closing time updated.' };
  return res.redirect(req.get('referer') || `/posts/${req.params.id}`);
};

exports.toggleReaction = async (req, res) => {
  const reactionTypes = ['celebrate', 'insightful', 'support', 'funny'];
  const reaction = req.body.reaction;
  const post = await Post.findById(req.params.id);
  if (!(await canAccessPost(post, req.session.user.id)) || !reactionTypes.includes(reaction)) return redirectBack(req, res, { ok: false });
  const reactions = post.reactions?.toObject ? post.reactions.toObject() : { ...(post.reactions || {}) };
  const previousReaction = reactionTypes.find((type) =>
    (post.reactions?.[type] || []).some((id) => String(id) === String(req.session.user.id)));
  reactionTypes.forEach((type) => {
    const users = Array.isArray(reactions[type]) ? reactions[type].map(String) : [];
    reactions[type] = users.filter((id) => id !== String(req.session.user.id));
  });
  const hadReaction = (post.reactions?.[reaction] || []).some((id) => String(id) === String(req.session.user.id));
  if (!hadReaction) reactions[reaction].push(req.session.user.id);
  post.set('reactions', reactions);
  await post.save();
  if (previousReaction) await removeInterestInteraction(req.session.user.id, post._id, 'reaction');
  if (!hadReaction) await recordInterestInteraction(req.session.user.id, post._id, 'reaction');
  const counts = Object.fromEntries(reactionTypes.map((type) => [type, (reactions[type] || []).length]));
  return redirectBack(req, res, { reaction: hadReaction ? null : reaction, counts });
};

exports.replyPost = async (req, res) => {
  const source = await Post.findById(req.params.id).select('author status community body').lean();
  const body = req.body.body?.trim();
  const wordCount = countWords(body);
  if (!(await canAccessPost(source, req.session.user.id)) || !body || wordCount > MAX_REPLY_POST_WORDS) {
    const error = `Reply posts are limited to ${MAX_REPLY_POST_WORDS} words.`;
    req.session.flash = { type: 'error', message: error };
    return redirectBack(req, res, { ok: false, error });
  }
  if (source.community) {
    const community = await Community.findById(source.community).select('members bannedWords owner');
    if (!community || (String(community.owner) !== String(req.session.user.id) && !community.members.some((id) => String(id) === String(req.session.user.id)))) {
      const error = 'Join the community before replying to this post.';
      req.session.flash = { type: 'error', message: error };
      return redirectBack(req, res, { ok: false, error });
    }
    const bodyLower = body.toLowerCase();
    if ((community.bannedWords || []).some((word) => word && bodyLower.includes(word))) {
      const error = 'That reply contains a word this community has blocked.';
      req.session.flash = { type: 'error', message: error };
      return redirectBack(req, res, { ok: false, error });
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
  const reply = await Post.create({ author: req.session.user.id, body, contentWarning: req.body.contentWarning?.trim().slice(0, 120) || '', media, type: 'post', community: source.community, replyTo: source._id, hashtags: extractHashtags(body), status: 'published' });
  Post.updateOne({ _id: source._id }, { $inc: { replyPostsCount: 1 } })
    .catch((error) => logger.error('Reply-post count failed', error));
  refreshPersonalization(req.session.user.id);
  await notifyMentionedUsers(body, req.session.user.id, reply._id, reply.community);
  // The original author is told straight away, and the notification opens the reply itself.
  try {
    await notify(source.author, req.session.user.id, 'post_reply', 'replied to your post with a post.', reply._id, source.community, req.session.user.name, `/posts/${reply._id}`);
  } catch (error) {
    logger.error('Reply-with-post notification failed', error);
  }
  recordContribution(req.session.user.id, { kind: 'post', hashtags: reply.hashtags });
  handleReplyReceived({ postId: source._id, postAuthorId: source.author, replierId: req.session.user.id, replierName: req.session.user.name, replyText: body });
  if (req.get('X-Requested-With') === 'XMLHttpRequest') return res.json({ ok: true, reply: { id: reply._id, body: reply.body } });
  return res.redirect(`/posts/${source._id}`);
};

// Every post written as a reply to this post (the "replies with a post" list).
exports.replyPostsPage = async (req, res) => {
  const viewerId = req.session.user?.id;
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).render('pages/not-found', { title: 'Post not found' });
  const source = await Post.findOne({ _id: req.params.id, $or: [{ status: 'published' }, { author: viewerId || null }] })
    .select('body author status community type').populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean();
  const accessSource = source && { ...source, author: source.author?._id || source.author };
  if (!(await canAccessPost(accessSource, viewerId))) return res.status(404).render('pages/not-found', { title: 'Post not found' });
  const page = Math.max(1, Math.min(200, Number.parseInt(req.query.page, 10) || 1));
  const perPage = 20;
  let blockedIds = [];
  if (viewerId) blockedIds = (await User.findById(viewerId).select('blockedUsers').lean())?.blockedUsers || [];
  const [hiddenAuthorIds, restrictedCommunityIds] = viewerId ? [[], []] : await Promise.all([
    getHiddenAuthorIds(null),
    getRestrictedCommunityIds(null)
  ]);
  const filter = {
    replyTo: source._id,
    status: 'published',
    author: { $nin: [...blockedIds, ...hiddenAuthorIds] },
    ...(!viewerId ? {
      community: { $nin: restrictedCommunityIds },
      moderationStatus: { $ne: 'reported' }
    } : {})
  };
  const [rows, total, allReplyPostsTotal] = await Promise.all([
    Post.find(filter).sort({ createdAt: -1 }).skip((page - 1) * perPage).limit(perPage + 1)
      .populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').populate('community', 'name slug')
      .populate({ path: 'replyTo', select: 'body author', populate: { path: 'author', select: 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt' } }).lean(),
    Post.countDocuments(filter),
    Post.countDocuments({ replyTo: source._id, status: 'published' })
  ]);
  const hasMore = rows.length > perPage;
  const posts = await attachPollVoters(await attachReplyPostCounts(rows.slice(0, perPage)), viewerId);
  if (viewerId) {
    posts.forEach((post) => { post.liked = (post.likes || []).some((id) => String(id) === String(viewerId)); });
  }
  // Self-heal the counter shown on post cards when it has drifted (or never existed on old posts).
  Post.updateOne({ _id: source._id, replyPostsCount: { $ne: allReplyPostsTotal } }, { $set: { replyPostsCount: allReplyPostsTotal } })
    .catch((error) => logger.error('Reply-post count repair failed', error));
  const appUrl = String(res.locals.appUrl || process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
  const pagePath = `/posts/${source._id}/replies-with-posts`;
  const title = `Posts replying to ${source.author?.name || 'a Crowdwide member'} on Crowdwide`;
  const description = `Explore ${allReplyPostsTotal} ${allReplyPostsTotal === 1 ? 'post reply' : 'posts replying'} to ${source.author?.name || 'a Crowdwide member'}’s post on Crowdwide.`;
  return res.render('pages/post-replies', {
    title,
    description,
    source,
    posts,
    total,
    page,
    hasMore,
    pagePath,
    canonicalUrl: `${appUrl}${pagePath}`,
    noIndex: Boolean(viewerId) || total === 0 || page > 1,
    structuredData: !viewerId && total > 0 && page === 1 ? {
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
          position: index + 1,
          url: `${appUrl}/posts/${post._id}`,
          name: `Post by ${post.author?.name || 'Crowdwide member'}`
        }))
      }
    } : undefined
  });
};

exports.replyPostPage = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).render('pages/not-found', { title: 'Post not found' });
  const sourcePost = await Post.findById(req.params.id)
    .populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt')
    .populate('community', 'name slug')
    .lean();
  const accessPost = sourcePost && { ...sourcePost, community: sourcePost.community?._id || sourcePost.community };
  if (!(await canAccessPost(accessPost, req.session.user.id))) {
    req.session.flash = { type: 'error', message: 'That post is not available for a reply.' };
    return res.redirect('/dashboard');
  }
  res.render('pages/post-compose', {
    title: 'Reply with a post',
    pagePath: `/posts/${sourcePost._id}/reply`,
    noIndex: true,
    editorMode: 'reply',
    post: null,
    sourcePost,
    wordLimit: MAX_REPLY_POST_WORDS
  });
};

function buildCommentTree(comments) {
  const byId = new Map(comments.map((comment) => [String(comment._id), { ...comment, children: [] }]));
  const roots = [];
  byId.forEach((comment) => {
    if (comment.parent && byId.has(String(comment.parent))) {
      byId.get(String(comment.parent)).children.push(comment);
    } else {
      roots.push(comment);
    }
  });
  const assignPositions = (nodes, parentId = '') => nodes.forEach((node, index) => {
    node.originalParentId = parentId;
    node.originalIndex = index;
    assignPositions(node.children, String(node._id));
  });
  assignPositions(roots);
  return roots;
}

function movePinnedCommentToRoots(commentTree, pinnedCommentId) {
  if (!pinnedCommentId) return commentTree;
  let pinnedComment = null;
  const detachPinnedComment = (nodes, parentId = '') => {
    const index = nodes.findIndex((node) => String(node._id) === String(pinnedCommentId));
    if (index !== -1) {
      [pinnedComment] = nodes.splice(index, 1);
      pinnedComment.isPinned = true;
      return true;
    }
    return nodes.some((node) => detachPinnedComment(node.children, String(node._id)));
  };
  detachPinnedComment(commentTree);
  return pinnedComment ? [pinnedComment, ...commentTree] : commentTree;
}
exports.movePinnedCommentToRoots = movePinnedCommentToRoots;

const { shouldCount: shouldCountView } = require('../utils/viewDedupe');

async function relatedPostsFor(post, viewerId, blockedIds) {
  const tags = (post.hashtags || []).slice(0, 12);
  const sourceCommunity = post.community?._id || post.community;
  const sourceAuthor = post.author?._id || post.author;
  const matchAny = [];
  if (tags.length) matchAny.push({ hashtags: { $in: tags } });
  if (sourceCommunity) matchAny.push({ community: sourceCommunity });
  if (sourceAuthor) matchAny.push({ author: sourceAuthor });
  if (!matchAny.length) return [];

  const [restrictedCommunities, hiddenAuthors] = await Promise.all([
    getRestrictedCommunityIds(viewerId),
    getHiddenAuthorIds(viewerId)
  ]);
  const candidates = await Post.find({
    status: 'published',
    _id: { $ne: post._id },
    moderationStatus: { $ne: 'reported' },
    community: { $nin: restrictedCommunities },
    author: { $nin: [...blockedIds, ...hiddenAuthors] },
    $or: matchAny
  }).select('_id hashtags community author type createdAt').sort({ createdAt: -1 }).limit(80).lean();

  const tagSet = new Set(tags.map((tag) => String(tag).toLowerCase()));
  const communityId = String(sourceCommunity || '');
  const authorId = String(sourceAuthor || '');
  const relevance = (candidate) => (candidate.hashtags || []).reduce((score, tag) => score + (tagSet.has(String(tag).toLowerCase()) ? 3 : 0), 0)
    + (communityId && String(candidate.community) === communityId ? 2 : 0)
    + (authorId && String(candidate.author) === authorId ? 1 : 0)
    + (candidate.type === post.type ? 0.5 : 0);
  const ranked = candidates.sort((a, b) => relevance(b) - relevance(a) || new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 6);
  return loadPagePosts(ranked.map((candidate) => ({ id: String(candidate._id), source: 'Related to this read' })), {
    _id: viewerId || 'guest',
    bookmarks: []
  });
}

exports.postDetail = async (req, res) => {
  const viewerId = req.session.user?.id;
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).render('pages/not-found', { title: 'Post not found' });
  const existing = await Post.findOne({ _id: req.params.id, $or: [{ status: 'published' }, { author: viewerId || null }] }).select('author status community').lean();
  if (!(await canAccessPost(existing, viewerId))) return res.status(404).render('pages/not-found', { title: 'Post not found' });
  const countView = shouldCountView('post', String(req.params.id), req) && String(existing.author) !== String(viewerId || '');
  let post = await Post.findByIdAndUpdate(req.params.id, countView ? { $inc: { viewsCount: 1 } } : {}, { new: true })
    .populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt')
    .populate('coAuthors', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt')
    .populate('community', 'name slug')
    .populate({ path: 'quotedPost', select: 'body author', populate: { path: 'author', select: 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt' } })
    .populate({ path: 'replyTo', select: 'body author', populate: { path: 'author', select: 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt' } })
    .lean();
  if (!post) return res.status(404).render('pages/not-found', { title: 'Post not found' });
  [post] = await attachPollVoters([post], viewerId);
  post.replyPostsCount = await Post.countDocuments({ replyTo: post._id, status: 'published' });
  let blockedIds = [];
  let postModerationRole = null;
  let viewerAdFree = false;
  let followedTopics = [];
  let postCollections = [];
  if (viewerId) {
    const viewer = await User.findById(viewerId).select('bookmarks postCollections blockedUsers followedTopics role adFreeUntil').lean();
    viewerAdFree = isAdFree(viewer);
    post.liked = (post.likes || []).some((id) => String(id) === String(viewerId));
    post.bookmarked = (viewer?.bookmarks || []).some((id) => String(id) === String(post._id));
    post.collectionIds = (viewer?.postCollections || [])
      .filter((collection) => (collection.postIds || []).some((id) => String(id) === String(post._id)))
      .map((collection) => String(collection._id));
    postCollections = viewer?.postCollections || [];
    followedTopics = (viewer?.followedTopics || []).map(String);
    blockedIds = (viewer?.blockedUsers || []).map(String);
    if (['admin', 'moderator'].includes(viewer?.role)
      && !(viewer.role === 'moderator' && String(post.author?._id || post.author) === String(viewerId))) {
      postModerationRole = viewer.role;
    }
    // Log the open for feed personalization (what this person reads, not
    // just what they like/comment on) - skip their own posts, those don't
    // tell us anything about outside interests. Most-recent-first, capped
    // at 60 so the array never grows unbounded. Fire-and-forget: a slow or
    // failed write here should never hold up or break the page render.
    if (String(post.author?._id || post.author) !== String(viewerId)) {
      User.updateOne({ _id: viewerId }, { $pull: { recentViews: { post: post._id } } }).catch(() => {}).finally(() => {
        User.updateOne({ _id: viewerId }, { $push: { recentViews: { $each: [{ post: post._id, viewedAt: new Date() }], $position: 0, $slice: 20 } } }).catch(() => {});
      });
      if (countView) {
        recordInterestInteraction(viewerId, post._id, 'open').catch((error) => {
          logger.warn('Could not record feed interest open', error);
        });
      }
    }
  }
  const totalComments = await Comment.countDocuments({ post: post._id });
  const commentPageSize = 15;
  const commentFilter = {
    post: post._id, parent: null,
    ...(post.pinnedComment ? { _id: { $ne: post.pinnedComment } } : {}),
    ...(blockedIds.length ? { author: { $nin: blockedIds } } : {})
  };
  const rootCandidates = await Comment.find(commentFilter).sort({ createdAt: -1, _id: -1 }).limit(commentPageSize + 1)
    .populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt')
    .populate({ path: 'quotedComment', select: 'body author', populate: { path: 'author', select: 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt' } }).lean();
  const hasMoreComments = rootCandidates.length > commentPageSize;
  const rootRows = rootCandidates.slice(0, commentPageSize);
  const visibleRoots = rootRows;
  const rootIds = visibleRoots.map((comment) => comment._id);
  const replyCounts = rootIds.length ? await Comment.aggregate([
    { $match: { parent: { $in: rootIds } } },
    { $group: { _id: '$parent', count: { $sum: 1 } } }
  ]) : [];
  const replyCountByParent = new Map(replyCounts.map((row) => [String(row._id), row.count]));
  visibleRoots.forEach((comment) => { comment.childrenCount = replyCountByParent.get(String(comment._id)) || 0; comment.children = []; if (String(comment._id) === String(post.pinnedComment || '')) comment.isPinned = true; });
  const pinnedComment = post.pinnedComment ? await Comment.findOne({ _id: post.pinnedComment, post: post._id })
    .populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt')
    .populate({ path: 'quotedComment', select: 'body author', populate: { path: 'author', select: 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt' } }).lean() : null;
  if (pinnedComment && !visibleRoots.some((comment) => String(comment._id) === String(pinnedComment._id))
    && !blockedIds.includes(String(pinnedComment.author?._id))) {
    pinnedComment.isPinned = true;
    pinnedComment.childrenCount = await Comment.countDocuments({ parent: pinnedComment._id, ...(blockedIds.length ? { author: { $nin: blockedIds } } : {}) });
    pinnedComment.children = [];
    visibleRoots.unshift(pinnedComment);
  }
  // When arriving from a comment notification, include that comment and its ancestor
  // chain even when the thread is outside the first page or several levels deep.
  const focusCommentId = String(req.query.focusComment || '');
  if (isCommentObjectId(focusCommentId)) {
    const focusedPath = [];
    let cursorId = focusCommentId;
    const seen = new Set();
    while (cursorId && focusedPath.length < 24 && !seen.has(cursorId)) {
      seen.add(cursorId);
      const row = await Comment.findOne({ _id: cursorId, post: post._id })
        .populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt')
        .populate({ path: 'quotedComment', select: 'body author', populate: { path: 'author', select: 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt' } }).lean();
      if (!row || blockedIds.includes(String(row.author?._id || row.author))) break;
      focusedPath.push(row);
      cursorId = row.parent ? String(row.parent) : '';
    }
    if (focusedPath.length) {
      const focusedTree = buildCommentTree(focusedPath.reverse());
      const focusedRoot = focusedTree[0];
      const existingRoot = visibleRoots.findIndex((row) => String(row._id) === String(focusedRoot._id));
      const assignPathCounts = async (nodes) => {
        await Promise.all(nodes.map(async (node) => {
          node.childrenCount = await Comment.countDocuments({
            parent: node._id,
            ...(blockedIds.length ? { author: { $nin: blockedIds } } : {})
          });
          await assignPathCounts(node.children || []);
        }));
      };
      await assignPathCounts(focusedTree);
      if (existingRoot >= 0) visibleRoots.splice(existingRoot, 1);
      visibleRoots.unshift(focusedRoot);
    }
  }
  const comments = visibleRoots;
  const lastRoot = rootRows[rootRows.length - 1];
  const nextCommentCursor = lastRoot ? { date: new Date(lastRoot.createdAt).toISOString(), id: String(lastRoot._id) } : null;
  let relatedPosts = [];
  try {
    relatedPosts = await relatedPostsFor(post, viewerId, blockedIds);
  } catch (error) {
    logger.warn('Related posts could not be loaded', error);
  }
  const commentTree = comments;
  const canPinComments = viewerId && [post.author?._id, ...(post.coAuthors || []).map((publisher) => publisher?._id)]
    .some((id) => String(id) === String(viewerId));
  const postType = post.type === 'article' ? 'Article' : post.type === 'poll' ? 'Poll' : 'Post';
  const summary = post.type === 'poll' ? post.poll?.question || post.body : post.body;
  const description = preview(summary, 160);
  const appUrl = String(res.locals.appUrl || process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
  const pageUrl = `${appUrl}/posts/${post._id}`;
  const articleHeadline = preview(String(post.body || '').split(/\r?\n/).find((line) => line.trim()) || '', 72) || 'Article';
  const title = post.type === 'article'
    ? `${articleHeadline} · Article`
    : `${postType} by ${post.author?.name || 'Crowdwide member'}`;
  const structuredData = {
    '@context': 'https://schema.org',
    '@type': post.type === 'article' ? 'Article' : 'SocialMediaPosting',
    headline: title,
    description,
    datePublished: new Date(post.createdAt).toISOString(),
    author: { '@type': 'Person', name: post.author?.name || 'Crowdwide member' },
    mainEntityOfPage: pageUrl,
    publisher: { '@type': 'Organization', name: 'Crowdwide', url: appUrl }
  };
  const imagePath = post.media?.find((media) => media.kind === 'image')?.url;
  const ogImage = imagePath?.startsWith('https://') || imagePath?.startsWith('http://')
    ? imagePath
    : imagePath?.startsWith('/') ? `${appUrl}${imagePath}` : undefined;
  res.render('pages/post-detail', {
    title,
    description,
    pagePath: `/posts/${post._id}`,
    canonicalUrl: pageUrl,
    ogType: post.type === 'article' ? 'article' : 'website',
    ogImage,
    ogImageLarge: Boolean(ogImage),
    ogImageAlt: ogImage ? (post.media?.find((media) => media.kind === 'image')?.alt || `Image from ${title}`) : undefined,
    ogArticleAuthor: post.type === 'article' ? post.author?.name : undefined,
    ogPublishedTime: post.type === 'article' ? new Date(post.createdAt).toISOString() : undefined,
    structuredData,
    noIndex: false,
    post,
    relatedPosts,
    postCollections,
    followedTopics,
    showPostAd: !viewerAdFree,
    showThirdPartyAds: totalComments >= 30 && !viewerAdFree,
    comments,
    totalComments,
    commentTree,
    hasMoreComments,
    commentPageSize,
    nextCommentCursor,
    canPinComments,
    postModerationRole
  });
};

const COMMENT_PAGE_SIZE = 15;
const REPLY_PAGE_SIZE = 5;

async function attachReplyCounts(rows, blockedIds = [], excludedCommentId = null) {
  const ids = rows.map((row) => row._id);
  if (!ids.length) return rows;
  const blockedObjectIds = blockedIds.filter((id) => mongoose.isValidObjectId(id)).map((id) => new mongoose.Types.ObjectId(id));
  const counts = await Comment.aggregate([
    { $match: { parent: { $in: ids }, ...(blockedObjectIds.length ? { author: { $nin: blockedObjectIds } } : {}), ...(excludedCommentId ? { _id: { $ne: excludedCommentId } } : {}) } },
    { $group: { _id: '$parent', count: { $sum: 1 } } }
  ]);
  const byParent = new Map(counts.map((row) => [String(row._id), row.count]));
  rows.forEach((row) => { row.childrenCount = byParent.get(String(row._id)) || 0; row.children = []; });
  return rows;
}

async function renderCommentRows(res, rows, post, viewerId, depth = 0) {
  const canPinComments = [post.author, ...(post.coAuthors || [])].some((id) => String(id) === String(viewerId || ''));
  return renderPartial(res, 'partials/comment-thread-items', {
    comments: rows, depth, postId: post._id, postAuthorId: post.author,
    amaEnabled: !!post.ama?.enabled, csrfToken: res.locals.csrfToken,
    canReply: Boolean(viewerId), canPinComments
  });
}

exports.commentThread = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ html: '', hasMore: false });
  const post = await Post.findById(req.params.id).select('author coAuthors status community ama pinnedComment').lean();
  if (!(await canAccessPost(post, req.session.user?.id))) return res.status(404).json({ html: '', hasMore: false });
  const viewer = req.session.user?.id ? await User.findById(req.session.user.id).select('blockedUsers').lean() : null;
  const blockedIds = (viewer?.blockedUsers || []).map((id) => String(id));
  const before = req.query.before ? new Date(req.query.before) : null;
  const beforeId = req.query.beforeId;
  if (req.query.before && (!before || Number.isNaN(before.getTime()) || !mongoose.isValidObjectId(beforeId))) {
    return res.status(400).json({ html: '', hasMore: false, error: 'Invalid comment cursor.' });
  }
  const filter = {
    post: req.params.id, parent: null,
    ...(post.pinnedComment ? { _id: { $ne: post.pinnedComment } } : {}),
    ...(blockedIds.length ? { author: { $nin: blockedIds } } : {}),
    ...(before ? { $or: [
      { createdAt: { $lt: before } },
      { createdAt: before, _id: { $lt: beforeId } }
    ] } : {})
  };
  const candidates = await Comment.find(filter).sort({ createdAt: -1, _id: -1 })
    .limit(COMMENT_PAGE_SIZE + 1).populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt')
    .populate({ path: 'quotedComment', select: 'body author', populate: { path: 'author', select: 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt' } }).lean();
  const hasMore = candidates.length > COMMENT_PAGE_SIZE;
  const rows = candidates.slice(0, COMMENT_PAGE_SIZE);
  const visible = await attachReplyCounts(rows, blockedIds, post.pinnedComment);
  const html = await renderCommentRows(res, visible, post, req.session.user?.id);
  const last = rows[rows.length - 1];
  const nextCursor = last ? { date: new Date(last.createdAt).toISOString(), id: String(last._id) } : null;
  res.json({ html, hasMore, nextCursor });
};

exports.commentReplies = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ html: '', hasMore: false });
  const parent = await Comment.findById(req.params.id).populate('post', 'author coAuthors status community ama pinnedComment').lean();
  if (!parent?.post || !(await canAccessPost(parent.post, req.session.user?.id))) return res.status(404).json({ html: '', hasMore: false });
  const viewer = req.session.user?.id ? await User.findById(req.session.user.id).select('blockedUsers').lean() : null;
  const blockedIds = (viewer?.blockedUsers || []).map((id) => String(id));
  if (blockedIds.includes(String(parent.author))) return res.status(404).json({ html: '', hasMore: false });
  const after = req.query.after ? new Date(req.query.after) : null;
  const afterId = req.query.afterId;
  if (req.query.after && (!after || Number.isNaN(after.getTime()) || !mongoose.isValidObjectId(afterId))) {
    return res.status(400).json({ html: '', hasMore: false, error: 'Invalid reply cursor.' });
  }
  const filter = {
    post: parent.post._id, parent: parent._id,
    ...(parent.post.pinnedComment ? { _id: { $ne: parent.post.pinnedComment } } : {}),
    ...(blockedIds.length ? { author: { $nin: blockedIds } } : {}),
    ...(after ? { $or: [
      { createdAt: { $gt: after } },
      { createdAt: after, _id: { $gt: afterId } }
    ] } : {})
  };
  const candidates = await Comment.find(filter).sort({ createdAt: 1, _id: 1 })
    .limit(REPLY_PAGE_SIZE + 1).populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt')
    .populate({ path: 'quotedComment', select: 'body author', populate: { path: 'author', select: 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt' } }).lean();
  const hasMore = candidates.length > REPLY_PAGE_SIZE;
  const rows = candidates.slice(0, REPLY_PAGE_SIZE);
  const visible = await attachReplyCounts(rows, blockedIds, parent.post.pinnedComment);
  const parentDepth = Math.max(0, Math.min(3, Number.parseInt(req.query.depth, 10) || 0));
  const html = await renderCommentRows(res, visible, parent.post, req.session.user?.id, parentDepth + 1);
  const last = rows[rows.length - 1];
  const nextCursor = last ? { date: new Date(last.createdAt).toISOString(), id: String(last._id) } : null;
  res.json({ html, hasMore, nextCursor });
};

const NOTIFICATION_PAGE_SIZE = 40;

// Likes and reactions on the same post collapse into one row ("Asha, Ben and 3 others"); every other kind of
// notification collapses only when it is the same event from the same person.
function notificationGroupKey(notification) {
  const base = [notification.type, notification.post?._id || notification.post || '', notification.community?._id || notification.community || ''];
  if (notification.type === 'like') return base.join(':');
  return [...base, notification.actor?._id || '', notification.url || ''].join(':');
}

function groupNotifications(rows) {
  const grouped = new Map();
  rows.forEach((notification) => {
    const key = notificationGroupKey(notification);
    const existing = grouped.get(key);
    if (existing) {
      existing.ids.push(String(notification._id));
      if (!notification.readAt) existing.unreadIds.push(String(notification._id));
      if (notification.actor && !existing.actors.some((actor) => String(actor._id) === String(notification.actor._id))) existing.actors.push(notification.actor);
    } else {
      grouped.set(key, {
        ...notification,
        ids: [String(notification._id)],
        unreadIds: notification.readAt ? [] : [String(notification._id)],
        actors: notification.actor ? [notification.actor] : []
      });
    }
  });
  return Array.from(grouped.values()).map((group) => ({ ...group, count: group.ids.length, readAt: group.unreadIds.length ? null : group.readAt }));
}

function dayKey(date, timeZone) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date); }
  catch (error) { return new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date); }
}

// "Today", "Yesterday", "Earlier this week" or "Earlier", in the reader's own time zone.
function notificationDayLabel(date, timeZone, now = new Date()) {
  const day = dayKey(date, timeZone);
  if (day === dayKey(now, timeZone)) return 'Today';
  if (day === dayKey(new Date(now.getTime() - 24 * 3600 * 1000), timeZone)) return 'Yesterday';
  return now.getTime() - date.getTime() < 7 * 24 * 3600 * 1000 ? 'Earlier this week' : 'Earlier';
}

function notificationAgo(date, now = new Date()) {
  const seconds = Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000));
  if (seconds < 60) return 'Just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 7 * 86400) return `${Math.floor(seconds / 86400)}d ago`;
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

async function loadNotificationPage(req, { before, unreadOnly }) {
  const recipient = req.session.user.id;
  const viewer = await User.findById(recipient).select('blockedUsers mutedUsers timezone').lean();
  const filter = { recipient, ...(unreadOnly ? { readAt: null } : {}), ...(before ? { createdAt: { $lt: before } } : {}) };
  const raw = await Notification.find(filter).sort({ createdAt: -1 }).limit(NOTIFICATION_PAGE_SIZE + 1)
    .populate('actor', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt')
    .populate('post', 'body type linkPreview poll questTitle')
    .populate({
      path: 'comment',
      select: 'body gif author post parent',
      populate: [
        { path: 'author', select: 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt' },
        {
          path: 'parent',
          select: 'body gif author',
          populate: { path: 'author', select: 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt' }
        }
      ]
    })
    .lean();
  const hasMore = raw.length > NOTIFICATION_PAGE_SIZE;
  const rows = raw.slice(0, NOTIFICATION_PAGE_SIZE);
  // Older notification records predate the comment reference. Recover their target from the
  // stored focusComment URL so existing inbox entries also get an inline preview.
  const legacyTargets = rows.filter((item) => !item.comment && item.url).map((item) => {
    try { return new URL(item.url, 'https://crowdwide.invalid').searchParams.get('focusComment'); } catch (_) { return null; }
  }).filter((id) => mongoose.isValidObjectId(id));
  const legacyComments = legacyTargets.length
    ? await Comment.find({ _id: { $in: legacyTargets } }).select('body gif author post parent')
      .populate('author', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt')
      .populate({ path: 'parent', select: 'body gif author', populate: { path: 'author', select: 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt' } }).lean()
    : [];
  const legacyById = new Map(legacyComments.map((item) => [String(item._id), item]));
  rows.forEach((item) => {
    if (!item.comment && item.url) {
      try {
        const id = new URL(item.url, 'https://crowdwide.invalid').searchParams.get('focusComment');
        if (id) item.comment = legacyById.get(String(id)) || null;
      } catch (_) { /* Ignore malformed legacy URLs. */ }
    }
    if (item.comment && String(item.comment.post) !== String(item.post?._id || item.post)) item.comment = null;
  });
  const hiddenIds = [...(viewer?.blockedUsers || []), ...(viewer?.mutedUsers || [])].map(String);
  const visible = rows.filter((notification) => !notification.actor || !hiddenIds.includes(String(notification.actor._id)));
  const now = new Date();
  const timeZone = viewer?.timezone || '';
  const notifications = groupNotifications(visible).map((group) => ({
    ...group,
    dayLabel: notificationDayLabel(new Date(group.createdAt), timeZone, now),
    ago: notificationAgo(new Date(group.createdAt), now)
  }));
  return { notifications, hasMore, nextBefore: rows.length ? rows[rows.length - 1].createdAt.toISOString() : null };
}

exports.notifications = async (req, res) => {
  const unreadOnly = req.query?.filter === 'unread';
  const [page, unread] = await Promise.all([
    loadNotificationPage(req, { unreadOnly }),
    Notification.countDocuments({ recipient: req.session.user.id, readAt: null })
  ]);
  res.render('pages/notifications', { title: 'Notifications', pagePath: '/notifications', noIndex: true, unread, unreadOnly, ...page });
};

exports.groupNotifications = groupNotifications;
exports.notificationDayLabel = notificationDayLabel;
exports.notificationAgo = notificationAgo;
exports.moreNotifications = async (req, res) => {
  try {
    const before = req.query.before ? new Date(req.query.before) : null;
    if (before && Number.isNaN(before.getTime())) return res.status(400).json({ error: 'Bad cursor.' });
    const page = await loadNotificationPage(req, { before, unreadOnly: req.query.filter === 'unread' });
    const lastLabel = String(req.query.lastLabel || '').slice(0, 40);
    res.render('partials/notification-items', { notifications: page.notifications, lastLabel, csrfToken: res.locals.csrfToken }, (error, html) => {
      if (error) return res.status(500).json({ error: 'Could not load notifications.' });
      return res.json({ html, hasMore: page.hasMore, nextBefore: page.nextBefore, unreadInPage: page.notifications.reduce((sum, group) => sum + group.unreadIds.length, 0) });
    });
  } catch (error) {
    logger.error('Unable to load more notifications', error);
    res.status(500).json({ error: 'Could not load notifications.' });
  }
};

exports.unreadCount = async (req, res) => {
  const unread = await Notification.countDocuments({ recipient: req.session.user.id, readAt: null });
  res.json({ unread });
};

const wantsJson = (req) => req.xhr || String(req.get('accept') || '').includes('application/json') || req.get('x-requested-with') === 'XMLHttpRequest';

// Marks specific notifications read or unread (the ids of a grouped row travel together). Only the signed-in
// person's own notifications can be touched.
exports.markNotifications = async (req, res) => {
  const mongoose = require('mongoose');
  const raw = Array.isArray(req.body.ids) ? req.body.ids : String(req.body.ids || '').split(',');
  const ids = raw.map((id) => String(id).trim()).filter((id) => mongoose.isValidObjectId(id)).slice(0, 200);
  if (!ids.length) return res.status(400).json({ ok: false, error: 'No notifications selected.' });
  const read = !(req.body.read === false || req.body.read === 'false' || req.body.read === '0');
  await Notification.updateMany({ _id: { $in: ids }, recipient: req.session.user.id }, read ? { readAt: new Date() } : { $unset: { readAt: 1 } });
  const unread = await Notification.countDocuments({ recipient: req.session.user.id, readAt: null });
  if (!unread) await User.updateOne({ _id: req.session.user.id }, { $unset: { unreadSummarySentAt: 1 } });
  res.json({ ok: true, unread });
};

// One query for the newest message and unread count of each group in the inbox.
async function latestGroupActivity(groups, userId) {
  if (!groups.length || !mongoose.isValidObjectId(userId)) return new Map();
  try {
    const me = new mongoose.Types.ObjectId(String(userId));
    const rows = await GroupMessage.aggregate([
      { $match: { group: { $in: groups.map((group) => group._id) } } },
      // Attachment bytes are left out before sorting.
      { $project: { group: 1, sender: 1, body: 1, kind: 1, createdAt: 1, 'gif.url': 1, 'attachment.filename': 1, 'readBy.user': 1 } },
      { $sort: { createdAt: -1 } },
      { $group: {
        _id: '$group',
        sender: { $first: '$sender' }, body: { $first: '$body' }, kind: { $first: '$kind' }, createdAt: { $first: '$createdAt' },
        gif: { $first: '$gif' }, attachment: { $first: '$attachment' },
        unread: { $sum: { $cond: [{ $and: [
          { $ne: ['$sender', me] }, { $ne: ['$kind', 'system'] }, { $not: [{ $in: [me, { $ifNull: ['$readBy.user', []] }] }] }
        ] }, 1, 0] } }
      } }
    ]).option({ maxTimeMS: 4000 });
    return new Map(rows.map((row) => [String(row._id), row]));
  } catch (error) {
    logger.warn('Could not load group previews', error);
    return new Map();
  }
}

exports.messages = async (req, res) => {
  try {
    const userId = req.session.user.id;
    const [messages, viewer, groups] = await Promise.all([
      Message.find({ $or: [{ sender: userId }, { recipient: userId }] }, '-attachment.data')
        .sort({ createdAt: -1 }).limit(300)
        .populate('sender', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').populate('recipient', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean(),
      User.findById(userId).select('acceptedDmFrom declinedDmFrom blockedUsers dmContacts').lean(),
      mongoose.isValidObjectId(userId)
        ? GroupConversation.find({ members: userId }).sort({ updatedAt: -1 }).populate('members', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean()
        : []
    ]);
    const accepted = new Set((viewer?.acceptedDmFrom || []).map(String));
    const declined = new Set((viewer?.declinedDmFrom || []).map(String));
    const blocked = new Set((viewer?.blockedUsers || []).map(String));
    const conversations = new Map();
    messages.forEach((message) => {
      const senderId = String(message.sender._id);
      const other = senderId === String(userId) ? message.recipient : message.sender;
      const key = String(other._id);
      if (!conversations.has(key)) conversations.set(key, { person: other, latest: message, preview: previewText(message), unread: 0, viewerHasSent: false, otherHasSent: false });
      const entry = conversations.get(key);
      if (senderId === String(userId)) entry.viewerHasSent = true; else entry.otherHasSent = true;
      if (String(message.recipient._id) === String(userId) && !message.readAt) entry.unread += 1;
    });
    const all = Array.from(conversations.values());
    // A thread is a pending request only while the OTHER person started it,
    // the viewer hasn't replied, and the viewer hasn't already decided on it.
    const requests = all.filter((c) => c.otherHasSent && !c.viewerHasSent && !accepted.has(String(c.person._id)) && !declined.has(String(c.person._id)));
    const requestIds = new Set(requests.map((c) => String(c.person._id)));
    const conversationList = all.filter((c) => !requestIds.has(String(c.person._id)) && !declined.has(String(c.person._id)));
    const storedContacts = new Map((viewer?.dmContacts || []).map((contact) => [String(contact.person), contact.lastMessagedAt]));
    const established = all.filter((conversation) => conversation.viewerHasSent && conversation.otherHasSent || accepted.has(String(conversation.person._id)));
    const newContacts = established
      .filter((conversation) => !storedContacts.has(String(conversation.person._id)))
      .map((conversation) => ({ person: conversation.person._id, lastMessagedAt: conversation.latest.createdAt }));
    if (newContacts.length && mongoose.isValidObjectId(userId)) {
      await User.updateOne({ _id: userId }, { $addToSet: { dmContacts: { $each: newContacts } } }).catch((error) => logger.warn('Could not migrate recent DM contacts', error));
    }

    const conversationIds = new Set(all.map((conversation) => String(conversation.person._id)));
    const contactIds = Array.from(storedContacts.keys()).filter((id) => !conversationIds.has(id) && !requestIds.has(id) && !declined.has(id) && !blocked.has(id));
    const contacts = contactIds.length
      ? await User.find({ _id: { $in: contactIds }, isVerified: true, blockedUsers: { $ne: userId } }).select('_id name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean()
      : [];
    const directThreads = [
      ...conversationList.map((conversation) => ({
        kind: 'direct',
        person: conversation.person,
        preview: conversation.preview,
        unread: conversation.unread,
        lastActivity: conversation.latest.createdAt
      })),
      ...contacts.map((person) => ({
        kind: 'direct',
        person,
        preview: 'No recent messages. Start a conversation.',
        unread: 0,
        lastActivity: storedContacts.get(String(person._id))
      }))
    ];
    const groupActivity = await latestGroupActivity(groups, userId);
    const chatThreads = [
      ...directThreads.map((thread) => ({ ...thread, title: thread.person.name, href: `/messages/${thread.person._id}` })),
      ...groups.map((group) => {
        const last = groupActivity.get(String(group._id));
        const members = `${group.members.length} member${group.members.length === 1 ? '' : 's'}`;
        let preview = members;
        if (last) {
          const sender = group.members.find((member) => String(member?._id || member) === String(last.sender));
          const who = String(last.sender) === String(userId) ? 'You' : String(sender?.name || 'Someone').split(' ')[0];
          preview = last.kind === 'system' ? `${who} ${last.body}` : `${who}: ${previewText(last)}`;
        }
        return {
          kind: 'group',
          group,
          title: group.name,
          preview,
          unread: last?.unread || 0,
          lastActivity: last?.createdAt || group.updatedAt || group.createdAt,
          href: `/groups/${group._id}`
        };
      })
    ].sort((a, b) => new Date(b.lastActivity || 0) - new Date(a.lastActivity || 0));
    const requestedTab = req.query?.tab;
    const tab = ['all', 'direct', 'groups'].includes(requestedTab) ? requestedTab : 'all';
    res.render('pages/messages', { title: 'Chats', pagePath: '/messages', noIndex: true, chatThreads, conversations: conversationList, requestCount: requests.length, tab });
  } catch (error) {
    logger.error('Loading messages failed', error);
    res.status(500).render('pages/not-found', { title: 'Crowdwide is having trouble' });
  }
};

exports.messageRequests = async (req, res) => {
  try {
    const userId = req.session.user.id;
    const [messages, viewer] = await Promise.all([
      Message.find({ $or: [{ sender: userId }, { recipient: userId }] }, '-attachment.data')
        .sort({ createdAt: -1 }).limit(300)
        .populate('sender', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').populate('recipient', 'name profilePicture equippedAvatarCosmetic equippedAvatarCosmeticExpiresAt').lean(),
      User.findById(userId).select('acceptedDmFrom declinedDmFrom blockedUsers').lean()
    ]);
    const accepted = new Set((viewer?.acceptedDmFrom || []).map(String));
    const declined = new Set((viewer?.declinedDmFrom || []).map(String));
    const blocked = new Set((viewer?.blockedUsers || []).map(String));
    const conversations = new Map();
    messages.forEach((message) => {
      const senderId = String(message.sender._id);
      const other = senderId === String(userId) ? message.recipient : message.sender;
      const key = String(other._id);
      if (!conversations.has(key)) conversations.set(key, { person: other, latest: message, preview: previewText(message), viewerHasSent: false, otherHasSent: false });
      const entry = conversations.get(key);
      if (senderId === String(userId)) entry.viewerHasSent = true; else entry.otherHasSent = true;
    });
    const requests = Array.from(conversations.values())
      .filter((c) => c.otherHasSent && !c.viewerHasSent && !accepted.has(String(c.person._id)) && !declined.has(String(c.person._id)) && !blocked.has(String(c.person._id)));
    res.render('pages/message-requests', { title: 'Message requests', pagePath: '/messages/requests', noIndex: true, requests });
  } catch (error) {
    logger.error('Loading message requests failed', error);
    res.status(500).render('pages/not-found', { title: 'Crowdwide is having trouble' });
  }
};

exports.readNotifications = async (req, res) => {
  await Notification.updateMany({ recipient: req.session.user.id, readAt: null }, { readAt: new Date() });
  await User.updateOne({ _id: req.session.user.id }, { $unset: { unreadSummarySentAt: 1 } });
  // The page calls this in the background (no reload); a plain form post still redirects.
  if (wantsJson(req)) return res.json({ ok: true, unread: 0 });
  res.redirect('/notifications');
};

exports.toggleBlock = async (req, res) => {
  const targetId = req.params.id;
  if (targetId === String(req.session.user.id)) return redirectBack(req, res, { ok: false });
  const user = await User.findById(req.session.user.id);
  if (!user) return redirectBack(req, res, { ok: false });
  const alreadyBlocked = user.blockedUsers.some((id) => String(id) === targetId);
  if (alreadyBlocked) {
    user.blockedUsers.pull(targetId);
  } else {
    user.blockedUsers.addToSet(targetId);
    user.following.pull(targetId);
  }
  await user.save();
  redirectBack(req, res, { blocked: !alreadyBlocked });
};

exports.toggleMute = async (req, res) => {
  const targetId = req.params.id;
  if (targetId === String(req.session.user.id)) return redirectBack(req, res, { ok: false });
  const user = await User.findById(req.session.user.id);
  const target = await User.exists({ _id: targetId });
  if (!user || !target) return redirectBack(req, res, { ok: false });
  const alreadyMuted = (user.mutedUsers || []).some((id) => String(id) === targetId);
  if (alreadyMuted) user.mutedUsers.pull(targetId);
  else user.mutedUsers.addToSet(targetId);
  await user.save();
  redirectBack(req, res, { muted: !alreadyMuted });
};

exports.toggleFollow = async (req, res) => {
  const targetId = req.params.id;
  if (targetId === String(req.session.user.id)) return redirectBack(req, res, { ok: false });
  const [user, target] = await Promise.all([
    User.findById(req.session.user.id),
    User.findById(targetId).select('_id blockedUsers privacy followRequests')
  ]);
  if (!user || !target) return redirectBack(req, res, { ok: false });
  if (target.blockedUsers.some((id) => String(id) === String(user._id))) return redirectBack(req, res, { ok: false });
  const alreadyFollowing = user.following.some((id) => String(id) === targetId);
  if (!alreadyFollowing && target.privacy === 'followers') {
    // Private profile: following needs the member's approval. Tapping again cancels the request.
    const pending = (target.followRequests || []).some((id) => String(id) === String(user._id));
    await User.updateOne({ _id: target._id }, pending ? { $pull: { followRequests: user._id } } : { $addToSet: { followRequests: user._id } });
    if (!pending) await notify(target._id, user._id, 'follow_request', 'asked to follow you.', undefined, undefined, user.name, '/follow-requests');
    const followersCount = await User.countDocuments({ following: targetId });
    return redirectBack(req, res, { following: false, requested: !pending, followersCount });
  }
  if (alreadyFollowing) {
    user.following.pull(targetId);
  } else {
    user.following.addToSet(targetId);
    await notify(target._id, user._id, 'follow', 'started following you.', undefined, undefined, user.name);
  }
  await user.save();
  refreshPersonalization(user._id); // follow changes what "For you" should show
  const followersCount = await User.countDocuments({ following: targetId });
  redirectBack(req, res, { following: !alreadyFollowing, followersCount });
};

// ---- follow requests (private profiles) ----------------------------------------
exports.followRequestsPage = async (req, res) => {
  const me = await User.findById(req.session.user.id).select('followRequests privacy').lean();
  const requesters = me?.followRequests?.length
    ? await User.find({ _id: { $in: me.followRequests }, isVerified: true }).select('name bio profilePicture').limit(100).lean()
    : [];
  res.render('pages/follow-requests', { title: 'Follow requests', pagePath: '/follow-requests', noIndex: true, requesters, isPrivate: me?.privacy === 'followers' });
};

exports.respondFollowRequest = async (req, res) => {
  const requesterId = req.params.id;
  const approve = req.params.decision === 'approve';
  const me = await User.findById(req.session.user.id).select('followRequests').lean();
  if (!/^[a-f\d]{24}$/i.test(requesterId) || !(me?.followRequests || []).some((id) => String(id) === requesterId)) {
    return redirectBack(req, res, { ok: false, error: 'That request is no longer pending.' });
  }
  await User.updateOne({ _id: me._id }, { $pull: { followRequests: requesterId } });
  if (approve) {
    await User.updateOne({ _id: requesterId }, { $addToSet: { following: me._id } });
    refreshPersonalization(requesterId);
    await notify(requesterId, me._id, 'follow', 'approved your follow request.', undefined, undefined, req.session.user.name, `/u/${me._id}`);
  }
  if (req.get('X-Requested-With') === 'XMLHttpRequest') return res.json({ ok: true, approved: approve });
  req.session.flash = { type: 'success', message: approve ? 'Follow request approved.' : 'Follow request declined.' };
  return res.redirect('/follow-requests');
};
