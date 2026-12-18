'use strict';
// Cro AI: Crowdwide's own AI account (think "Grok for Crowdwide").
//
//  * Anyone can ping it with @cro in a post or comment. It answers in the thread, or as a repost when asked to.
//  * It drafts posts, articles and polls for members. Nothing is published under a member's name until they approve it.
//  * It can propose posts and polls of its own; an admin approves those.
//
// The "brain" is Cro's independent local Python service in /cro-ai (it reads eligible public content and decides what
// to say). This file is the "hands": it queues requests for the brain, and publishes what the brain proposes, using the
// same models and notifications as a person posting by hand. Policy lives here, never in the brain:
//
//   proposed by Cro for ...                      who must approve        publishes
//   an answer to someone who pinged @cro         nobody (CRO_AI_REPLY_APPROVAL=on makes it an admin)   at once
//   a draft written for a member                 that member (always)    when they approve
//   Cro's own post/poll/article                  an admin                when an admin approves
const crypto = require('crypto');
const path = require('path');
const { spawn } = require('child_process');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const User = require('../models/User');
const Post = require('../models/Post');
const Comment = require('../models/Comment');
const Community = require('../models/Community');
const CroAction = require('../models/CroAction');
const CroJob = require('../models/CroJob');
const CroState = require('../models/CroState');
const logger = require('./logger');
const countWords = require('../utils/wordCount');
const { extractHashtags } = require('../utils/hashtags');
const { getWordLimits } = require('./siteConfig');
const { isRepeatPost } = require('../utils/spamDetection');
const { checkPostingRestriction } = require('../utils/postingRestriction');

// Keep in step with CRO_HANDLES in cro-ai/cro_ai/textutil.py.
const CRO_HANDLES = ['cro', 'croai', 'cro_ai', 'cro-ai', 'cro.ai'];
const PING_PATTERN = new RegExp(`(?<![\\w@])@(?:${CRO_HANDLES.map((h) => h.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')).join('|')})(?![A-Za-z0-9])`, 'i');
const AUTO_KINDS = new Set(['comment', 'quote_post', 'reply_post', 'like']);
const MAX_REPLY_POST_WORDS = 50;
const PROPOSAL_TTL_MS = 7 * 24 * 3600 * 1000;
const HEARTBEAT_FRESH_MS = 60 * 1000;
const TICK_MS = 5000;
const DRAFT_KINDS = ['post', 'article', 'poll'];

const truthy = (value, fallback) => {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'on', 'yes'].includes(String(value).trim().toLowerCase());
};
const intEnv = (name, fallback) => {
  const parsed = Number.parseInt(process.env[name], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};
const enabled = () => truthy(process.env.CRO_AI_ENABLED, true);
const replyNeedsApproval = () => truthy(process.env.CRO_AI_REPLY_APPROVAL, false);
const croEmail = () => (process.env.CRO_AI_EMAIL || 'cro@crowdwide.ai').trim().toLowerCase();

class CroPublishError extends Error {} // a problem the person can understand and fix, shown as-is

// ------------------------------------------------------------------ the account
let croUserId = '';

async function pickUsername() {
  for (const candidate of ['cro', 'croai', 'cro_ai']) {
    if (!(await User.exists({ username: candidate }))) return candidate;
  }
  return undefined;
}

async function ensureCroUser() {
  if (croUserId) return croUserId;
  const email = croEmail();
  let user = await User.findOne({ email }).select('_id isBot').lean();
  if (user && !user.isBot) {
    logger.error(`Cro AI is off: ${email} already belongs to a normal account. Set CRO_AI_EMAIL to an address nobody uses.`);
    return '';
  }
  if (!user) {
    const password = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
    const off = { likes: false, comments: false, follows: false, messages: false, security: false, emailNewsletter: false, emailUnreadSummary: false, emailReminders: false, emailWelcome: false };
    try {
      user = await User.create({
        name: 'Cro AI', email, username: await pickUsername(), password, passwordSet: false, isVerified: true, isBot: true,
        bio: 'Crowdwide\'s AI. Ping me with @cro: I answer questions, summarize posts and draft posts for you to approve.',
        profilePicture: '/images/cro-ai.svg', onboardingCompletedAt: new Date(), notificationPreferences: off
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      user = await User.findOne({ email }).select('_id isBot').lean(); // another server started first
      if (!user?.isBot) return '';
    }
  }
  croUserId = String(user._id);
  return croUserId;
}

const getCroUserId = () => croUserId; // synchronous: used by page templates to show the "AI" badge
const isCroUserId = (id) => Boolean(croUserId) && String(id) === croUserId;
const hasPing = (text) => PING_PATTERN.test(String(text || ''));

// ------------------------------------------------------------------ requests going to the brain
function croLocalBaseUrl() {
  const port = Number.parseInt(process.env.CRO_AI_PORT || '8100', 10);
  return `http://127.0.0.1:${Number.isFinite(port) ? port : 8100}`;
}

function wake() {
  if (typeof fetch !== 'function') return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  timer.unref?.();
  fetch(`${croLocalBaseUrl()}/wake`, { method: 'POST', headers: { 'X-Cro-Token': process.env.CRO_AI_TOKEN || '' }, signal: controller.signal })
    .catch(() => { /* The local worker polls MongoDB too; a missed nudge is harmless. */ })
    .finally(() => clearTimeout(timer));
}

// Called after a post, comment or reply is saved. Never throws: a Cro problem must not break someone's post.
async function handlePing({ text, actorId, post, comment = null, replyToAuthorId = null }) {
  try {
    if (!enabled()) return null;
    const croId = await ensureCroUser();
    if (!croId || String(actorId) === croId) return null;
    const direct = hasPing(text);
    // Replying to one of Cro's own comments carries on the conversation without another @cro.
    const continuing = !direct && Boolean(replyToAuthorId) && String(replyToAuthorId) === croId;
    if (!direct && !continuing) return null;
    const postDoc = post?.toObject ? post.toObject() : post;
    if (!postDoc || postDoc.status !== 'published') return null;
    const actor = await User.findById(actorId).select('isBot').lean();
    if (!actor || actor.isBot) return null;
    // Cro only works where it could read the post itself: no private communities, no followers-only profiles.
    const { canAccessPost } = require('../controllers/interactionController');
    if (!(await canAccessPost(postDoc, croId))) return null;
    const hour = new Date(Date.now() - 3600 * 1000);
    if (await CroJob.countDocuments({ requestedBy: actorId, type: 'mention', createdAt: { $gte: hour } }) >= intEnv('CRO_AI_PINGS_PER_HOUR', 10)) return null;
    if (continuing && await Comment.countDocuments({ post: postDoc._id, author: croId }) >= intEnv('CRO_AI_MAX_REPLIES_PER_THREAD', 6)) return null;
    let job;
    try {
      job = await CroJob.create({
        type: 'mention', sourceKey: comment ? `comment:${comment._id}` : `post:${postDoc._id}`,
        requestedBy: actorId, post: postDoc._id, comment: comment?._id, text: String(text || '').slice(0, 4000)
      });
    } catch (error) {
      if (error?.code === 11000) return null; // already queued
      throw error;
    }
    wake();
    return job;
  } catch (error) {
    logger.error('Cro AI ping could not be queued', error);
    return null;
  }
}

async function createDraftJob({ userId, kind, topic, communityId }) {
  if (!enabled() || !(await ensureCroUser())) return { ok: false, error: 'Cro AI is switched off.' };
  const cleanTopic = String(topic || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!DRAFT_KINDS.includes(kind)) return { ok: false, error: 'Choose a post, an article or a poll.' };
  if (cleanTopic.length < 2) return { ok: false, error: 'Tell Cro what to write about.' };
  const open = await CroJob.countDocuments({ requestedBy: userId, type: 'draft', status: { $in: ['pending', 'processing'] } })
    + await CroAction.countDocuments({ approver: userId, status: 'proposed' });
  if (open >= intEnv('CRO_AI_OPEN_DRAFTS', 5)) return { ok: false, error: 'You have drafts waiting. Approve or reject some first.' };
  let community;
  if (communityId && mongoose.isValidObjectId(communityId)) {
    const found = await Community.findOne({ _id: communityId, $or: [{ members: userId }, { owner: userId }] }).select('_id').lean();
    community = found?._id;
  }
  await CroJob.create({ type: 'draft', requestedBy: userId, request: { kind, topic: cleanTopic, community } });
  wake();
  return { ok: true };
}

// ------------------------------------------------------------------ policy
function approverRole(action) {
  if (action.mode === 'for_user') return 'requester';
  if (action.origin === 'ping' && AUTO_KINDS.has(action.kind) && !replyNeedsApproval()) return 'none';
  return 'admin';
}

function canDecide(action, user) {
  if (!user) return false;
  const role = approverRole(action);
  if (role === 'requester') return Boolean(action.approver) && String(action.approver) === String(user.id || user._id);
  if (role === 'admin') return user.role === 'admin';
  return false;
}

// Never publish something whose fields do not agree with its mode: the brain writes straight into the database, so
// the website checks that a forged or damaged action cannot post as somebody else.
async function integrityProblem(action) {
  const croId = await ensureCroUser();
  if (action.mode === 'self' && String(action.actor) !== croId) return 'This action is not from Cro AI.';
  if (action.mode === 'for_user' && (!action.requestedBy || String(action.actor) !== String(action.requestedBy) || String(action.approver) !== String(action.requestedBy))) {
    return 'This draft does not match the member who asked for it.';
  }
  return '';
}

// ------------------------------------------------------------------ publishing
const interaction = () => require('../controllers/interactionController');

function trimWords(text, limit) {
  const words = String(text).trim().split(/\s+/);
  if (words.length <= limit) return String(text).trim();
  const cut = words.slice(0, limit).join(' ');
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end >= cut.length * 0.6 ? cut.slice(0, end + 1).trim() : `${cut.replace(/[,;:]$/, '')}…`;
}

async function publishComment(action) {
  const actorId = action.actor;
  const post = await Post.findById(action.target?.post);
  if (!post || !(await interaction().canAccessPost(post, actorId))) throw new CroPublishError('That post is no longer available.');
  let parent = null;
  let recipient = post.author;
  if (action.target?.comment) {
    const parentComment = await Comment.findOne({ _id: action.target.comment, post: post._id }).select('author').lean();
    if (!parentComment) throw new CroPublishError('The comment being answered is gone.');
    parent = parentComment._id;
    recipient = parentComment.author;
  }
  const body = String(action.payload?.body || '').trim().slice(0, 2000);
  if (!body) throw new CroPublishError('There is nothing to post.');
  const comment = await Comment.create({ post: post._id, author: actorId, body, parent });
  await Post.updateOne({ _id: post._id }, { $inc: { commentsCount: 1 } });
  await interaction().notify(recipient, actorId, parent ? 'reply' : 'comment', parent ? 'replied to your comment.' : 'commented on your post.', post._id, post.community, 'Cro AI');
  return { comment: comment._id };
}

async function publishLike(action) {
  const actorId = action.actor;
  const post = await Post.findById(action.target?.post).select('author status community likes').lean();
  if (!post || !(await interaction().canAccessPost(post, actorId))) throw new CroPublishError('That post is no longer available.');
  if (action.target?.comment) {
    const comment = await Comment.findOneAndUpdate({ _id: action.target.comment, post: post._id, likes: { $ne: actorId } }, { $addToSet: { likes: actorId } }, { new: true }).select('author').lean();
    if (comment) await interaction().notify(comment.author, actorId, 'like', 'liked your comment.', post._id, post.community, 'Cro AI');
    return { comment: action.target.comment };
  }
  const updated = await Post.findOneAndUpdate({ _id: post._id, likes: { $ne: actorId } }, { $addToSet: { likes: actorId } });
  if (updated) await interaction().notify(post.author, actorId, 'like', 'liked your post.', post._id, post.community, 'Cro AI');
  return { post: post._id };
}

async function publishPost(action) {
  const actorId = action.actor;
  const forUser = action.mode === 'for_user';
  if (forUser) {
    const restriction = await checkPostingRestriction(actorId);
    if (restriction) throw new CroPublishError(restriction);
  }
  const limits = await getWordLimits();
  let body = String(action.payload?.body || '').trim();
  let type = action.kind === 'article' ? 'article' : action.kind === 'poll' ? 'poll' : 'post';
  if (type === 'article' && countWords(body) < limits.post) type = 'post'; // same rule as writing one by hand
  const limit = action.kind === 'reply_post' ? MAX_REPLY_POST_WORDS : type === 'article' ? limits.article : limits.post;
  if (countWords(body) > limit) body = trimWords(body, limit);
  if (!body) throw new CroPublishError('There is nothing to post.');
  if (await isRepeatPost(Post, actorId, body)) throw new CroPublishError('That was already posted recently.');

  let poll;
  if (type === 'poll') {
    const question = String(action.payload?.pollQuestion || '').trim().slice(0, 200);
    const options = [...new Set((action.payload?.pollOptions || []).map((o) => String(o).trim().slice(0, 80)).filter(Boolean))].slice(0, 4);
    if (!question || options.length < 2) throw new CroPublishError('A poll needs a question and at least two options.');
    poll = { question, options: options.map((label) => ({ label, votes: [] })) };
  }

  let source = null;
  let communityId = action.payload?.community || undefined;
  if (action.kind === 'quote_post' || action.kind === 'reply_post') {
    source = await Post.findById(action.target?.post).select('author status community body').lean();
    if (!source || !(await interaction().canAccessPost(source, actorId))) throw new CroPublishError('That post is no longer available.');
    communityId = source.community || undefined;
  }
  let status = 'published';
  if (communityId) {
    const community = await Community.findById(communityId).select('members bannedWords owner moderators requireApproval').lean();
    const isMember = community && (String(community.owner) === String(actorId) || community.members.some((id) => String(id) === String(actorId)));
    if (!isMember) {
      if (source) return null; // not a member: the caller falls back to a comment on the post
      throw new CroPublishError('Join that community before posting there.');
    }
    const lower = body.toLowerCase();
    if ((community.bannedWords || []).some((word) => word && lower.includes(word))) throw new CroPublishError('That text contains a word this community has blocked.');
    const isStaff = String(community.owner) === String(actorId) || (community.moderators || []).some((id) => String(id) === String(actorId));
    if (community.requireApproval && !isStaff) status = 'pending';
  }

  const created = await Post.create({
    author: actorId, body, type, community: communityId, hashtags: extractHashtags(body), poll, status,
    ...(action.kind === 'quote_post' ? { quotedPost: source._id } : {}),
    ...(action.kind === 'reply_post' ? { replyTo: source._id } : {})
  });
  if (action.kind === 'reply_post') await Post.updateOne({ _id: source._id }, { $inc: { replyPostsCount: 1 } });
  if (source) {
    await interaction().notify(source.author, actorId, 'post_reply', action.kind === 'quote_post' ? 'quoted your post.' : 'replied to your post with a post.', created._id, source.community, forUser ? undefined : 'Cro AI', `/posts/${created._id}`);
  }
  if (status === 'published') {
    const { notifyMentionedUsers } = require('./mentions');
    await notifyMentionedUsers(body, actorId, created._id, created.community);
  }
  return { post: created._id, pending: status === 'pending' };
}

async function publish(action) {
  if (action.kind === 'comment') return publishComment(action);
  if (action.kind === 'like') return publishLike(action);
  const result = await publishPost(action);
  if (result) return result;
  // A repost into a community Cro is not part of becomes a plain comment, so the person still gets their answer.
  return publishComment({ ...action, kind: 'comment', payload: { ...action.payload, body: String(action.payload?.body || '') } });
}

// Claims the action (so two servers never publish it twice), publishes it, and records the outcome.
async function executeAction(actionId, { decidedBy = null } = {}) {
  const claimed = await CroAction.findOneAndUpdate(
    { _id: actionId, status: { $in: ['proposed', 'approved'] } },
    { $set: { status: 'publishing', ...(decidedBy ? { decidedBy } : {}), decidedAt: new Date() } },
    { new: true }
  ).lean();
  if (!claimed) return { ok: false, error: 'This was already handled.' };
  try {
    const problem = await integrityProblem(claimed);
    if (problem) throw new CroPublishError(problem);
    const result = await publish(claimed);
    const finishedAt = new Date();
    await CroAction.updateOne({ _id: claimed._id }, {
      $set: { status: 'published', publishedAt: finishedAt, expiresAt: new Date(finishedAt.getTime() + 3 * 60 * 60 * 1000), result, error: '' }
    });
    return { ok: true, result };
  } catch (error) {
    const message = error instanceof CroPublishError ? error.message : 'Something went wrong while publishing.';
    if (!(error instanceof CroPublishError)) logger.error('Cro AI could not publish an action', error);
    const finishedAt = new Date();
    await CroAction.updateOne({ _id: claimed._id }, { $set: { status: 'failed', error: message, expiresAt: new Date(finishedAt.getTime() + 3 * 60 * 60 * 1000) } });
    return { ok: false, error: message };
  }
}

// ------------------------------------------------------------------ approval
const clean = (value, max) => String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);

async function approveAction({ actionId, user, edits = {} }) {
  if (!mongoose.isValidObjectId(actionId)) return { ok: false, error: 'That draft was not found.' };
  const action = await CroAction.findById(actionId).lean();
  if (!action || !canDecide(action, user)) return { ok: false, error: 'That draft was not found.' };
  if (action.status !== 'proposed') return { ok: false, error: 'This was already handled.' };
  const set = {};
  if (edits.body !== undefined) set['payload.body'] = clean(edits.body, 4000);
  if (action.kind === 'poll') {
    if (edits.pollQuestion !== undefined) set['payload.pollQuestion'] = clean(edits.pollQuestion, 200);
    if (edits.pollOptions !== undefined) {
      const list = Array.isArray(edits.pollOptions) ? edits.pollOptions : String(edits.pollOptions).split('\n');
      set['payload.pollOptions'] = list.map((o) => clean(o, 80)).filter(Boolean).slice(0, 4);
    }
  }
  if (Object.keys(set).length) {
    const changed = await CroAction.updateOne({ _id: action._id, status: 'proposed' }, { $set: set });
    if (!changed.matchedCount) return { ok: false, error: 'This was already handled.' };
  }
  return executeAction(action._id, { decidedBy: user.id || user._id });
}

async function rejectAction({ actionId, user }) {
  if (!mongoose.isValidObjectId(actionId)) return { ok: false, error: 'That draft was not found.' };
  const action = await CroAction.findById(actionId).lean();
  if (!action || !canDecide(action, user)) return { ok: false, error: 'That draft was not found.' };
  const decidedAt = new Date();
  const result = await CroAction.updateOne({ _id: action._id, status: 'proposed' }, {
    $set: { status: 'rejected', decidedBy: user.id || user._id, decidedAt, expiresAt: new Date(decidedAt.getTime() + 3 * 60 * 60 * 1000) }
  });
  return result.modifiedCount ? { ok: true } : { ok: false, error: 'This was already handled.' };
}

async function setOptOut(userId, optOut) {
  await User.updateOne({ _id: userId }, { $set: { croAiOptOut: Boolean(optOut) } });
  if (optOut) {
    // Statistical language models cannot subtract one author's historical counts; flag a clean rebuild for admins.
    await CroState.updateOne({ _id: 'status' }, {
      $set: { rebuildRequired: true, rebuildReason: 'member-opt-out', rebuildRequestedAt: new Date() }
    }, { upsert: true });
  }
}

// ------------------------------------------------------------------ what the /cro page shows
async function getAdminTrainingDocuments(limit = 50, offset = 0) {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) return { documents: [], hasMore: false };
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
  const safeOffset = Math.min(5000, Math.max(0, Number(offset) || 0));
  const fetchLimit = safeOffset + safeLimit + 1;
  const db = mongoose.connection.db;
  const loadSources = async (collection, filter, sort) => {
    try {
      return await db.collection(collection).find(filter).sort(sort).limit(fetchLimit).toArray();
    } catch (error) {
      logger.warn(`Could not read Cro source collection ${collection}`, error);
      return [];
    }
  };
  const [currentSources, legacySources] = await Promise.all([
    loadSources('cro_sources', { status: 'processed' }, { processedAt: -1, updatedAt: -1 }),
    loadSources('crolearnedsources', {}, { learnedAt: -1 })
  ]);
  const sourceMap = new Map();
  for (const source of [...legacySources.map((row) => ({
    ...row, sourceType: row.kind, processedAt: row.learnedAt, status: 'legacy'
  })), ...currentSources]) {
    const sourceId = source.sourceId;
    const kind = source.sourceType || source.kind;
    if (mongoose.isValidObjectId(sourceId) && ['posts', 'comments'].includes(kind)) {
      sourceMap.set(`${kind}:${String(sourceId)}`, source);
    }
  }
  const sources = [...sourceMap.values()]
    .sort((a, b) => new Date(b.processedAt || b.updatedAt || b.learnedAt || 0)
      - new Date(a.processedAt || a.updatedAt || a.learnedAt || 0))
    .slice(safeOffset, safeOffset + safeLimit + 1);
  const hasMore = sources.length > safeLimit;
  const pageSources = sources.slice(0, safeLimit);

  const postIds = [];
  const commentIds = [];
  for (const source of pageSources) {
    const sourceId = source.sourceId;
    if (!mongoose.isValidObjectId(sourceId)) continue;
    if (source.sourceType === 'posts' || source.kind === 'posts') postIds.push(sourceId);
    if (source.sourceType === 'comments' || source.kind === 'comments') commentIds.push(sourceId);
  }

  const [posts, comments, facts] = await Promise.all([
    postIds.length ? Post.find({ _id: { $in: postIds } })
      .select('_id body author type createdAt updatedAt revision')
      .lean() : [],
    commentIds.length ? Comment.find({ _id: { $in: commentIds } })
      .select('_id body author post createdAt updatedAt')
      .lean() : [],
    (async () => {
      const sourceIds = pageSources
        .map((source) => source.sourceId)
        .filter((id) => mongoose.isValidObjectId(id));
      if (!sourceIds.length) return [];
      try {
        return await db.collection('cro_facts')
          .find({ sourceIds: { $in: sourceIds } })
          .project({ statement: 1, subjectKey: 1, predicate: 1, object: 1,
            confidence: 1, evidence: 1, sourceIds: 1, updatedAt: 1 })
          .limit(500)
          .toArray();
      } catch (error) {
        logger.warn('Could not read Cro extracted facts', error);
        return [];
      }
    })()
  ]);

  const authorIds = [...new Set([
    ...posts.map((post) => String(post.author)).filter(Boolean),
    ...comments.map((comment) => String(comment.author)).filter(Boolean),
  ])];
  const authors = authorIds.length ? await User.find({ _id: { $in: authorIds } })
    .select('_id name username').lean().catch(() => []) : [];
  const authorNames = new Map(authors.map((author) => [String(author._id), author.name || author.username || 'Member']));
  const postMap = new Map(posts.map((post) => [String(post._id), post]));
  const commentMap = new Map(comments.map((comment) => [String(comment._id), comment]));

  const documents = pageSources.flatMap((source) => {
    const sourceId = source.sourceId;
    if (!mongoose.isValidObjectId(sourceId)) return [];
    const key = String(sourceId);
    const kind = source.sourceType || source.kind;
    const document = kind === 'comments' ? commentMap.get(key) : postMap.get(key);
    if (!document) return [];
    const linkedFacts = facts.filter((fact) =>
      (fact.sourceIds || []).some((id) => String(id) === key));
    return [{
      kind,
      sourceId: key,
      body: String(document.body || '').slice(0, 4000),
      authorId: document.author ? String(document.author) : '',
      authorName: document.author ? authorNames.get(String(document.author)) || 'Member' : 'Member',
      createdAt: document.createdAt || source.sourceCreatedAt || source.processedAt || source.learnedAt || null,
      updatedAt: document.updatedAt || source.updatedAt || null,
      revision: document.revision || 0,
      status: source.status || 'processed',
      facts: linkedFacts.map((fact) => ({
        statement: String(fact.statement || ''),
        subjectKey: fact.subjectKey || '',
        predicate: fact.predicate || '',
        object: fact.object || '',
        confidence: Number(fact.confidence || 0),
        evidence: fact.evidence || 'user-generated',
      })).slice(0, 20),
    }];
  }).sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0));
  return { documents, hasMore };
}

async function getDashboard(user, { trainingPage = 1 } = {}) {
  const userId = user.id || user._id;
  const activityCutoff = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const [mine, history, jobs, failedJobs, state, adminTrainingDocuments] = await Promise.all([
    CroAction.find({ approver: userId, mode: 'for_user', status: 'proposed' }).sort({ createdAt: -1 }).limit(20).lean(),
    CroAction.find({
      $and: [
        { $or: [{ requestedBy: userId }, { approver: userId }] },
        { $or: [{ expiresAt: { $gt: new Date() } }, { expiresAt: { $exists: false }, updatedAt: { $gte: activityCutoff } }] }
      ],
      status: { $in: ['published', 'rejected', 'failed', 'expired'] },
    }).sort({ createdAt: -1 }).limit(15).lean(),
    CroJob.find({ requestedBy: userId, type: 'draft', status: { $in: ['pending', 'processing'] } }).sort({ createdAt: -1 }).limit(10).lean(),
    CroJob.find({ requestedBy: userId, type: 'draft', status: 'failed', updatedAt: { $gte: activityCutoff } }).sort({ updatedAt: -1 }).limit(10).lean(),
    CroState.findById('status').lean(),
    user.role === 'admin'
      ? getAdminTrainingDocuments(50, (Math.max(1, Number(trainingPage) || 1) - 1) * 50)
      : Promise.resolve({ documents: [], hasMore: false })
  ]);
  let adminQueue = [];
  if (user.role === 'admin') {
    adminQueue = (await CroAction.find({ mode: 'self', status: 'proposed' }).sort({ createdAt: -1 }).limit(30).lean()).filter((a) => approverRole(a) === 'admin');
  }
  const online = Boolean(state?.heartbeatAt) && Date.now() - new Date(state.heartbeatAt).getTime() < HEARTBEAT_FRESH_MS;
  return { mine, history, jobs, failedJobs, adminQueue,
    adminTrainingDocuments: adminTrainingDocuments.documents,
    adminTrainingHasMore: adminTrainingDocuments.hasMore,
    trainingPage: Math.max(1, Number(trainingPage) || 1),
    state: state || null, online, enabled: enabled(), replyNeedsApproval: replyNeedsApproval() };
}

async function getAdminLearningMonitor() {
  const db = mongoose.connection.db;
  if (mongoose.connection.readyState !== 1 || !db) {
    return { available: false, statistics: {}, operations: [], events: [] };
  }
  const learningJobs = db.collection('cro_learning_jobs');
  const examples = db.collection('cro_training_examples');
  const learnedSources = db.collection('crolearnedsources');
  const facts = db.collection('cro_facts');
  const concepts = db.collection('cro_concepts');
  const relationships = db.collection('cro_relationships');
  const eventsCollection = db.collection('cro_learning_events');
  const [
    posts, comments, factCount, conceptCount, relationshipCount,
    jobCounts, exampleCounts, jobs, events
  ] = await Promise.all([
    learnedSources.countDocuments({ kind: 'posts' }),
    learnedSources.countDocuments({ kind: 'comments' }),
    facts.countDocuments({}),
    concepts.countDocuments({}),
    relationships.countDocuments({}),
    learningJobs.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]).toArray(),
    examples.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]).toArray(),
    learningJobs.find({}).sort({ updatedAt: -1 }).limit(10).toArray(),
    eventsCollection.find({}).sort({ createdAt: -1 }).limit(10).toArray()
  ]);
  const jobStats = Object.fromEntries(jobCounts.map((row) => [row._id, row.count]));
  const exampleStats = Object.fromEntries(exampleCounts.map((row) => [row._id, row.count]));
  const postIds = jobs.filter((job) => job.sourceType === 'posts').map((job) => job.sourceId);
  const commentIds = jobs.filter((job) => job.sourceType === 'comments').map((job) => job.sourceId);
  const [postRows, commentRows] = await Promise.all([
    postIds.length ? Post.find({ _id: { $in: postIds }, status: 'published' })
      .select('_id body author community type createdAt updatedAt').lean() : [],
    commentIds.length ? Comment.find({ _id: { $in: commentIds } })
      .select('_id body author post createdAt updatedAt').lean() : []
  ]);
  const parentPostIds = [...new Set(commentRows.map((row) => String(row.post)).filter(Boolean))];
  const parentRows = parentPostIds.length ? await Post.find({
    _id: { $in: parentPostIds }, status: 'published'
  }).select('_id author community').lean() : [];
  const allAuthorIds = [...new Set([
    ...postRows.map((row) => String(row.author)),
    ...commentRows.map((row) => String(row.author)),
    ...parentRows.map((row) => String(row.author))
  ].filter(Boolean))];
  const [authors, privateCommunities] = await Promise.all([
    allAuthorIds.length ? User.find({
      _id: { $in: allAuthorIds }, isBot: { $ne: true },
      croAiOptOut: { $ne: true }, privacy: { $ne: 'followers' }
    }).select('_id name username').lean() : [],
    Community.find({ isPrivate: true }).select('_id').lean()
  ]);
  const allowedAuthors = new Set(authors.map((author) => String(author._id)));
  const authorNames = new Map(authors.map((author) => [
    String(author._id), author.name || author.username || 'Member'
  ]));
  const privateCommunityIds = new Set(privateCommunities.map((community) => String(community._id)));
  const publicPost = (post) => post && allowedAuthors.has(String(post.author))
    && (!post.community || !privateCommunityIds.has(String(post.community)));
  const postMap = new Map(postRows.filter(publicPost).map((post) => [String(post._id), post]));
  const parentMap = new Map(parentRows.filter(publicPost).map((post) => [String(post._id), post]));
  const commentMap = new Map(commentRows.filter((comment) =>
    allowedAuthors.has(String(comment.author)) && parentMap.has(String(comment.post)))
    .map((comment) => [String(comment._id), comment]));
  const operations = jobs.flatMap((job) => {
    const kind = job.sourceType;
    const sourceId = String(job.sourceId || '');
    const source = kind === 'comments' ? commentMap.get(sourceId) : postMap.get(sourceId);
    if (!source || !['posts', 'comments'].includes(kind)) return [];
    return [{
      sourceId, sourceType: kind, contentType: job.contentType || (kind === 'comments' ? 'comment' : source.type || 'post'),
      author: authorNames.get(String(source.author)) || 'Member',
      publishedAt: source.createdAt || job.sourceCreatedAt || null,
      startedAt: job.createdAt || null, updatedAt: job.updatedAt || null,
      stageStartedAt: job.stageStartedAt || null, stage: job.stage || job.status,
      status: job.status || 'pending', body: String(source.body || '').slice(0, 4000),
      result: job.result || {}, error: String(job.error || '').slice(0, 500)
    }];
  });
  const operationIds = operations.map((operation) => new mongoose.Types.ObjectId(operation.sourceId));
  const [linkedFacts, linkedRelationships, languageExamples] = operationIds.length
    ? await Promise.all([
      facts.find({ sourceIds: { $in: operationIds } })
        .project({ statement: 1, subjectKey: 1, predicate: 1, object: 1, confidence: 1, evidence: 1, claimStatus: 1, sourceIds: 1 })
        .limit(250).toArray(),
      relationships.find({ sourceIds: { $in: operationIds } })
        .project({ subjectKey: 1, predicate: 1, objectKey: 1, sourceIds: 1 })
        .limit(250).toArray(),
      examples.find({ sourceId: { $in: operationIds } })
        .project({ sourceId: 1, status: 1, attempts: 1, contentHash: 1, createdAt: 1, updatedAt: 1 })
        .limit(250).toArray()
    ])
    : [[], [], []];
  const sourceIdsFor = (row) => (row.sourceIds || []).map(String);
  const conceptKeys = [...new Set(linkedFacts.flatMap((fact) => [fact.subjectKey, fact.object]).filter(Boolean))];
  const conceptRows = conceptKeys.length
    ? await concepts.find({ key: { $in: conceptKeys } }).project({ key: 1, name: 1 }).limit(100).toArray()
    : [];
  const conceptNames = new Map(conceptRows.map((concept) => [concept.key, concept.name || concept.key]));
  for (const operation of operations) {
    const linkedToSource = (row) => sourceIdsFor(row).includes(operation.sourceId);
    operation.facts = linkedFacts.filter(linkedToSource).map((fact) => ({
      statement: String(fact.statement || ''), confidence: Number(fact.confidence || 0),
      evidence: String(fact.evidence || 'user-generated'),
      claimStatus: String(fact.claimStatus || 'unverified')
    })).slice(0, 20);
    operation.concepts = [...new Set(linkedFacts.filter(linkedToSource).flatMap((fact) =>
      [fact.subjectKey, fact.object].map((key) => conceptNames.get(key) || key).filter(Boolean)))].slice(0, 20);
    operation.relationships = linkedRelationships.filter(linkedToSource).map((relationship) =>
      `${relationship.subjectKey} ${relationship.predicate} ${relationship.objectKey}`).slice(0, 20);
    operation.languageExample = languageExamples.find((example) =>
      String(example.sourceId) === operation.sourceId) || null;
  }
  return {
    available: true,
    statistics: {
      posts, comments, facts: factCount, concepts: conceptCount, relationships: relationshipCount,
      learningJobs: jobStats, trainingExamples: exampleStats,
      pendingJobs: Number(jobStats.pending || 0) + Number(jobStats.processing || 0) + Number(jobStats.retry || 0),
      failedJobs: Number(jobStats.failed || 0),
      pendingTraining: Number(exampleStats.queued || 0) + Number(exampleStats.processing || 0),
      failedTraining: Number(exampleStats.failed || 0),
      completedTraining: Number(exampleStats.trained || 0)
    },
    operations,
    events: events.map((event) => ({
      kind: event.kind || '', sourceType: event.sourceType || '', sourceId: String(event.sourceId || ''),
      createdAt: event.createdAt || null, concepts: Number(event.concepts || 0),
      facts: Number(event.facts || 0), relationships: Number(event.relationships || 0),
      duplicateOf: event.duplicateOf ? String(event.duplicateOf) : ''
    }))
  };
}

// ------------------------------------------------------------------ background tick
async function notifyNewProposals() {
  const { notify } = interaction();
  const croId = await ensureCroUser();
  const fresh = await CroAction.find({ status: 'proposed', notifiedAt: null }).sort({ createdAt: 1 }).limit(50).lean();
  for (const action of fresh) {
    const role = approverRole(action);
    if (role === 'none') continue; // published on the next pass, nobody to ask
    const claimed = await CroAction.updateOne({ _id: action._id, notifiedAt: null }, { $set: { notifiedAt: new Date() } });
    if (!claimed.modifiedCount) continue;
    const label = action.kind === 'quote_post' ? 'a repost' : `a ${action.kind}`;
    if (role === 'requester') {
      await notify(action.approver, croId, 'cro', `drafted ${label} for you. Review it: nothing is published until you approve.`, undefined, undefined, 'Cro AI', '/cro');
    } else {
      const admins = await User.find({ role: 'admin', isBot: { $ne: true } }).select('_id').limit(10).lean();
      for (const admin of admins) await notify(admin._id, croId, 'cro', `has ${label} waiting for your approval.`, undefined, undefined, 'Cro AI', '/cro#admin');
    }
  }
  const failed = await CroJob.find({ type: 'draft', status: { $in: ['failed', 'skipped'] }, notifiedAt: null }).limit(50).lean();
  for (const job of failed) {
    const claimed = await CroJob.updateOne({ _id: job._id, notifiedAt: null }, { $set: { notifiedAt: new Date() } });
    if (claimed.modifiedCount) await notify(job.requestedBy, croId, 'cro', job.error || 'could not write that draft.', undefined, undefined, 'Cro AI', '/cro');
  }
}

async function publishAutomatic() {
  if (replyNeedsApproval()) return 0;
  const hour = new Date(Date.now() - 3600 * 1000);
  const cap = intEnv('CRO_AI_MAX_PER_HOUR', 60);
  let budget = cap - await CroAction.countDocuments({ mode: 'self', status: 'published', publishedAt: { $gte: hour } });
  if (budget <= 0) return 0;
  const waiting = await CroAction.find({ status: 'proposed', mode: 'self', origin: 'ping', kind: { $in: [...AUTO_KINDS] } }).sort({ createdAt: 1 }).limit(Math.min(10, budget)).lean();
  let done = 0;
  for (const action of waiting) {
    await executeAction(action._id);
    done += 1;
    budget -= 1;
  }
  return done;
}

async function tick() {
  if (!enabled() || mongoose.connection.readyState !== 1) return;
  try {
    if (!(await ensureCroUser())) return;
    await publishAutomatic();
    await notifyNewProposals();
    const expiredAt = new Date();
    await CroAction.updateMany(
      { status: 'proposed', createdAt: { $lt: new Date(expiredAt.getTime() - PROPOSAL_TTL_MS) } },
      { $set: { status: 'expired', expiresAt: new Date(expiredAt.getTime() + 3 * 60 * 60 * 1000) } }
    );
  } catch (error) {
    logger.error('Cro AI tick failed', error);
  }
}

let timer = null;
let pythonProcess = null;
let pythonRestartTimer = null;
let pythonStopping = false;
let pythonRestartDelay = 2000;

function startLocalPythonBrain() {
  if (pythonProcess || pythonRestartTimer || pythonStopping || process.env.NODE_ENV === 'test') return;
  if (process.env.CRO_AI_LOCAL_WORKER === 'off') {
    logger.warn('Cro AI local Python worker is disabled (CRO_AI_LOCAL_WORKER=off).');
    return;
  }
  if (!process.env.MONGODB_URI) {
    logger.warn('Cro AI cannot start: MONGODB_URI is missing.');
    return;
  }

  const projectRoot = path.resolve(__dirname, '..', '..');
  const brainDir = path.join(projectRoot, 'cro-ai');
  const script = path.join(brainDir, 'run.py');
  const configuredPython = (process.env.CRO_AI_PYTHON || '').trim();
  const executable = configuredPython || (process.platform === 'win32' ? 'py' : 'python3');
  const args = configuredPython ? [script] : (process.platform === 'win32' ? ['-3', script] : [script]);

  // The same ephemeral secret is inherited by Python and used only for the loopback wake endpoint.
  if (!process.env.CRO_AI_TOKEN) process.env.CRO_AI_TOKEN = crypto.randomBytes(32).toString('hex');
  process.env.CRO_AI_PORT = process.env.CRO_AI_PORT || '8100';

  logger.info(`Starting Cro AI locally with ${executable} ${args.join(' ')}`);
  try {
    pythonProcess = spawn(executable, args, {
      cwd: brainDir,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
  } catch (error) {
    pythonProcess = null;
    logger.error('Could not start the local Cro AI Python process.', error);
    schedulePythonRestart();
    return;
  }

  pythonProcess.stdout?.on('data', (chunk) => {
    for (const line of String(chunk).split(/\r?\n/).filter(Boolean)) logger.info(`[Cro AI] ${line}`);
  });
  pythonProcess.stderr?.on('data', (chunk) => {
    for (const line of String(chunk).split(/\r?\n/).filter(Boolean)) logger.warn(`[Cro AI] ${line}`);
  });
  pythonProcess.once('error', (error) => {
    logger.error('Cro AI Python process could not be launched. Install cro-ai/requirements.txt and check CRO_AI_PYTHON.', error);
    if (pythonProcess) pythonProcess = null;
    schedulePythonRestart();
  });
  pythonProcess.once('exit', (code, signal) => {
    const wasStopping = pythonStopping;
    pythonProcess = null;
    if (wasStopping) return;
    logger.error(`Cro AI Python process exited (code=${code}, signal=${signal || 'none'}).`);
    schedulePythonRestart();
  });
}

function schedulePythonRestart() {
  if (pythonStopping || pythonRestartTimer || process.env.NODE_ENV === 'test') return;
  const delay = pythonRestartDelay;
  pythonRestartDelay = Math.min(pythonRestartDelay * 2, 30000);
  pythonRestartTimer = setTimeout(() => {
    pythonRestartTimer = null;
    startLocalPythonBrain();
  }, delay);
  pythonRestartTimer.unref?.();
}

function startCroAiWorker() {
  if (timer || !enabled()) return;
  pythonStopping = false;
  ensureCroUser().catch((error) => logger.error('Cro AI account could not be created', error));
  startLocalPythonBrain();
  timer = setInterval(tick, TICK_MS);
  timer.unref?.();
}
function stopCroAiWorker() {
  if (timer) clearInterval(timer);
  timer = null;
  pythonStopping = true;
  if (pythonRestartTimer) clearTimeout(pythonRestartTimer);
  pythonRestartTimer = null;
  if (pythonProcess) {
    const child = pythonProcess;
    pythonProcess = null;
    child.kill('SIGTERM');
    let exited = false;
    child.once('exit', () => { exited = true; });
    const killTimer = setTimeout(() => {
      if (!exited) child.kill('SIGKILL');
    }, 4000);
    killTimer.unref?.();
  }
}

module.exports = {
  CRO_HANDLES, PING_PATTERN, AUTO_KINDS, DRAFT_KINDS, CroPublishError,
  enabled, replyNeedsApproval, croEmail, ensureCroUser, getCroUserId, isCroUserId, hasPing,
  handlePing, createDraftJob, approverRole, canDecide, integrityProblem, executeAction, approveAction, rejectAction,
  setOptOut, getDashboard, getAdminTrainingDocuments, getAdminLearningMonitor, publishAutomatic, notifyNewProposals, tick, startCroAiWorker, stopCroAiWorker, wake, trimWords,
  _resetForTests: () => { croUserId = ''; }
};
