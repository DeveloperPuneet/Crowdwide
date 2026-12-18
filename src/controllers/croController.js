const croAi = require('../services/croAi');
const Community = require('../models/Community');
const CroConversation = require('../models/CroConversation');
const CroJob = require('../models/CroJob');
const logger = require('../services/logger');

const flash = (req, type, message) => { req.session.flash = { type, message }; };
const sessionUser = (req) => ({ id: req.session.user.id, role: req.session.user.role });
const back = (res, hash = '') => res.redirect(`/cro${hash}`);

// GET /cro - Cro AI: drafts waiting for the member's approval, chat, and recent activity.
exports.page = async (req, res) => {
  const user = sessionUser(req);
  const parsedPage = Number.parseInt(req.query.trainingPage, 10);
  const trainingPage = Number.isFinite(parsedPage) ? Math.min(101, Math.max(1, parsedPage)) : 1;
  const data = await croAi.getDashboard(user, { trainingPage });
  const [communities, chatConversation] = await Promise.all([
    Community.find({ $or: [{ members: user.id }, { owner: user.id }] }).select('name').sort({ name: 1 }).limit(50).lean().catch(() => []),
    CroConversation.findOne({ user: user.id }).lean()
  ]);
  res.render('pages/cro', { title: 'Cro AI', pagePath: '/cro', noIndex: true, ...data, communities,
    chatConversation, chatMessages: chatConversation?.messages || [], isAdmin: user.role === 'admin' });
};

// POST /cro/ask - queue a draft. Nothing is published: the draft comes back for the member to approve.
exports.ask = async (req, res) => {
  const result = await croAi.createDraftJob({
    userId: req.session.user.id,
    kind: String(req.body.kind || ''),
    topic: req.body.topic,
    communityId: req.body.community
  });
  flash(req, result.ok ? 'success' : 'error', result.ok ? 'Cro is writing your draft. It will show up here for you to review.' : result.error);
  back(res);
};

exports.chat = async (req, res) => {
  const text = String(req.body.message || '').replace(/\s+/g, ' ').trim();
  if (!text || text.length > 1800) {
    return res.status(400).json({ ok: false, error: 'Write a message of up to 1,800 characters.' });
  }
  if (!croAi.enabled()) return res.status(503).json({ ok: false, error: 'Cro AI is currently disabled.' });
  try {
    const userId = req.session.user.id;
    let conversation = await CroConversation.findOne({ user: userId });
    if (!conversation) conversation = await CroConversation.create({ user: userId, messages: [] });
    conversation.messages.push({ role: 'user', content: text, job: null });
    if (conversation.messages.length > 200) conversation.messages.splice(0, conversation.messages.length - 200);
    await conversation.save();
    const userMessageId = conversation.messages[conversation.messages.length - 1]._id;
    const job = await CroJob.create({ type: 'chat', requestedBy: userId, conversation: conversation._id, text });
    await CroConversation.updateOne(
      { _id: conversation._id, 'messages._id': userMessageId },
      { $set: { 'messages.$.job': job._id, lastJob: job._id } },
    );
    croAi.wake();
    return res.json({ ok: true, conversationId: String(conversation._id), jobId: String(job._id) });
  } catch (error) {
    logger.error('Cro chat could not be queued', error);
    return res.status(500).json({ ok: false, error: 'Cro could not receive that message. Please try again.' });
  }
};

exports.chatStatus = async (req, res) => {
  if (!/^[a-f\d]{24}$/i.test(String(req.params.id || ''))) return res.status(404).json({ ok: false });
  const conversation = await CroConversation.findOne({ _id: req.params.id, user: req.session.user.id }).lean();
  if (!conversation) return res.status(404).json({ ok: false });
  const job = await CroJob.findOne({ _id: req.query.jobId, requestedBy: req.session.user.id, conversation: conversation._id })
    .select('status error').lean();
  return res.json({ ok: true, status: job?.status || 'done', error: job?.error || '', messages: conversation.messages || [] });
};

exports.clearChat = async (req, res) => {
  try {
    const userId = req.session.user.id;
    await CroConversation.deleteOne({ user: userId });
    await CroJob.deleteMany({ requestedBy: userId, type: 'chat' });
    if (req.xhr || req.get('accept')?.includes('application/json')) return res.json({ ok: true });
    flash(req, 'success', 'Your Cro chat history has been cleared.');
    return back(res);
  } catch (error) {
    logger.error('Cro chat history could not be cleared', error);
    if (req.xhr || req.get('accept')?.includes('application/json')) {
      return res.status(500).json({ ok: false, error: 'Cro chat history could not be cleared. Please try again.' });
    }
    flash(req, 'error', 'Cro chat history could not be cleared. Please try again.');
    return back(res);
  }
};

exports.jobStatus = async (req, res) => {
  const jobs = await CroJob.find({
    requestedBy: req.session.user.id,
    type: 'draft',
    status: { $in: ['pending', 'processing'] }
  }).select('_id').lean();
  return res.json({ ok: true, jobIds: jobs.map((job) => String(job._id)) });
};

exports.adminLearningStatus = async (req, res) => {
  if (req.session.user?.role !== 'admin') return res.status(403).json({ ok: false });
  try {
    return res.json({ ok: true, ...(await croAi.getAdminLearningMonitor()) });
  } catch (error) {
    logger.error('Cro admin learning status could not be loaded', error);
    return res.status(503).json({ ok: false, error: 'Learning status is temporarily unavailable.' });
  }
};

exports.approve = async (req, res) => {
  const result = await croAi.approveAction({
    actionId: req.params.id,
    user: sessionUser(req),
    edits: { body: req.body.body, pollQuestion: req.body.pollQuestion, pollOptions: req.body.pollOptions }
  }).catch((error) => { logger.error('Cro approve failed', error); return { ok: false, error: 'Something went wrong. Please try again.' }; });
  flash(req, result.ok ? 'success' : 'error', result.ok ? 'Published.' : (result.error || 'Could not publish that.'));
  back(res, req.body.from === 'admin' ? '#admin' : '');
};

exports.reject = async (req, res) => {
  const result = await croAi.rejectAction({ actionId: req.params.id, user: sessionUser(req) })
    .catch((error) => { logger.error('Cro reject failed', error); return { ok: false, error: 'Something went wrong. Please try again.' }; });
  flash(req, result.ok ? 'success' : 'error', result.ok ? 'Draft discarded.' : (result.error || 'Could not do that.'));
  back(res, req.body.from === 'admin' ? '#admin' : '');
};
