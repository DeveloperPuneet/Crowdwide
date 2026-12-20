const test = require('node:test');
const assert = require('node:assert/strict');
const { queueAnalyticsEvent, consumeAnalyticsEvents } = require('../src/services/analytics');

test('analytics queue only stores allowlisted events and non-identifying methods', () => {
  const req = { session: {} };
  queueAnalyticsEvent(req, 'sign_up', { method: 'email', email: 'private@example.com' });
  queueAnalyticsEvent(req, 'login', { method: 'unknown-provider' });
  queueAnalyticsEvent(req, 'not_an_allowed_event', { method: 'email' });

  assert.deepEqual(req.session.analyticsEvents, [
    { name: 'sign_up', params: { method: 'email' } },
    { name: 'login', params: {} }
  ]);
});

test('analytics events are consumed once and invalid stored data is discarded', () => {
  const req = { session: { analyticsEvents: [
    { name: 'onboarding_completed', params: {} },
    { name: 'bad_event', params: { email: 'private@example.com' } },
    { name: 'sign_up', params: { method: 'github', email: 'private@example.com' } }
  ] } };

  assert.deepEqual(consumeAnalyticsEvents(req), [
    { name: 'onboarding_completed', params: {} },
    { name: 'sign_up', params: { method: 'github' } }
  ]);
  assert.equal(req.session.analyticsEvents, undefined);
  assert.deepEqual(consumeAnalyticsEvents(req), []);
});
