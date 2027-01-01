const test = require('node:test');
const assert = require('node:assert/strict');
const { NEWSLETTER_CRON, NEWSLETTER_LOCAL_MINUTE, buildNewsletterSelection, buildExternalNewsletterSelection } = require('../src/services/newsletterWorker');
const User = require('../src/models/User');

test('newsletter delivery targets Sunday 10:30 on each member\'s own clock and email options default on', () => {
  // The worker ticks every 15 minutes and checks each member's local time (see newsletter-schedule.test.js).
  assert.equal(NEWSLETTER_CRON, '*/15 * * * *');
  assert.equal(NEWSLETTER_LOCAL_MINUTE, 10 * 60 + 30);
  assert.equal(User.schema.path('notificationPreferences.emailNewsletter').defaultValue, true);
  assert.equal(User.schema.path('notificationPreferences.emailUnreadSummary').defaultValue, true);
});

test('newsletter selection returns 10 personalized, five trending, and five community posts without repeats', () => {
  const now = Date.now();
  const createdAt = new Date(now - 24 * 60 * 60 * 1000);
  const personalized = Array.from({ length: 10 }, (_, index) => ({
    _id: `personalized-${index}`, author: { _id: `author-${index}`, name: 'Member' }, createdAt,
    hashtags: ['makers'], likes: []
  }));
  const trending = Array.from({ length: 5 }, (_, index) => ({
    _id: `trending-${index}`, author: { _id: `trending-author-${index}` }, createdAt,
    hashtags: [], likes: Array(20 - index).fill('reader')
  }));
  const communityPosts = Array.from({ length: 5 }, (_, index) => ({
    _id: `community-${index}`, author: { _id: `community-author-${index}` }, createdAt,
    community: { _id: `joined-${index}`, name: 'A community', isPrivate: index === 0 },
    hashtags: [], likes: []
  }));
  const posts = [
    ...personalized,
    ...trending,
    ...communityPosts,
    { _id: 'already-sent', author: { _id: 'writer' }, createdAt, hashtags: ['makers'], likes: [] },
    { _id: 'private', author: { _id: 'writer' }, community: { _id: 'private-community', isPrivate: true }, createdAt, hashtags: ['makers'], likes: [1] }
  ];
  const user = {
    _id: 'reader',
    newsletterSentPosts: ['already-sent'],
    joinedCommunities: ['joined-0', 'joined-1', 'joined-2', 'joined-3', 'joined-4']
  };

  const result = buildNewsletterSelection(posts, user, new Map([['makers', 1]]), now);

  assert.equal(result.personalizedPosts.length, 10);
  assert.equal(result.trendingPosts.length, 5);
  assert.equal(result.communityPosts.length, 5);
  const selectedIds = [...result.personalizedPosts, ...result.trendingPosts, ...result.communityPosts].map((post) => String(post._id));
  assert.equal(new Set(selectedIds).size, 20);
  assert.ok(!selectedIds.includes('already-sent'));
  assert.ok(!selectedIds.includes('private'));
  assert.ok(result.personalizedPosts.every((post) => post.hashtags.includes('makers')));
  assert.ok(result.trendingPosts.every((post) => post._id.startsWith('trending-')));
  assert.ok(result.communityPosts.every((post) => post.community));
});

test('newsletter adds up to five fresh external stories, ranks interests and never repeats them', () => {
  const now = Date.now();
  const items = Array.from({ length: 7 }, (_, index) => ({
    _id: `external-${index}`,
    canonicalUrl: `https://example.com/story-${index}`,
    title: index === 0 ? 'JavaScript community update' : `General technology story ${index}`,
    excerpt: 'A short summary for readers.',
    sourceName: 'Example Source',
    publishedAt: new Date(now - index * 60 * 60 * 1000),
    active: true
  }));
  items.push({
    _id: 'stale',
    canonicalUrl: 'https://example.com/stale',
    title: 'JavaScript old story',
    publishedAt: new Date(now - 40 * 24 * 60 * 60 * 1000),
    active: true
  });
  const user = { newsletterSentExternalItems: ['external-1'] };
  const selected = buildExternalNewsletterSelection(items, user, new Map([['javascript', 1]]), now);
  assert.equal(selected.length, 5);
  assert.ok(selected.some((item) => item._id === 'external-0'));
  assert.ok(!selected.some((item) => ['external-1', 'stale'].includes(item._id)));
  assert.equal(new Set(selected.map((item) => item.canonicalUrl)).size, selected.length);
});
