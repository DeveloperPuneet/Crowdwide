const croAi = require('../services/croAi');
const Community = require('../models/Community');
const logger = require('../services/logger');

const flash = (req, type, message) => { req.session.flash = { type, message }; };
const sessionUser = (req) => ({ id: req.session.user.id, role: req.session.user.role });
const back = (res, hash = '') => res.redirect(`/cro${hash}`);

// GET /cro - Cro AI: drafts waiting for the member's approval, the "ask Cro" form, history, privacy switch.
exports.page = async (req, res) => {
  const user = sessionUser(req);
  const data = await croAi.getDashboard(user);
  const communities = await Community.find({ $or: [{ members: user.id }, { owner: user.id }] }).select('name').sort({ name: 1 }).limit(50).lean().catch(() => []);
  res.render('pages/cro', { title: 'Cro AI', pagePath: '/cro', noIndex: true, ...data, communities, isAdmin: user.role === 'admin' });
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

exports.optOut = async (req, res) => {
  const on = req.body.optOut === 'on' || req.body.optOut === 'true';
  await croAi.setOptOut(req.session.user.id, on);
  flash(req, 'success', on ? 'Cro will no longer learn from your posts.' : 'Cro may learn from your public posts again.');
  back(res);
};
