const test = require('node:test');
const assert = require('node:assert/strict');
const router = require('../src/routes/web');
const controller = require('../src/controllers/webController');
const interactionController = require('../src/controllers/interactionController');
const Community = require('../src/models/Community');
const Post = require('../src/models/Post');
const User = require('../src/models/User');
const { requireAuth } = require('../src/middleware/auth');

test('public post listing is unauthenticated and registered before post detail', () => {
  const listingIndex = router.stack.findIndex((layer) => layer.route?.path === '/posts' && layer.route.methods.get);
  const detailIndex = router.stack.findIndex((layer) => layer.route?.path === '/posts/:id' && layer.route.methods.get);

  assert.ok(listingIndex >= 0);
  assert.ok(detailIndex > listingIndex);
  assert.equal(router.stack[listingIndex].route.stack.length, 1);
  for (const path of ['/posts/:id/like', '/posts/:id/poll/vote', '/posts/:id/comments']) {
    const interaction = router.stack.find((layer) => layer.route?.path === path && layer.route.methods.post);
    assert.ok(interaction, `${path} should remain a route`);
    assert.ok(interaction.route.stack.some((handler) => handler.handle === requireAuth), `${path} should require sign-in`);
  }
});

test('public search is crawlable and safely excludes private profiles and communities', async (t) => {
  const searchRoute = router.stack.find((layer) => layer.route?.path === '/search' && layer.route.methods.get);
  assert.ok(searchRoute);
  assert.equal(searchRoute.route.stack.length, 2);
  assert.equal(searchRoute.route.stack[1].handle, controller.search);

  const users = [{ _id: 'public-user', name: 'Public member', bio: '', hashtags: [], profilePicture: '' }];
  const communities = [{ _id: 'public-community', slug: 'public-community', name: 'Public community' }];
  const posts = [{ _id: 'public-post', author: { name: 'Public member' }, body: 'Cats are lovely' }];
  let userFilter;
  let communityFilter;
  let postFilter;
  t.mock.method(User, 'find', (filter) => {
    if (filter?.privacy === 'followers') return { distinct: async () => ['private-user'] };
    userFilter = filter;
    return { limit() { return this; }, select() { return this; }, lean: async () => users };
  });
  t.mock.method(Community, 'find', (filter) => {
    if (filter?.isPrivate === true) return { distinct: async () => ['private-community'] };
    communityFilter = filter;
    return { sort() { return this; }, limit() { return this; }, select() { return this; }, lean: async () => communities };
  });
  t.mock.method(Post, 'find', (filter) => {
    postFilter = filter;
    return {
      sort() { return this; }, limit() { return this; }, populate() { return this; },
      lean: async () => posts
    };
  });
  const response = {
    locals: { appUrl: 'https://crowdwide.example' },
    render(view, data) { this.view = view; this.data = data; }
  };
  await controller.search({ query: { q: 'cats' }, session: {} }, response);

  assert.equal(response.view, 'pages/search');
  assert.equal(response.data.noIndex, false);
  assert.equal(response.data.canonicalUrl, 'https://crowdwide.example/search?q=cats');
  assert.equal(userFilter.privacy, 'public');
  assert.equal(communityFilter.isPrivate, false);
  assert.deepEqual(postFilter.author.$nin, ['private-user']);
  assert.deepEqual(postFilter.community.$nin, ['private-community']);
  assert.equal(response.data.structuredData.mainEntity.numberOfItems, 3);
});

test('reply-with-post pages are indexable only on the first page when replies exist', async (t) => {
  const sourceId = '507f1f77bcf86cd799439011';
  let replyCount = 1;
  t.mock.method(Post, 'findOne', () => ({
    select() { return this; }, populate() { return this; },
    lean: async () => ({ _id: sourceId, body: 'Original post', author: { _id: '507f1f77bcf86cd799439012', name: 'Asha' }, status: 'published' })
  }));
  t.mock.method(Post, 'find', () => ({
    sort() { return this; }, skip() { return this; }, limit() { return this; }, populate() { return this; },
    lean: async () => []
  }));
  t.mock.method(Post, 'countDocuments', async () => replyCount);
  t.mock.method(Post, 'updateOne', async () => ({}));
  t.mock.method(User, 'find', () => ({ distinct: async () => [] }));
  t.mock.method(User, 'findById', () => ({ select() { return this; }, lean: async () => ({ privacy: 'public' }) }));
  t.mock.method(Community, 'find', () => ({ distinct: async () => [] }));
  const response = {
    locals: { appUrl: 'https://crowdwide.example' },
    render(view, data) { this.view = view; this.data = data; }
  };
  const req = { params: { id: sourceId }, query: {}, session: {} };

  await interactionController.replyPostsPage(req, response);
  assert.equal(response.data.noIndex, false);
  assert.equal(response.data.canonicalUrl, `https://crowdwide.example/posts/${sourceId}/replies-with-posts`);

  req.query.page = '2';
  await interactionController.replyPostsPage(req, response);
  assert.equal(response.data.noIndex, true);

  replyCount = 0;
  req.query.page = '1';
  await interactionController.replyPostsPage(req, response);
  assert.equal(response.data.noIndex, true);
});

test('robots allows search and authenticated dashboard URLs to be crawled', () => {
  const response = {
    type(value) { this.contentType = value; return this; },
    send(value) { this.body = value; return this; }
  };
  controller.robots({}, response);

  assert.doesNotMatch(response.body, /Disallow: \/(search|dashboard)/);
});

test('public post listing filters by type, pages results, and provides collection SEO data', async (t) => {
  const posts = Array.from({ length: 21 }, (_, index) => ({
    _id: `post-${index}`,
    type: 'article',
    body: `Article ${index}`,
    author: { _id: `author-${index}`, name: `Author ${index}` },
    likes: [],
    createdAt: new Date('2026-10-01T00:00:00Z')
  }));
  let communityFilter;
  let postFilter;
  let postQuery;
  t.mock.method(User, 'find', () => ({ distinct: async () => [] }));
  t.mock.method(Community, 'find', (filter) => {
    communityFilter = filter;
    return { distinct: () => Promise.resolve(['private-community']) };
  });
  t.mock.method(Post, 'find', (filter) => {
    postFilter = filter;
    postQuery = {
      sort(value) { this.sortValue = value; return this; },
      skip(value) { this.skipValue = value; return this; },
      limit(value) { this.limitValue = value; return this; },
      populate() { return this; },
      lean() { return Promise.resolve(posts); }
    };
    return postQuery;
  });
  t.mock.method(Post, 'distinct', async () => ['public-1']);
  t.mock.method(Post, 'countDocuments', () => Promise.resolve(37));
  t.mock.method(Post, 'distinct', async () => []);

  const response = {
    locals: { appUrl: 'https://crowdwide.example/' },
    render(view, data) { this.view = view; this.data = data; }
  };
  await controller.publicPosts({ query: { type: 'article', page: '2' }, session: {} }, response);

  assert.deepEqual(communityFilter, { isPrivate: true });
  assert.equal(postFilter.type, 'article');
  assert.deepEqual(postFilter.community, { $nin: ['private-community'] });
  assert.equal(postFilter.status, 'published');
  assert.equal(postFilter.moderationStatus.$ne, 'reported');
  assert.equal(postQuery.skipValue, 20);
  assert.equal(postQuery.limitValue, 21);
  assert.equal(response.view, 'pages/public-posts');
  assert.equal(response.data.posts.length, 20);
  assert.ok(response.data.thirdPartyFeedAdAfter >= 14 && response.data.thirdPartyFeedAdAfter <= 19);
  assert.equal(response.data.total, 37);
  assert.equal(response.data.noIndex, true);
  assert.equal(response.data.canonicalUrl, 'https://crowdwide.example/posts?type=article');
  assert.equal(response.data.structuredData.mainEntity.itemListElement[0].url, 'https://crowdwide.example/posts/post-0');

  response.locals.currentUser = { adFreeUntil: new Date(Date.now() + 60_000) };
  await controller.publicPosts({ query: { type: 'article', page: '2' }, session: {} }, response);
  assert.equal(response.data.thirdPartyFeedAdAfter, 0);
});

test('sitemap includes public post URLs but excludes private community posts at query time', async (t) => {
  const originalAppUrl = process.env.APP_URL;
  process.env.APP_URL = 'https://crowdwide.example/';
  t.after(() => {
    if (originalAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = originalAppUrl;
  });
  let communityFilter;
  let postFilter;
  t.mock.method(User, 'find', (filter) => {
    if (filter?.privacy === 'public') {
      return {
        sort() { return this; }, limit() { return this; }, select() { return this; },
        lean: async () => [{ _id: 'public-user', updatedAt: new Date('2026-10-02T00:00:00Z') }]
      };
    }
    return { distinct: async () => [] };
  });
  t.mock.method(Community, 'find', (filter) => {
    communityFilter = filter;
    if (filter?.isPrivate === true) return { distinct: () => Promise.resolve(['private-community']) };
    return {
      sort() { return this; }, limit() { return this; }, select() { return this; },
      lean: async () => [{ slug: 'public-community', updatedAt: new Date('2026-10-03T00:00:00Z') }]
    };
  });
  t.mock.method(Post, 'find', (filter) => {
    postFilter = filter;
    return {
      sort() { return this; },
      limit() { return this; },
      select() { return this; },
      lean() { return Promise.resolve([{ _id: 'public-1', updatedAt: new Date('2026-10-01T00:00:00Z') }]); }
    };
  });
  const response = {
    set(name, value) { this.headers ||= {}; this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    type(value) { this.contentType = value; return this; },
    send(value) { this.body = value; return this; }
  };
  await controller.sitemap({}, response);

  assert.deepEqual(communityFilter, { isPrivate: false });
  assert.deepEqual(postFilter.community, { $nin: ['private-community'] });
  assert.equal(postFilter.status, 'published');
  assert.match(response.body, /https:\/\/crowdwide\.example\/posts\/public-1/);
  assert.match(response.body, /https:\/\/crowdwide\.example\/posts\/public-1\/replies-with-posts/);
  assert.match(response.body, /https:\/\/crowdwide\.example\/u\/public-user/);
  assert.match(response.body, /https:\/\/crowdwide\.example\/communities\/public-community/);
  assert.match(response.body, /https:\/\/crowdwide\.example\/posts\?type=article/);
  assert.match(response.body, /<lastmod>2026-10-01T00:00:00\.000Z<\/lastmod>/);
});
