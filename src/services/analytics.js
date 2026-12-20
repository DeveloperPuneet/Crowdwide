// Small GA4 event queue. Only allow known event names and non-identifying parameters;
// never send names, email addresses, post text, or other personal content to analytics.
const ALLOWED_EVENTS = new Set([
  'sign_up',
  'login',
  'email_verified',
  'onboarding_started',
  'onboarding_completed',
  'onboarding_skipped',
  'first_post_published'
]);
const ALLOWED_METHODS = new Set(['email', 'google', 'github']);

function queueAnalyticsEvent(req, name, params = {}) {
  if (!req?.session || !ALLOWED_EVENTS.has(name)) return;
  const safeParams = {};
  if (ALLOWED_METHODS.has(params.method)) safeParams.method = params.method;
  req.session.analyticsEvents = [
    ...(Array.isArray(req.session.analyticsEvents) ? req.session.analyticsEvents : []),
    { name, params: safeParams }
  ].slice(-10);
}

function consumeAnalyticsEvents(req) {
  const events = Array.isArray(req?.session?.analyticsEvents) ? req.session.analyticsEvents : [];
  if (req?.session) delete req.session.analyticsEvents;
  return events.filter((event) => event && ALLOWED_EVENTS.has(event.name)).slice(0, 10).map((event) => {
    const params = {};
    if (ALLOWED_METHODS.has(event.params?.method)) params.method = event.params.method;
    return { name: event.name, params };
  });
}

module.exports = { queueAnalyticsEvent, consumeAnalyticsEvents };
