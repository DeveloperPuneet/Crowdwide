// Admins and moderators who signed up with Google or GitHub have no password, so the admin and
// moderator panels cannot be opened (they are protected by it). Until they add one, every page
// view sends them to /account/set-password. Regular members are only reminded (setup card, notification,
// Settings > Security), never blocked.
const ALLOWED = [
  /^\/account\/(?:set-password|panel-password)/,
  /^\/auth\//,
  /^\/(?:css|js|images|vendor|media|api|manifest\.webmanifest|sw\.js|offline\.html|robots\.txt|sitemap\.xml|rss\.xml)(?:\/|$)/
];

function passwordGate(req, res, next) {
  const user = res.locals.currentUser;
  if (!user?.needsPanelPassword || req.method !== 'GET') return next();
  if (req.get('X-Requested-With') === 'XMLHttpRequest' || ALLOWED.some((pattern) => pattern.test(req.path))) return next();
  const target = req.originalUrl && req.originalUrl.length <= 200 ? `?next=${encodeURIComponent(req.originalUrl)}` : '';
  return res.redirect(`/account/set-password${target}`);
}

module.exports = passwordGate;
