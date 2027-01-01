// Renders the main templates with stub data so a broken template (bad include,
// undefined variable, ...) fails here instead of on a live page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const { icon } = require('../src/utils/icons');
const { renderMentions, renderRichBody, renderInlineText } = require('../src/services/mentions');
const { plainText, preview } = require('../src/utils/textPreview');
const { sendMessageAttachment } = require('../src/controllers/chatController');
const webController = require('../src/controllers/webController');
const Post = require('../src/models/Post');
const { COMMUNITY_CATEGORIES } = require('../src/utils/communityCategories');
const { TASK_LABELS } = require('../src/services/maintenance');

const views = path.join(__dirname, '..', 'src', 'views');
const currentUser = { id: 'u1', name: 'Puneet K', email: 'p@x.com', role: 'user', profilePicture: '' };
const base = { icon, renderMentions, renderRichBody, renderInlineText, plainText, preview, csrfToken: 'tok', flash: null, currentUser, appUrl: 'http://x', gifsEnabled: true, communityCategories: COMMUNITY_CATEGORIES };
const render = (file, data = {}) => ejs.renderFile(path.join(views, file), { ...base, ...data });
const post = (i, extra = {}) => ({ _id: `p${i}`, author: { _id: `a${i}`, name: `Author ${i}` }, body: `Hello #tag ${i}`, type: 'post', likes: [1, 2], commentsCount: 3, sharesCount: 4, viewsCount: 9, hashtags: ['tag'], community: null, createdAt: new Date(), status: 'published', reactions: {}, media: [], ...extra });

test('new social feature pages render with empty and populated states', async () => {
  const post = { _id: 'p1', author: { _id: 'u2', name: 'Asha' }, body: 'A thoughtful conversation', type: 'post', status: 'published', likes: [], commentsCount: 2, sharesCount: 1, viewsCount: 8, community: null, hashtags: ['coding'] };
  const topics = await render('pages/topics.ejs', { title: 'Topics you follow', topics: ['coding', 'ai'], trendingHashtags: [{ tag: 'design', posts: 4 }], posts: [post] });
  const topicDiscovery = await render('pages/topics.ejs', { title: 'Topics you follow', topics: [], trendingHashtags: [{ tag: 'design', posts: 4 }], posts: [] });
  const conversations = await render('pages/conversations.ejs', { title: 'Your Conversations', posts: [post] });
  const recent = await render('pages/recently-viewed.ejs', { title: 'Recently Viewed', posts: [post] });
  const members = await render('pages/community-members.ejs', {
    title: 'Design Lab members', pagePath: '/communities/design-lab/members', community: { name: 'Design Lab', slug: 'design-lab' },
    memberStats: { total: 1, moderators: 0, activeThisMonth: 1, contributions: 16 },
    members: [{ _id: 'u2', name: 'Asha', bio: 'Product designer', hashtags: ['culture'], followedTopics: ['design'], posts: 4, comments: 12, recentPosts: 2, recentComments: 1, contributionScore: 24, communityRole: 'owner', isVerified: true }]
  });
  assert.match(topics, /Topics you're following/);
  assert.match(topics, /Latest from your topics/);
  assert.match(topics, /class="feature-nav" aria-label="Your activity"/);
  assert.match(topics, /href="\/search">Discover topics/);
  assert.match(topics, /class="topic-follow-form" data-async-interaction data-topic="coding" data-following="true"/);
  assert.match(topicDiscovery, /class="topic-follow-form" data-async-interaction data-topic="design" data-following="false"/);
  assert.match(conversations, /Posts you're part of/);
  assert.match(conversations, /href="\/dashboard">Start a conversation/);
  assert.match(recent, /Posts you've opened/);
  assert.match(recent, /href="\/top">Explore popular posts/);
  assert.match(members, /Top contributor/);
  assert.match(members, /class="member-role-badge role-owner">Owner/);
  assert.match(members, /class="member-verified-badge">Verified/);
  assert.match(members, /<span>Conversations<\/span>/);
  assert.match(members, /<span>Recent posts<\/span>/);
  assert.match(members, /Followed topics/);
  assert.match(members, /href="\/search\?q=%23design">#design/);
  assert.doesNotMatch(members, /q=%23culture/, 'profile hashtags should not be presented as followed topics');
});

test('chat attachment responses render previewable media inline and keep downloads for files', () => {
  const captures = [];
  const res = {
    headers: {},
    set(headers) { Object.assign(this.headers, headers); },
    send(data) { captures.push(data); },
    status(code) { this.statusCode = code; return this; },
    end() { captures.push('ended'); }
  };

  sendMessageAttachment(res, { attachment: { filename: 'photo.jpg', contentType: 'image/jpeg', size: 3, data: Buffer.from('abc') } });
  assert.match(res.headers['Content-Disposition'], /^inline;/);
  assert.deepEqual(captures[0], Buffer.from('abc'));

  const binary = new (require('mongoose').mongo.BSON.Binary)(Buffer.from('image-bytes'));
  const binaryImageResponse = {
    headers: {},
    set(headers) { Object.assign(this.headers, headers); },
    send(data) { this.data = data; },
    status(code) { this.statusCode = code; return this; },
    end() { this.ended = true; }
  };
  sendMessageAttachment(binaryImageResponse, { attachment: { filename: 'photo.jpg', contentType: 'image/jpeg', data: binary } });
  assert.equal(binaryImageResponse.data.toString(), 'image-bytes');
  assert.equal(binaryImageResponse.headers['Content-Length'], '11');

  const pdfResponse = { headers: {}, set(headers) { Object.assign(this.headers, headers); }, send(data) { captures.push(data); }, status(code) { this.statusCode = code; return this; }, end() { captures.push('ended'); } };
  sendMessageAttachment(pdfResponse, { attachment: { filename: 'note.pdf', contentType: 'application/pdf', size: 123, data: Buffer.from('abc') } });
  assert.match(pdfResponse.headers['Content-Disposition'], /^attachment;/);

  const videoResponse = { headers: {}, set(headers, value) { if (typeof headers === 'string') this.headers[headers] = value; else Object.assign(this.headers, headers); }, send(data) { this.data = data; }, status(code) { this.statusCode = code; return this; }, end() { this.ended = true; } };
  sendMessageAttachment(videoResponse, { attachment: { filename: 'clip.mp4', contentType: 'video/mp4', size: 6, data: Buffer.from('abcdef') } }, { headers: { range: 'bytes=1-3' } });
  assert.equal(videoResponse.statusCode, 206);
  assert.equal(videoResponse.headers['Accept-Ranges'], 'bytes');
  assert.equal(videoResponse.headers['Content-Range'], 'bytes 1-3/6');
  assert.equal(videoResponse.headers['Content-Length'], '3');
  assert.equal(videoResponse.data.toString(), 'bcd');
});


test('closed polls keep final results visible and disable voting', async () => {
  const html = await render('partials/poll.ejs', {
    post: {
      _id: 'poll-closed',
      poll: {
        question: 'Which option should win?',
        endsAt: new Date(Date.now() - 60 * 1000),
        options: [
          { label: 'First option', votes: ['u1', 'u2'] },
          { label: 'Second option', votes: ['u3'] }
        ]
      }
    }
  });
  assert.match(html, /class="post-poll[^\"]*is-closed/);
  assert.match(html, /Poll closed/);
  assert.match(html, /final results/);
  assert.match(html, /First option/);
  assert.match(html, /67%/);
  assert.match(html, /disabled/);
  assert.doesNotMatch(html, /tap a choice to see the results/);
  const guestHtml = await render('partials/poll.ejs', {
    currentUser: null,
    post: {
      _id: 'poll-closed-guest',
      poll: {
        question: 'Which option should win?',
        endsAt: new Date(Date.now() - 60 * 1000),
        options: [
          { label: 'First option', votes: ['u2', 'u3'] },
          { label: 'Second option', votes: ['u4'] }
        ]
      }
    }
  });
  assert.match(guestHtml, /67%/);
  const pollStyles = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
  assert.match(pollStyles, /\.post-poll\.is-closed \.poll-share \{ display: inline;/);
});

test('search results clamp long text and use responsive result classes', async () => {
  const html = await render('pages/search.ejs', {
    title: 'Search', pagePath: '/search', noIndex: true, query: 'react hooks',
    filters: { type: '', community: '', sort: 'newest', from: '', to: '', media: '', unanswered: false },
    communityOptions: [], meilisearchEnabled: false, recentSearches: [], trendingHashtags: [],
    popularSearches: [], users: [{ _id: 'u2', name: 'Asha', bio: 'a'.repeat(180), profilePicture: '/uploads/asha.png' }],
    communities: [{ _id: 'c1', slug: 'hooks', name: 'Hooks', avatarImage: '/uploads/hooks.png', membersCount: 3, description: 'b'.repeat(280) }],
    posts: [post(91, { body: 'c'.repeat(300) })]
  });
  assert.match(html, /class="explore-page search-page"/);
  assert.match(html, /class="search-filter-toggles">[\s\S]*name="media"[\s\S]*name="unanswered"/);
  assert.match(html, /class="avatar small has-image"><span class="avatar-initial"[^>]*>A<\/span><img class="avatar-image" src="\/uploads\/asha\.png"/);
  assert.match(html, /class="person-bio search-result-description" data-bio-limit/);
  assert.match(html, /class="search-result-description">3 members ·/);
  assert.match(html, /class="community-glyph search-community-glyph">[\s\S]*class="search-community-avatar" src="\/uploads\/hooks\.png" alt="" aria-hidden="true"/);
  assert.match(html, /class="post-card search-result-post"/);
  assert.match(html, /class="post-body search-result-description"/);
  assert.doesNotMatch(html, /max-width:1080px|line-clamp:3;max-height:5em/);
});

test('hashtag searches render an actionable topic result, including when there are no posts', async () => {
  const data = {
    title: 'Search', pagePath: '/search', noIndex: true, query: '#design', hashtag: 'design',
    filters: { type: '', community: '', sort: 'newest', from: '', to: '', media: '', unanswered: false },
    communityOptions: [], meilisearchEnabled: false, recentSearches: [], trendingHashtags: [],
    popularSearches: [], users: [], communities: [], posts: []
  };
  const unfollowed = await render('pages/search.ejs', { ...data, followedTopics: [] });
  assert.match(unfollowed, /class="search-section search-topic-result"[\s\S]*#design[\s\S]*action="\/topics\/design\/follow"/);
  assert.match(unfollowed, /aria-pressed="false" aria-label="Follow topic #design">Follow topic/);
  const followed = await render('pages/search.ejs', { ...data, followedTopics: ['design'] });
  assert.match(followed, /aria-pressed="true" aria-label="Unfollow topic #design">Following/);
});

test('community invite and sharing UI are rendered for private community owners', async () => {
  const html = await render('pages/community-owner.ejs', {
    title: 'Community controls', pagePath: '/communities/c1/manage', noIndex: true,
    community: { _id: 'c1', slug: 'sketch-club', name: 'Sketch Club', description: 'Draw together', owner: 'u1', membersCount: 1, members: [], moderators: [], joinRequests: [], pinnedPosts: [], hashtags: [], bannedWords: [], isPrivate: true },
    inviteUrl: 'https://x/communities/invite/secret',
    members: [], posts: [], pendingPosts: [], requests: [], moderators: [], quests: [], isOwner: true
  });
  assert.match(html, /Private community invite/);
  assert.match(html, /Anyone signed in to Crowdwide who opens this invite can join immediately/);
  assert.match(html, /data-share-invite/);
  assert.match(html, /Share on X/);
  assert.match(html, /communities\/c1\/invite\/revoke/);
  assert.match(html, /Private communities cannot be promoted/);
});

test('public community owner can purchase a Waves promotion and see its status', async () => {
  const offer = { wavesCost: 50, durationHours: 48 };
  const common = {
    title: 'Community controls', pagePath: '/communities/c1/manage', noIndex: true,
    communityPromotionOffer: offer,
    community: {
      _id: 'c1', slug: 'sketch-club', name: 'Sketch Club', description: 'Draw together',
      owner: 'u1', membersCount: 8, members: [], moderators: [], joinRequests: [],
      pinnedPosts: [], hashtags: [], bannedWords: [], isPrivate: false
    },
    inviteUrl: '', members: [], posts: [], pendingPosts: [], requests: [],
    moderators: [], quests: [], isOwner: true
  };
  const ready = await render('pages/community-owner.ejs', common);
  assert.match(ready, /Place your public community/);
  assert.match(ready, /50 Waves/);
  assert.match(ready, /action="\/communities\/c1\/promote"/);
  assert.match(ready, /name="_csrf" value="tok"/);

  const active = await render('pages/community-owner.ejs', {
    ...common,
    community: {
      ...common.community,
      promotionStatus: 'active',
      promotionWavesCost: 50,
      promotionUntil: new Date(Date.now() + 60 * 60 * 1000)
    }
  });
  assert.match(active, /Promoted · paid with 50 Waves/);
  assert.match(active, /eligible for labeled promoted placements/);
  assert.doesNotMatch(active, /Promote with Waves/);

});

test('community invite landing renders a join confirmation page', async () => {
  const html = await render('pages/community-invite.ejs', {
    title: 'Join Sketch Club', pagePath: '/communities/invite/token', noIndex: true,
    community: { name: 'Sketch Club', description: 'Draw together' },
    inviteJoinUrl: '/communities/invite/token/join'
  });
  assert.match(html, /Join community/);
  assert.match(html, /name="_csrf" value="tok"/);
  assert.match(html, /\/communities\/invite\/token\/join/);
});

test('private community request page shows a request action or its pending state', async () => {
  const community = { _id: 'c1', name: 'Secret Club', description: 'A private place' };
  const requestPage = await render('pages/community-request.ejs', {
    title: 'Request to join Secret Club', pagePath: '/communities/secret-club', noIndex: true,
    community, requested: false
  });
  assert.match(requestPage, /Request to join Secret Club/);
  assert.match(requestPage, /action="\/communities\/c1\/join"/);
  const pendingPage = await render('pages/community-request.ejs', {
    title: 'Request to join Secret Club', pagePath: '/communities/secret-club', noIndex: true,
    community, requested: true
  });
  assert.match(pendingPage, /Your request is pending moderator approval/);
  assert.match(pendingPage, /action="\/communities\/c1\/join-request\/cancel"/);
  assert.match(pendingPage, /community-request-status/);
  assert.doesNotMatch(pendingPage, /action="\/communities\/c1\/join"/);
});

test('chat-message renders text, GIF, shared post, unavailable post and system rows', async () => {
  const msg = (extra) => render('partials/chat-message.ejs', { group: true, viewerId: 'u1', reportBaseUrl: '/groups/g1', message: { _id: 'm1', sender: { _id: 'u2', name: 'Asha' }, createdAt: new Date(), body: '', ...extra } });
  const dmMsg = (extra) => render('partials/chat-message.ejs', { group: false, viewerId: 'u1', reportBaseUrl: '/messages/u2', message: { _id: 'm2', sender: { _id: 'u2', name: 'Asha' }, createdAt: new Date(), body: '', ...extra } });
  const text = await msg({ body: '<b>hi</b>' });
  assert.match(text, /class="chat-msg"/);
  assert.match(text, /&lt;b&gt;hi&lt;\/b&gt;/, 'message text must be escaped');
  assert.match(text, /chat-sender/);
  assert.match(text, /aria-label="Report message"/);
  assert.match(text, /class="report-reason-field"/);
  assert.match(text, /Harassment or bullying/);
  const multiline = await msg({ body: 'Hi,\nhow are you?\nwassup' });
  assert.match(multiline, /Hi,\nhow are you\?\nwassup/);
  const own = await msg({ sender: { _id: 'u1', name: 'Me' }, body: 'yo' });
  assert.match(own, /chat-msg is-own/);
  assert.match(own, /data-reply-message/);
  assert.match(own, /data-chat-select-message/);
  assert.doesNotMatch(own, /chat-sender/);
  assert.doesNotMatch(own, /aria-label="Report message"/);
  const reply = await msg({ body: 'Agreed', replyTo: { _id: 'parent-id', body: 'Original note', sender: { name: 'Asha' } } });
  assert.match(reply, /data-reply-jump="parent-id"/);
  assert.match(reply, /Original note/);
  const gif = await msg({ gif: { url: 'https://media.giphy.com/x.gif', width: 200, height: 100 } });
  assert.match(gif, /class="chat-gif"/);
  assert.match(gif, /data-media-viewer data-media-src="https:\/\/media\.giphy\.com\/x\.gif"/);
  assert.match(gif, /is-media/);
  const imageAttachment = await msg({ attachment: { filename: 'photo.jpg', contentType: 'image/jpeg', size: 2048 } });
  assert.match(imageAttachment, /chat-attachment-media/);
  assert.match(imageAttachment, /<img class="chat-attachment-media" src="\/groups\/g1\/messages\/m1\/attachment" data-media-viewer data-media-src="\/groups\/g1\/messages\/m1\/attachment"/);
  assert.match(imageAttachment, /src="\/groups\/g1\/messages\/m1\/attachment"/);
  assert.doesNotMatch(imageAttachment, /chat-attachment-media-link|download><img class="chat-attachment-media"/);
  assert.match(imageAttachment, /chat-bubble is-media/);
  const dmImageAttachment = await dmMsg({ attachment: { filename: 'photo.jpg', contentType: 'image/jpeg', size: 2048 } });
  assert.match(dmImageAttachment, /data-media-viewer data-media-src="\/messages\/u2\/m2\/attachment"/);
  const videoAttachment = await msg({ attachment: { filename: 'clip.mp4', contentType: 'video/mp4', size: 4096 } });
  assert.match(videoAttachment, /chat-attachment-media/);
  assert.match(videoAttachment, /<video class="chat-attachment-media"/);
  assert.match(videoAttachment, /data-media-viewer-trigger aria-label="View video larger"/);
  assert.match(videoAttachment, /class="chat-attachment-media-wrap media-viewer-trigger-wrap"/);
  assert.match(videoAttachment, /src="\/groups\/g1\/messages\/m1\/attachment"/);
  const dmVideoAttachment = await dmMsg({ attachment: { filename: 'clip.mp4', contentType: 'video/mp4', size: 4096 } });
  assert.match(dmVideoAttachment, /data-media-viewer-trigger aria-label="View video larger"/);
  assert.match(dmVideoAttachment, /src="\/messages\/u2\/m2\/attachment"/);
  const shared = await msg({ postPreview: { id: 'p1', label: 'Article', author: 'Ravi', excerpt: 'Short text', image: '/media/photo.jpg' } });
  assert.match(shared, /<a class="chat-post" href="\/posts\/p1">[\s\S]*<img src="\/media\/photo.jpg" data-media-viewer data-media-src="\/media\/photo.jpg"[\s\S]*<\/a>/);
  const sharedVideo = await msg({ postPreview: { id: 'p2', label: 'Post', author: 'Ravi', excerpt: 'Video', image: null, video: { url: '/media/clip', poster: '/media/poster' } } });
  assert.match(sharedVideo, /<video class="chat-post-video" controls preload="metadata" playsinline data-media-src="\/media\/clip" src="\/media\/clip" poster="\/media\/poster"><\/video>/);
  assert.match(sharedVideo, /data-media-viewer-trigger aria-label="View shared video larger"/);
  const hidden = await msg({ postPreview: { unavailable: true } });
  assert.match(hidden, /isn't available/);
  const system = await msg({ kind: 'system', body: 'added Priya.' });
  assert.match(system, /chat-system/);
});

test('direct message and group pages render a chat panel with no full-page form reload markup', async () => {
  const shared = { messagesHtml: '<div class="chat-msg" data-id="1" data-time="2026-01-01T00:00:00.000Z"></div>', lastId: '1', hasMore: true, pagePath: '/x', noIndex: true };
  const dm = await render('pages/message-thread.ejs', { ...shared, title: 'DM', person: { _id: 'u2', name: 'Asha' } });
  assert.match(dm, /data-chat data-kind="dm"/);
  assert.match(dm, /data-chat-form/);
  assert.match(dm, /data-gif-trigger/);
  assert.match(dm, /data-chat-more/);
  assert.match(dm, /data-message-search-form/);
  assert.match(dm, /data-chat-search-toggle/);
  assert.match(dm, /data-chat-search-close/);
  assert.match(dm, /enctype="multipart\/form-data"/);
  assert.match(dm, /name="attachment"/);
  assert.match(dm, /aria-live="polite"/);
  const group = await render('pages/group-thread.ejs', { ...shared, title: 'G', group: { _id: 'g1', name: 'Crew', avatar: '', members: [{ _id: 'u1', name: 'Me' }, { _id: 'u2', name: 'Asha' }] } });
  assert.match(group, /data-kind="group"/);
  assert.match(group, /\/groups\/g1\/info/);
  assert.match(group, /data-message-search-form/);
  assert.match(group, /data-chat-search-toggle/);
  const noGifs = await render('pages/message-thread.ejs', { ...shared, title: 'DM', person: { _id: 'u2', name: 'Asha' }, gifsEnabled: false });
  assert.doesNotMatch(noGifs, /data-gif-trigger/, 'no GIF button when GIPHY_API_KEY is not set');
});

test('post cards render co-author credit when a post is collaborative', async () => {
  const html = await render('partials/post-card.ejs', {
    post: { ...post(1), author: { _id: 'u1', name: 'Me' }, coAuthors: [{ _id: 'u2', name: 'Priya' }, { _id: 'u3', name: 'Aadi' }], community: null, questTitle: 'Weekly sketch sprint', body: 'Collab post', likes: [], commentsCount: 0, sharesCount: 0, viewsCount: 0 },
    csrfToken: 'tok',
    currentUser: { id: 'u1', name: 'Me' }
  });
  assert.match(html, /with Priya/);
  assert.match(html, /Aadi/);
  assert.match(html, /Quest post/);
  assert.match(html, /Weekly sketch sprint/);
});

test('only article cards show a compact reading-time label before the preview', async () => {
  const article = await render('partials/post-card.ejs', { post: { ...post(1), type: 'article', body: 'A short article preview.' } });
  const regularPost = await render('partials/post-card.ejs', { post: post(2) });
  assert.match(article, /class="post-copy post-copy-article">[\s\S]*class="post-reading-time".*1 min read[\s\S]*class="post-body"/);
  assert.doesNotMatch(regularPost, /post-reading-time/);
});

test('admin feed previews show behavior matches without exposing interactive post actions', async () => {
  const html = await render('pages/admin-user-preview.ejs', {
    title: 'User feed preview', pagePath: '/admin/users/u2/preview', noIndex: true,
    user: { _id: 'u2', name: 'Asha', email: 'asha@example.test' },
    view: 'for-you', page: 1, feed: { note: 'Ranked for you.', hasMore: false },
    posts: [{
      ...post(2), author: { _id: 'author-2', name: 'Ravi' }, body: 'A post about music',
      hashtags: ['music'], likes: [], commentsCount: 0, sharesCount: 0, viewsCount: 0,
      behaviorMatchPercent: 75, feedProfileMatchPercent: 100
    }],
    interestTopics: [{
      tag: 'music', score: 100,
      evidence: { likes: 2, reactions: 1, comments: 0, saves: 1, opens: 3 }
    }],
    behaviorActivity: { opens: 3, likes: 2, reactions: 1, comments: 0, saves: 1 },
    viewOptions: [['for-you', 'For you']]
  });
  assert.match(html, /Observed preferences/);
  assert.match(html, /2 liked · 1 reacted to/);
  assert.match(html, /Observed match: 75% · Feed-profile match: 100%/);
  assert.doesNotMatch(html, /action="\/posts\/p2\/like"|data-share-open|action="\/posts\/p2\/poll\/vote"/);
  assert.doesNotMatch(html, /Join Crowdwide to like, comment, and share/);
});

test('post page: flat actions, send-to-chat share, comment box, no Quote', async () => {
  const html = await render('pages/post-detail.ejs', {
    title: 'p', pagePath: '/posts/p1', comments: [{}], canPinComments: true, showPostAd: true,
    post: { ...post(1), author: { ...post(1).author, _id: 'u1' }, body: 'Hi,\nhow are you?\nwassup', liked: true, bookmarked: false, poll: null, quotedPost: null, replyTo: null, questTitle: 'Weekly sketch sprint' },
    relatedPosts: [{ ...post(2), feedSource: 'Related to this read' }],
    commentTree: [{ _id: 'c1', author: { _id: 'a2', name: 'B' }, body: 'hi', gif: { url: 'https://media.giphy.com/c.gif' }, createdAt: new Date(), likes: [], children: [] }]
  });

  assert.match(html, /data-share-open/);
  assert.doesNotMatch(html, /\/share"/, 'the old count-on-click share form is gone');
  assert.doesNotMatch(html, /\/quote/);
  assert.match(html, /Reply with a post/);
  assert.match(html, /action="\/posts\/p1\/discussion\/follow"[\s\S]*Follow discussion/);
  assert.match(html, /action="\/posts\/p1\/discussion\/mute"[\s\S]*Mute discussion/);
  assert.match(html, /action="\/posts\/p1\/discussion\/hide"[\s\S]*Hide post/);
  assert.doesNotMatch(html, /class="topic-follow-form"/);
  const activityStart = html.indexOf('<div class="post-view-actions"');
  const activityEnd = html.indexOf('</div>', activityStart);
  assert.doesNotMatch(html.slice(activityStart, activityEnd), /Follow discussion|Mute discussion|Hide post/);
  assert.match(html, /id="comment-body"/);
  assert.match(html, /class="comment-gif"/);
  assert.match(html, /<p>Hi,<br>how are you\?<br>wassup<\/p>/);
  assert.match(html, /post-view-actions/);
  assert.match(html, /class="post-ama-controls"[\s\S]*?class="post-ama-toggle"[\s\S]*?Start AMA/);
  assert.doesNotMatch(html.slice(activityStart, activityEnd), /data-ama-toggle/, 'the AMA control should not crowd the five post actions');
  assert.match(html, /data-share-count-for="p1"/);
  assert.match(html, /Quest post · Weekly sketch sprint/);
  assert.match(html, /Related posts and articles[\s\S]*id="post-p2" data-post-url="\/posts\/p2"/);
  assert.match(html, /action="\/comments\/c1\/report"/);
  assert.match(html, /class="comment-pin-form" data-async-interaction method="post" action="\/comments\/c1\/pin"/);
  assert.match(html, /Choose a reason/);
  assert.equal((html.match(/ta-ad-container/g) || []).length, 1);
  assert.ok(html.indexOf('</article>') < html.indexOf('ta-ad-container'));
  assert.ok(html.indexOf('ta-ad-container') < html.indexOf('id="replies"'));
});

test('Chats page combines direct contacts and groups and removes Public posts from dashboard navigation', async () => {
  const html = await render('pages/messages.ejs', {
    title: 'Chats', pagePath: '/messages', noIndex: true, requestCount: 2, tab: 'all', partners: [],
    chatThreads: [
      { kind: 'direct', title: 'Asha', person: { _id: 'u2', name: 'Asha', profilePicture: '' }, preview: 'Hello', unread: 1, lastActivity: new Date(), href: '/messages/u2' },
      { kind: 'group', title: 'Study group', group: { _id: 'g1', name: 'Study group', avatar: '', members: [] }, preview: '3 members', unread: 0, lastActivity: new Date(), href: '/groups/g1' }
    ]
  });
  assert.match(html, /data-chat-kind="direct"/);
  assert.match(html, /data-chat-kind="group"/);
  assert.match(html, /data-chat-filter="all"/);
  assert.match(html, /data-chat-filter="direct"/);
  assert.match(html, /data-chat-filter="groups"/);
  const sideNav = html.match(/<nav class="side-links"[\s\S]*?<\/nav>/)?.[0] || '';
  assert.match(sideNav, /href="\/messages"[^>]*>.*Chats/);
  assert.doesNotMatch(sideNav, /href="\/posts"|Public posts/);
});

test('comment secondary actions use a more menu and host answers require a live AMA', async () => {
  const comment = {
    _id: 'c1', author: { _id: 'u2', name: 'Asha' }, body: 'Could you share more?',
    answeredByHost: false, createdAt: new Date(), likes: [], children: []
  };
  const renderPost = (enabled) => render('pages/post-detail.ejs', {
    title: 'Post', pagePath: '/posts/p1', comments: [comment],
    post: { ...post(1), author: { _id: 'u1', name: 'Puneet K' }, ama: { enabled }, liked: false, bookmarked: false, poll: null, quotedPost: null, replyTo: null },
    commentTree: [comment]
  });
  const inactive = await renderPost(false);
  const active = await renderPost(true);
  const menuStart = inactive.indexOf('class="comment-more-menu"');
  const menuEnd = inactive.indexOf('</details>', menuStart);

  assert.ok(inactive.indexOf('class="thread-reply"') < menuStart, 'Reply remains among the primary comment actions');
  assert.ok(inactive.indexOf('class="action-translate"') > menuStart && inactive.indexOf('class="action-translate"') < menuEnd);
  assert.match(inactive, /data-ama-answer-form hidden/);
  assert.match(active, /data-ama-answer-form\s*>/);
  assert.match(inactive, /aria-label="More comment options"/);
  assert.match(inactive, /class="action-quote-comment"[^>]*><svg class="icon icon-quote"/);
  assert.match(inactive, /class="action-author-heart[^"]*"[^>]*><svg class="icon icon-heart"/);
});

test('third-party comment ads appear after each thirty-comment threshold', async () => {
  const commentTree = Array.from({ length: 61 }, (_, index) => ({
    _id: `c${index + 1}`,
    author: { _id: `a${index + 1}`, name: `Member ${index + 1}` },
    body: `Comment ${index + 1}`,
    createdAt: new Date(),
    likes: [],
    reactions: [],
    children: []
  }));
  const html = await render('pages/post-detail.ejs', {
    title: 'p', pagePath: '/posts/p1', showThirdPartyAds: true,
    post: { ...post(1), liked: false, bookmarked: false, poll: null, quotedPost: null, replyTo: null },
    comments: commentTree,
    commentTree
  });

  assert.equal((html.match(/ta-ad-container/g) || []).length, 2);
  assert.ok(html.indexOf('data-comment-id="c30"') < html.indexOf('ta-ad-container'));
  assert.ok(html.indexOf('ta-ad-container') < html.indexOf('data-comment-id="c31"'));
  assert.ok(html.lastIndexOf('data-comment-id="c60"') < html.lastIndexOf('ta-ad-container'));
  assert.ok(html.lastIndexOf('ta-ad-container') < html.indexOf('data-comment-id="c61"'));

  const belowThreshold = await render('pages/post-detail.ejs', {
    title: 'p', pagePath: '/posts/p1', showThirdPartyAds: true,
    post: { ...post(1), liked: false, bookmarked: false, poll: null, quotedPost: null, replyTo: null },
    comments: commentTree.slice(0, 29),
    commentTree: commentTree.slice(0, 29)
  });
  assert.doesNotMatch(belowThreshold, /ta-ad-container/);

  const adFree = await render('pages/post-detail.ejs', {
    title: 'p', pagePath: '/posts/p1', showThirdPartyAds: false,
    post: { ...post(1), liked: false, bookmarked: false, poll: null, quotedPost: null, replyTo: null },
    comments: commentTree,
    commentTree
  });
  assert.doesNotMatch(adFree, /ta-ad-container/);
});

test('post detail links directly to the replies-with-a-post list and shows its count', async () => {
  const html = await render('pages/post-detail.ejs', {
    title: 'p', pagePath: '/posts/p1', comments: [],
    post: { ...post(1), replyPostsCount: 3, liked: false, bookmarked: false, poll: null, quotedPost: null, replyTo: null },
    commentTree: []
  });
  assert.match(html, /class="post-reposts-action" href="\/posts\/p1\/replies-with-posts">[\s\S]*See replies with a post[\s\S]*<strong>3<\/strong>/);
  assert.match(html, /See replies with a post/);
  assert.match(html, />3<\/strong> replies with a post/);
});

test('replies-with-a-post page has a clear source preview and reply action', async () => {
  const html = await render('pages/post-replies.ejs', {
    title: 'Replies with a post',
    pagePath: '/posts/p1/replies-with-posts',
    source: { _id: 'p1', body: 'The original post', author: { name: 'Author' } },
    posts: [],
    total: 0,
    page: 1,
    hasMore: false
  });
  assert.match(html, /post-replies-heading/);
  assert.match(html, /Original post/);
  assert.match(html, /href="\/posts\/p1\/reply"/);
  assert.match(html, /No replies with a post yet/);
});

test('post moderation controls render visibly for staff outside the collapsed more-options menu', async () => {
  const html = await render('pages/post-detail.ejs', {
    title: 'p', pagePath: '/posts/p1', comments: [],
    post: { ...post(1), liked: false, bookmarked: false, poll: null, quotedPost: null, replyTo: null },
    commentTree: [], postModerationRole: 'moderator',
    currentUser: { ...currentUser, role: 'moderator' }
  });
  const moderationAt = html.indexOf('class="post-moderation-tools"');
  const moreOptionsEnd = html.indexOf('</details>', html.indexOf('class="post-more"'));
  assert.ok(moderationAt > moreOptionsEnd, 'moderation controls must not be inside collapsed More options');
  assert.match(html, /Moderation options/);
  assert.match(html, /action="\/posts\/p1\/moderate"/);
  assert.match(html, />Submit</);
  const adminHtml = await render('pages/post-detail.ejs', {
    title: 'p', pagePath: '/posts/p1', comments: [],
    post: { ...post(1), liked: false, bookmarked: false, poll: null, quotedPost: null, replyTo: null },
    commentTree: [], postModerationRole: 'admin',
    currentUser: { ...currentUser, role: 'user' }
  });
  assert.match(adminHtml, /Apply action/, 'the fresh database role, not the session role, controls the action label');
});

test('group info: admins see management tools, plain members do not', async () => {
  const group = { _id: 'g1', name: 'Crew', description: '', avatar: '', creator: 'u1', members: [{ _id: 'u1', name: 'Me' }, { _id: 'u2', name: 'Asha' }] };
  const common = { title: 't', pagePath: '/x', noIndex: true, group, suggestions: [], maxMembers: 50, adminIds: new Set(['u1']), inviteUrl: 'https://x/groups/join/abc123abc123' };
  const admin = await render('pages/group-settings.ejs', { ...common, isAdmin: true, isOwner: true });
  for (const needle of ['/rename', '/avatar', '/members"', '/invite/revoke', '/members/u2/remove', '/members/u2/admin', '/leave', 'groups/join/abc123abc123']) assert.ok(admin.includes(needle), `admin view should include ${needle}`);
  const member = await render('pages/group-settings.ejs', { ...common, isAdmin: false, isOwner: false });
  for (const needle of ['/rename', '/avatar"', '/invite', '/remove']) assert.ok(!member.includes(needle), `member view should not include ${needle}`);
  assert.match(member, /\/leave/);
  assert.match(admin, /data-share-invite/);
  assert.match(admin, /Share on X/);
});

test('share sheet and group join pages render', async () => {
  assert.match(await render('partials/share-sheet.ejs'), /data-share-send/);
  const join = await render('pages/group-join.ejs', { title: 'Join', pagePath: '/x', noIndex: true, code: 'abc', full: false, group: { _id: 'g1', name: 'Crew', avatar: '', description: '', members: [{ name: 'A' }] } });
  assert.match(join, /action="\/groups\/join\/abc"/);
});

test('dashboard renders the organic feed and does not include Crowdwide ad placements', async () => {
  const data = {
    title: 't', pagePath: '/dashboard', noIndex: true,
    feed: { posts: [post(1), post(2)], visiblePosts: [post(1), post(2)], hasMore: true, activeTab: 'for-you', note: 'n' },
    communities: [{ _id: 'c1', name: 'Sketch Club', slug: 'sketch-club', avatarImage: '/uploads/sketch.png' }], communityCategories: COMMUNITY_CATEGORIES, composerCommunities: [{ _id: 'c1', name: 'Sketch Club' }],
    availableQuests: [{ _id: 'q1', title: 'Weekly sketch sprint', community: { _id: 'c1', name: 'Sketch Club' } }],
    selectedQuestId: 'q1', selectedCommunityId: 'c1',
    people: [], joinedCommunities: [], following: []
  };
  const html = await render('pages/dashboard.ejs', data);
  const securityPrompt = await render('pages/dashboard.ejs', {
    ...data,
    showDeviceSecurityPrompt: true,
    qotd: { text: 'What did you learn today?', tag: 'qotd' },
    qotdAnswers: 2
  });
  const adFreeHtml = await render('pages/dashboard.ejs', {
    ...data,
    currentUser: { ...currentUser, adFreeUntil: new Date(Date.now() + 60 * 60 * 1000) }
  });
  const expiredAdFreeHtml = await render('pages/dashboard.ejs', {
    ...data,
    currentUser: { ...currentUser, adFreeUntil: new Date(Date.now() - 60 * 60 * 1000) }
  });
  assert.match(adFreeHtml, /data-ad-free="true"/);
  assert.match(expiredAdFreeHtml, /data-ad-free="false"/);
  assert.match(html, /data-share-open/);
  assert.match(html, /data-share-sheet/);
  assert.match(securityPrompt, /more than two active device sessions/);
  assert.match(securityPrompt, /action="\/settings\/security\/2fa\/dismiss-device-prompt"/);
  assert.match(securityPrompt, /dashboard-security-prompt[\s\S]*class="qotd-card"/);
  assert.doesNotMatch(html, /<details class="app-nav-more/, 'the top bar no longer repeats the sidebar More menu');
  assert.doesNotMatch(html, /\/advertising|data-campaign-id|sitewide-feed-ads|Sponsored/);
  assert.match(html, /feed-sentinel/);
  assert.doesNotMatch(html, /Ranked for you:/);
  assert.match(html, /composer-options/);
  assert.match(html, /composer-prompt[\s\S]*?Share something/);
  assert.doesNotMatch(html, /Account settings →/);
  assert.match(html, /name="quest"/);
  assert.match(html, /data-post-id="p1"/);
  assert.match(html, /Weekly sketch sprint/);
  assert.doesNotMatch(html, /name="quest"[^>]*disabled/);
  assert.match(html, /value="c1" selected/);
  assert.match(html, /value="q1" data-community="c1" selected/);
  assert.match(html, /src="\/uploads\/sketch\.png" alt="" class="community-card-avatar-image"/);
});

test('docs page renders the API endpoints, and info pages cover help', async () => {
  const docs = await render('pages/docs.ejs', { title: 'Developer docs', pagePath: '/docs', description: 'API docs' });
  assert.match(docs, /\/api\/v1\/posts/);
  assert.match(docs, /rss\.xml/);
  assert.match(docs, /docs-table/);
  const help = await render('pages/info.ejs', {
    title: 'Help center', pagePath: '/help', description: 'Help center', heading: 'Answers, not tickets.',
    intro: 'Common questions.', sections: [['Why verify?', 'Because spam.']]
  });
  assert.match(help, /Answers, not tickets\./);
  assert.match(help, /Why verify\?/);
});

test('landing page applies the member theme and renders real profile avatars', async () => {
  const topWaveEarners = Array.from({ length: 6 }, (_, index) => ({
    _id: `wave-user-${index + 1}`,
    name: `Wave User ${index + 1}`,
    profilePicture: index === 0 ? '/media/wave-user.webp' : '',
    wavesBalance: 100 - index
  }));
  const html = await render('pages/home.ejs', {
    title: 'Home', pagePath: '/',
    currentUser: { ...currentUser, theme: 'pink' },
    stats: { members: 2, posts: 1, communities: 0, communitiesAreLive: true, topCommunities: [] },
    viralPosts: [],
    latestPosts: [{ _id: 'latest-1', author: { _id: 'u2', name: 'Nia', profilePicture: '/media/nia.webp' }, body: 'A new community update', type: 'post', createdAt: new Date('2026-12-27T10:00:00Z') }],
    trendingPosts: [{ _id: 'trending-1', author: { _id: 'u3', name: 'Ari', profilePicture: '' }, body: 'A lively discussion', recentCommentsCount: 8, community: { name: 'Builders' } }],
    popularPeople: [{ _id: 'u2', name: 'Nia', profilePicture: '/media/nia.webp', followers: 3 }],
    topWaveEarners,
    brandAmbassadors: [{ name: 'Asha Rao', role: 'Community builder', photoUrl: '/media/asha.webp', bio: '**Building** better communities.' }]
  });

  assert.match(html, /data-theme="pink"/);
  assert.match(html, /avatar-stack/);
  assert.match(html, /src="\/media\/nia\.webp"/);
  assert.match(html, /landing-ambassadors-title/);
  assert.match(html, /See what's happening\./);
  assert.match(html, /Latest posts/);
  assert.match(html, /A new community update/);
  assert.match(html, /Trending discussions/);
  assert.match(html, /A lively discussion/);
  assert.match(html, /8 recent replies/);
  assert.doesNotMatch(html, /Viral right now\.|What's resonating/);
  assert.match(html, /Portrait of Asha Rao/);
  assert.match(html, /landing-ambassadors-art/);
  assert.match(html, /landing-ambassador-card/);
  assert.match(html, /href="\/auth\/register">Join Crowdwide/);
  assert.match(html, /<strong>Building<\/strong> better communities/);
  assert.equal((html.match(/class="landing-waves-row"/g) || []).length, 5, 'the landing page only renders the top five');
  assert.match(html, /Wave User 1/);
  assert.match(html, /Snapshot at page load/);
  assert.doesNotMatch(html, /style="color:#f6f6fa;/);
});

test('comment threads have bounded scrolling and responsive nested layout rules', () => {
  const style = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
  const responsive = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'responsive-layout.css'), 'utf8');
  assert.match(style, /\.post-detail-thread[^}]*max-height:\s*min\(480px,\s*58dvh\)/);
  assert.match(style, /\.post-detail-thread[^}]*overflow-y:\s*auto/);
  assert.match(responsive, /@media\s*\(max-width:\s*600px\)/);
  assert.match(responsive, /\.post-detail-thread \.thread-comment-head\s*\{[^}]*flex-wrap:\s*wrap/);
});

test('landing page omits the brand ambassador section when there are no published profiles', async () => {
  const html = await render('pages/home.ejs', {
    title: 'Home', pagePath: '/',
    stats: { members: 0, posts: 0, communities: 0, communitiesAreLive: false, topCommunities: [] },
    viralPosts: [], popularPeople: [], brandAmbassadors: []
  });
  assert.doesNotMatch(html, /landing-ambassadors-title/);
});

test('notification settings render grouped, accessible preferences', async () => {
  const html = await render('pages/settings.ejs', {
    title: 'Settings', pagePath: '/settings/notifications', section: 'notifications', noIndex: true,
    user: { _id: 'u1', name: 'Puneet', email: 'p@x.com', notificationPreferences: {} },
    sessions: [], ownedCommunities: [], blockedUsers: [], appeals: [], accountEvents: [],
    sessionID: 'session', pushConfigured: false
  });
  assert.match(html, /In-app notifications/);
  assert.match(html, /Email updates/);
  assert.match(html, /name="notifySecurity"/);
  assert.match(html, /name="commentNotifications"/);
  assert.match(html, /<option value="mentions"[^>]*>Only @mentions/);
  assert.match(html, /notification-option/);
});

test('profile editor exposes the 40-word bio limit', async () => {
  const html = await render('pages/settings.ejs', {
    title: 'Settings', pagePath: '/settings/profile', section: 'profile', noIndex: true,
    user: { _id: 'u1', name: 'Puneet', email: 'p@x.com', bio: 'Curious about design.', hashtags: [], links: [] },
    sessions: [], ownedCommunities: [], blockedUsers: [], appeals: [], accountEvents: [],
    sessionID: 'session'
  });
  assert.match(html, /data-word-limit="40"/);
  assert.match(html, /Bio · up to 40 words/);
});

test('community detail renders a third-party ad slot unless community ads are disabled', async () => {
  const common = {
    title: 'Design Lab', pagePath: '/communities/design-lab', noIndex: true,
    community: { _id: 'c1', slug: 'design-lab', name: 'Design Lab', category: 'design', description: 'Share ideas', hashtags: [], membersCount: 12, isPrivate: false, owner: { _id: 'u1', name: 'Puneet' }, members: ['u1'], moderators: [], pinnedPosts: [] },
    posts: [], members: [], moderatorIds: [], joined: true, requested: false, isOwner: false, locked: false, quests: []
  };
  const withAd = await render('pages/community-detail.ejs', { ...common, showCommunityAd: true });
  const adFree = await render('pages/community-detail.ejs', { ...common, showCommunityAd: false });
  assert.equal((withAd.match(/ta-ad-container/g) || []).length, 1);
  assert.match(withAd, /class="community-detail-ad"/);
  assert.doesNotMatch(adFree, /ta-ad-container/);
});

test('community detail renders a quest board with member actions', async () => {
  const html = await render('pages/community-detail.ejs', {
    title: 'Design Lab', pagePath: '/communities/design-lab', noIndex: true,
    community: { _id: 'c1', slug: 'design-lab', name: 'Design Lab', category: 'design', description: 'Share ideas', hashtags: ['design'], membersCount: 12, isPrivate: false, owner: { _id: 'u1', name: 'Puneet' }, members: ['u1', 'u2'], moderators: [], pinnedPosts: [] },
    posts: [], members: [{ _id: 'u1', name: 'Puneet' }, { _id: 'u2', name: 'Asha' }],
    moderatorIds: ['u1'], joined: true, requested: false, isOwner: true, locked: false,
    quests: [
      { _id: 'q1', title: 'Ship a mockup', description: 'Post one visual concept this week.', reward: 'Community badge', participants: [{ _id: 'u2', name: 'Asha' }], completedBy: [], creator: { _id: 'u1', name: 'Puneet' } },
      { _id: 'q3', title: 'Share your process', participants: [{ _id: 'u1', name: 'Puneet' }], completedBy: [], creator: { _id: 'u1', name: 'Puneet' } }
    ]
  });
  assert.match(html, /Quest board/);
  assert.match(html, /Ship a mockup/);
  assert.match(html, /Join quest/);
  assert.match(html, /href="\/dashboard\?quest=q3"/);
  assert.doesNotMatch(html, /action="\/communities\/c1\/leave"/, 'the owner must retain community ownership');
});

test('joined community detail renders a leave action and focused community styling', async () => {
  const guidelines = 'Share your journey\nPost your progress';
  const html = await render('pages/community-detail.ejs', {
    title: 'Design Lab', pagePath: '/communities/design-lab', noIndex: true,
    community: { _id: 'c1', slug: 'design-lab', name: 'Design Lab', category: 'design', description: 'Share ideas', guidelines, hashtags: [], membersCount: 12, isPrivate: false, owner: { _id: 'owner', name: 'Owner' }, members: ['u1'], moderators: [], pinnedPosts: [] },
    posts: [], members: [], moderatorIds: [], joined: true, requested: false, isOwner: false, locked: false, quests: []
  });
  assert.match(html, /action="\/communities\/c1\/leave"/);
  assert.match(html, /class="community-glyph community-detail-avatar">D<\/span>/);
  assert.ok(html.includes(`<p class="community-guidelines-copy">${guidelines}</p>`));
  assert.match(html, /community-detail-layout/);
  assert.match(html, /href="\/css\/community-workspace\.css"/);
});

test('community detail provides navigation to older posts', async () => {
  const html = await render('pages/community-detail.ejs', {
    title: 'Design Lab', pagePath: '/communities/design-lab', noIndex: true,
    community: { _id: 'c1', slug: 'design-lab', name: 'Design Lab', category: 'design', description: 'Share ideas', hashtags: [], membersCount: 12, isPrivate: false, owner: { _id: 'u1', name: 'Puneet' }, members: ['u1'], moderators: [], pinnedPosts: [] },
    posts: [], members: [], moderatorIds: [], joined: true, requested: false, isOwner: false, locked: false, quests: [],
    totalPostCount: 65, postPage: 1, postTotalPages: 3
  });
  assert.match(html, /65 posts · Page 1 of 3/);
  assert.match(html, /href="\?page=2">Older posts →/);
});

test('community map gives users a usable fallback when map tile access is blocked', async () => {
  const html = await render('pages/community-map.ejs', {
    title: 'Community Galaxy', description: 'Map communities', pagePath: '/community-map', noIndex: true, includeLeaflet: true,
    mapApiKey: 'test-map-key',
    mapCommunities: [], mappedCommunities: [], unmappedCommunities: [], categories: []
  });
  assert.match(html, /data-community-discovery-map/);
  assert.match(html, /data-map-tile-error/);
  assert.match(html, /You can still search and open communities from the list/);
  assert.match(html, /OpenStreetMap contributors/);
  assert.match(html, /Report a map issue/);
  assert.match(html, /community-map\.js\?v=6/);
  assert.match(html, /CARTO/);
  assert.match(html, /data-map-api-key="test-map-key"/);
  assert.match(html, /MapTiler/);
});

test('community owner location picker offers current location with permission status', async () => {
  const html = await render('pages/community-owner.ejs', {
    title: 'Community controls', pagePath: '/communities/c1/manage', noIndex: true,
    community: { _id: 'c1', slug: 'sketch-club', name: 'Sketch Club', description: 'Draw together', owner: 'u1', membersCount: 1, members: [], moderators: [], joinRequests: [], pinnedPosts: [], hashtags: [], bannedWords: [] },
    members: [], posts: [], pendingPosts: [], requests: [], moderators: [], quests: [], isOwner: true
  });
  assert.match(html, /data-use-current-location/);
  assert.match(html, /Use current location/);
  assert.match(html, /data-location-status/);
});

test('ended quests show the winner and reward state', async () => {
  const html = await render('pages/community-detail.ejs', {
    title: 'Design Lab', pagePath: '/communities/design-lab', noIndex: true,
    community: { _id: 'c1', slug: 'design-lab', name: 'Design Lab', category: 'design', description: 'Share ideas', hashtags: ['design'], membersCount: 12, isPrivate: false, owner: { _id: 'u1', name: 'Puneet' }, members: ['u1', 'u2'], moderators: [], pinnedPosts: [] },
    posts: [], members: [{ _id: 'u1', name: 'Puneet' }, { _id: 'u2', name: 'Asha' }],
    moderatorIds: ['u1'], joined: true, requested: false, isOwner: true, locked: false,
    quests: [{ _id: 'q2', title: 'Final sprint', description: 'Complete the sprint.', reward: 'Featured post', status: 'ended', winner: { _id: 'u2', name: 'Asha' }, rewarded: true, participants: [{ _id: 'u2', name: 'Asha' }], completedBy: [{ _id: 'u2', name: 'Asha' }], creator: { _id: 'u1', name: 'Puneet' } }]
  });
  assert.match(html, /Winner: Asha/);
  assert.match(html, /Reward sent/);
});

test('profiles show community roles and quest-winner achievements', async () => {
  const joinedAt = new Date('2021-04-15T18:30:00.000Z');
  const html = await render('pages/profile.ejs', {
    title: 'Asha on Crowdwide', pagePath: '/u/u2', noIndex: false,
    profileUser: { _id: 'u2', id: 'u2', name: 'Asha', email: 'asha@example.test', isVerified: false, bio: 'A full profile biography with more than twelve words should remain visible in its entirety.', hashtags: [], links: [], profilePicture: '', bannerImage: '', profileViews: 0, wavesBalance: 123.5, createdAt: joinedAt },
    isSelf: true, profileTab: 'posts', posts: [], profileLikes: [], savedPosts: [],
    profileComments: [], activity: [], suggestions: [], followersCount: 0, followingCount: 0,
    postCount: 0, profileStats: { totalLikes: 0, totalComments: 0, totalViews: 0, totalShares: 0 },
    memberCommunities: [{ _id: 'c1', name: 'Sketch Club', slug: 'sketch-club', isOwner: false }],
    questAchievements: [{ _id: 'q1', title: 'Weekly sketch sprint', achievementTag: 'Community Artist', community: { name: 'Sketch Club', slug: 'sketch-club' } }]
  });
  assert.match(html, /Sketch Club/);
  assert.match(html, /Member/);
  assert.match(html, /Community Artist/);
  assert.match(html, /Quest winner/);
  assert.match(html, /Joined <time data-profile-joined-date datetime="2021-04-15T18:30:00\.000Z">[^<]+<\/time>/);
  assert.match(html, /123\.5<\/strong> Waves/);
  assert.match(html, /data-profile-anniversary data-joined-at="2021-04-15T18:30:00\.000Z"/);
  assert.match(html, /Happy Crowdwide anniversary!/);
  assert.match(html, /src="\/js\/profile-anniversary\.js"/);
  assert.match(html, /class="profile-bio person-bio">A full profile biography with more than twelve words should remain visible in its entirety\.<\/p>/);
  assert.doesNotMatch(html, /class="profile-bio person-bio" data-bio-limit/);
});

test('post edit and reply render as separate full-page composition flows', async () => {
  const sourcePost = post(1, { _id: 'p1', author: { _id: 'u2', name: 'Asha' }, body: 'Original post text', community: { _id: 'c1', name: 'Sketch Club', slug: 'sketch-club' } });
  const edit = await render('pages/post-compose.ejs', {
    title: 'Edit post', pagePath: '/posts/p1/edit', editorMode: 'edit', post: sourcePost, sourcePost, wordLimit: 60
  });
  assert.match(edit, /action="\/posts\/p1\/edit"/);
  assert.match(edit, /<form class="post-compose-form" method="post" data-edit-post data-post-url="\/posts\/p1" action="\/posts\/p1\/edit"/);
  // The revision the page was rendered from travels with the save, so a stale save can be refused.
  assert.match(edit, /<input type="hidden" name="revision" value="0">/);
  assert.match(edit, /<textarea[^>]*>Original post text<\/textarea>/);
  assert.match(edit, /data-word-limit="60"/);
  assert.match(edit, /data-word-count-remaining/);
  assert.match(edit, /3 words used · 57 left/);
  const reply = await render('pages/post-compose.ejs', {
    title: 'Reply with a post', pagePath: '/posts/p1/reply', editorMode: 'reply', post: null, sourcePost, wordLimit: 50
  });
  assert.match(reply, /action="\/posts\/p1\/reply"/);
  assert.match(reply, /<form class="post-compose-form" method="post" enctype="multipart\/form-data" action="\/posts\/p1\/reply"/);
  assert.match(reply, /Original post text/);
  assert.match(reply, /Reply with a post/);
  assert.match(reply, /name="media"/);
  assert.match(reply, /name="mediaAlt"/);
  assert.match(reply, /name="mediaCaption"/);
  assert.match(reply, /name="mediaTranscript"/);
  assert.match(reply, /name="contentWarning"/);
  assert.match(reply, /data-word-limit="50"/);
  assert.match(reply, /0 words used · 50 left/);
  assert.doesNotMatch(reply, /name="body"[^>]*maxlength="4000"/);
});

test('reply post schema uses a word limit instead of the generic character limit', () => {
  const longReply = new Post({ body: 'word '.repeat(1000), replyTo: '507f1f77bcf86cd799439011' });
  const regularPost = new Post({ body: 'x'.repeat(4001) });

  assert.equal(longReply.validateSync()?.errors?.body, undefined);
  assert.ok(regularPost.validateSync()?.errors?.body);
});

test('community workspace renders its create form and owned community controls', async () => {
  const html = await render('pages/my-communities.ejs', {
    title: 'Your communities', pagePath: '/communities/mine', noIndex: true,
    communityCategories: COMMUNITY_CATEGORIES,
    communities: [{ _id: 'c1', name: 'Sketch Club', slug: 'sketch-club', description: 'Draw together', category: 'art', membersCount: 12, isPrivate: false, avatarImage: '' }]
  });
  assert.match(html, /name="description"/);
  assert.match(html, /<select name="category"/);
  assert.match(html, /value="technology">Technology/);
  assert.match(html, /Sketch Club/);
  assert.match(html, /href="\/communities\/c1\/manage"/);
  assert.match(html, /12 members/);
});

test('Explore community cards render uploaded community logos', async () => {
  const html = await render('pages/explore.ejs', {
    title: 'Explore', pagePath: '/explore', noIndex: true,
    query: '', category: '', categories: [], isBrowsing: true,
    communities: [{
      _id: 'c1', slug: 'sketch-club', name: 'Sketch Club', description: 'Draw together',
      avatarImage: '/uploads/community.png', category: 'arts & crafts',
      hashtags: [], membersCount: 12, isPrivate: false
    }]
  });
  assert.match(html, /<img src="\/uploads\/community\.png" alt="" class="community-glyph"/);
  assert.match(html, /Sketch Club/);
});

test('Explore follow controls render submit buttons recognized by async interactions', async () => {
  const person = { _id: 'u2', name: 'Asha', profilePicture: '' };
  const html = await render('pages/explore.ejs', {
    title: 'Explore', pagePath: '/explore', noIndex: true,
    query: '', category: '', categories: [], isBrowsing: false,
    communities: [], promotedCommunities: [], newPeople: [person], popularPeople: [{ ...person, followers: 3 }],
    latestPosts: [], trendingPosts: [], risingCommunities: []
  });
  assert.equal((html.match(/<button class="round-action" type="submit"/g) || []).length, 2);
});

test('paid community promotions are separately and transparently labeled in discovery pages', async () => {
  const promoted = [{
    _id: 'c-paid', slug: 'makers', name: 'Makers', description: 'A public maker space',
    category: 'arts', membersCount: 8, isPrivate: false, isPromoted: true
  }];
  const explore = await render('pages/explore.ejs', {
    title: 'Explore', pagePath: '/explore', noIndex: true, query: '', category: '',
    isBrowsing: false, communities: [], promotedCommunities: promoted,
    categories: [], newPeople: [], popularPeople: [], viralPosts: [], risingCommunities: []
  });
  assert.match(explore, /Promoted communities/);
  assert.match(explore, /Promoted · paid with Waves/);
  assert.match(explore, /href="\/communities\/makers"/);

  const directory = await render('pages/communities.ejs', {
    title: 'Communities', pagePath: '/communities', noIndex: true,
    promotedCommunities: promoted, largerCommunities: [], newCommunities: [],
    growingCommunities: [], trendingCommunityPosts: [], latestCommunityPosts: [], newPosts: [], viralArticles: [],
    latestArticles: [], latestPosts: []
  });
  assert.match(directory, /Promoted communities/);
  assert.match(directory, /Promoted · paid with Waves/);
  assert.match(directory, /Latest posts by communities/);
  assert.match(directory, /Trending posts by communities/);
  assert.doesNotMatch(directory, /Viral posts/);
});

test('admin panel renders MongoDB storage, community categories, and data cleanup controls', async () => {
  const { formatStorage } = require('../src/services/mongoStorage');
  const html = await render('pages/admin.ejs', {
    title: 'Admin console', pagePath: '/admin', noIndex: true,
    users: [{
      _id: 'user-interest-1', name: 'Asha', email: 'asha@example.test', role: 'user',
      isVerified: true, createdAt: new Date('2026-04-20T14:00:00Z'), hashtags: ['music', 'travel']
    }], communities: [{
      _id: 'c1', name: 'Sketch Club', owner: null, membersCount: 12,
      isPrivate: false, requireApproval: false, category: 'technology',
      description: 'Draw together', guidelines: '', bannedWords: [],
    }], posts: [{
      _id: 'pinned-post-1', author: { _id: 'author-1', name: 'Asha' },
      body: 'Pinned announcement', type: 'post', status: 'published',
      moderationStatus: 'good', moderationScore: 0,
      community: { _id: 'c1', name: 'Sketch Club' }
    }], openReports: [{
      _id: 'report-post-1', targetType: 'post', target: 'post-1',
      reason: 'Spam', contextText: 'Reported post',
      reporter: { name: 'Asha' }, createdAt: new Date('2026-04-20T14:00:00Z')
    }], pendingActions: [],
    suspiciousRewardPairs: [{
      accountA: { id: 'user-a', name: 'Asha' }, accountB: { id: 'user-b', name: 'Ravi' },
      totalRewards: 10, rewardsFromA: 5, rewardsFromB: 5, uniqueTargets: 6, activeDays: 2, totalWaves: 16.25
    }],
    suspiciousWavesTransfers: [{
      _id: 'waves-signal-1', sender: { name: 'Asha', email: 'asha@example.test' },
      recipient: { name: 'Ravi', email: 'ravi@example.test' }, transferCount: 5,
      totalWaves: 35, lastSeenAt: new Date('2026-04-20T12:00:00Z'),
      reason: 'Repeated transfers to one account.'
    }],
    pendingAppeals: [], moderators: [], auditLogs: [{
      action: 'post-reviewed', actor: { name: 'Operator', role: 'admin' },
      targetType: 'post', target: 'post-1', details: { reason: 'Spam' },
      createdAt: new Date('2026-04-20T13:00:00Z')
    }],
    maintenanceRuns: [{
      task: 'chats', status: 'success', scheduled: false, triggeredBy: { name: 'Operator' },
      startedAt: new Date('2026-04-20T12:00:00Z'), results: { directMessages: 2 }
    }],
    maintenanceTaskLabels: TASK_LABELS, pinnedPostIds: new Set(['pinned-post-1']),
    siteSettings: {
      siteName: '', tagline: '', registrationOpen: true, postApprovalDefault: false,
      maintenanceMode: false, maintenanceMessage: '', announcement: '',
      brandAmbassadors: [{ _id: 'amb1', name: 'Asha Rao', role: 'Community builder', photoUrl: '/media/asha.webp', bio: 'A friendly voice.', isVisible: true, displayOrder: 1 }],
      postWordLimit: 500, articleWordLimit: 5000, suspensionDefaultDays: 365,
      postReviewThreshold: 2,
      communityPromotionEnabled: true, communityPromotionWavesCost: 65,
      communityPromotionDurationHours: 72
    },
    mongoStorage: { available: true, percentUsed: 72, percentRemaining: 28, barPercent: 72, usedBytes: 512 * 1024 ** 2, capacityBytes: 712 * 1024 ** 2, remainingBytes: 200 * 1024 ** 2, clusters: 2 },
    formatStorage,
    stats: { users: 0, communities: 0, posts: 0, reports: 0 }
  });
  assert.match(html, /id="admin-panel-maintenance"/);
  assert.match(html, /\/admin\/users\/user-interest-1\/preview/);
  assert.doesNotMatch(html, /#music, #travel/);
  assert.match(html, /data-tab="brand-ambassadors"/);
  assert.match(html, /action="\/admin\/brand-ambassadors\/amb1"/);
  assert.match(html, /Asha Rao/);
  assert.match(html, /data-format="bold"/);
  assert.match(html, /Suspicious Waves transfer activity/);
  assert.match(html, /Repeated transfers to one account/);
  assert.match(html, /Run all cleanup processes/);
  assert.match(html, /name="communityPromotionEnabled"/);
  assert.match(html, /name="communityPromotionWavesCost"[^>]+value="65"/);
  assert.match(html, /name="pinToCommunity">[\s\S]*<option value="on" selected>Pinned<\/option>/);
  assert.match(html, /name="communityPromotionDurationHours"[^>]+value="72"/);
  assert.match(html, /Recent cleanup runs/);
  assert.match(html, /Run by Operator/);
  assert.match(html, /directMessages&#34;:2/);
  assert.match(html, /value="technology"\s+selected>Technology/);
  assert.match(html, /72% used · 28% left/);
  assert.match(html, /512 MB \/ 712 MB/);
  assert.match(html, /200 MB remaining across 2 clusters/);
  assert.match(html, /Combined filesystem figures reported by the configured MongoDB URLs/);
  assert.match(html, /Possible coordinated Waves rewards/);
  assert.match(html, /Asha · Ravi/);
  assert.match(html, /not proof of linked accounts/);
  assert.match(html, /post · post-1/);
  assert.match(html, /Reported post/);
  assert.match(html, /data-filter-audit/);
  assert.doesNotMatch(html, /Advertiser|Campaigns|Advertising Terms|Campaign monetization|Enable ads after approval/);
});

test('personal recap renders activity totals and a monthly timeline', async () => {
  const html = await render('pages/activity-recap.ejs', {
    title: 'Your activity recap', pagePath: '/recap', noIndex: true,
    recap: {
      periodLabel: 'Oct 2025 – Sep 2026',
      totals: { posts: 8, comments: 12, shares: 3, communities: 2 },
      months: [
        { label: 'Sep', fullLabel: 'September 2026', posts: 2, comments: 1, shares: 0, topics: [{ tag: 'sketching', posts: 2 }] },
        { label: 'Oct', fullLabel: 'October 2026', posts: 1, comments: 3, shares: 1, topics: [] }
      ],
      topPost: { body: 'A favorite post', type: 'post', createdAt: new Date('2026-09-10T00:00:00Z'), engagement: 7 },
      topComment: { body: 'A thoughtful reply', createdAt: new Date('2026-09-11T00:00:00Z'), interactions: 5, post: { _id: 'p1', body: 'A conversation prompt' } },
      topTopics: [{ tag: 'sketching', posts: 2 }, { tag: 'design', posts: 1 }]
    }
  });
  assert.match(html, /Oct 2025 – Sep 2026/);
  assert.match(html, /8/);
  assert.match(html, /12/);
  assert.match(html, /A favorite post/);
  assert.match(html, /A thoughtful reply/);
  assert.match(html, /Topics you shared most/);
  assert.match(html, /#sketching/);
  assert.match(html, /View conversation/);
  assert.match(html, /September/);
  assert.match(html, /In-app shares/);
  assert.match(html, /<strong>3<\/strong>/);
  assert.match(html, /aria-label="Line chart of monthly totals for posts, comments, and in-app shares"/);
  assert.equal((html.match(/class="recap-chart-line recap-chart-line-/g) || []).length, 3);
  assert.match(html, /class="recap-chart-line recap-chart-line-posts"/);
  assert.match(html, /class="recap-chart-line recap-chart-line-comments"/);
  assert.match(html, /class="recap-chart-line recap-chart-line-shares"/);
  assert.doesNotMatch(html, /recap-bar/);
});

test('footers link to the new docs and help pages, and the GitHub link uses a real icon (not a stray glyph)', async () => {
  const footer = await render('partials/site-footer.ejs');
  assert.match(footer, /href="\/docs"/);
  assert.match(footer, /href="\/help"/);
  assert.doesNotMatch(footer, /aria-label="Crowdwide on GitHub">⌥/);
  assert.match(footer, /icon-github/);
});

test('public post listing renders guest-readable posts with account-gated interactions and SEO data', async () => {
  const html = await render('pages/public-posts.ejs', {
    currentUser: null,
    title: 'Polls on Crowdwide',
    description: 'Public polls',
    pagePath: '/posts?type=poll',
    canonicalUrl: 'https://crowdwide.example/posts?type=poll',
    ogType: 'website',
    structuredData: { '@context': 'https://schema.org', '@type': 'CollectionPage' },
    noIndex: false,
    type: 'poll',
    posts: [post(101, {
      type: 'poll',
      poll: { question: 'What should we build next?', options: [{ label: 'Better discovery', votes: ['u1'] }] }
    })],
    thirdPartyFeedAdAfter: 1,
    page: 1,
    hasMore: false,
    total: 1
  });

  assert.match(html, /Good conversations are public/);
  assert.match(html, /What should we build next/);
  assert.match(html, /Create an account to vote/);
  assert.match(html, /Join Crowdwide to like, comment, and share/);
  assert.match(html, /https:\/\/crowdwide\.example\/posts\?type=poll/);
  assert.match(html, /application\/ld\+json/);
  assert.doesNotMatch(html, /<form[^>]+action="\/posts\/p101\/(?:like|poll\/vote)"/);
  assert.equal((html.match(/ta-ad-container/g) || []).length, 1);
  assert.ok(html.indexOf('data-post-url="/posts/p101"') < html.indexOf('ta-ad-container'));
});

test('guests can read comment threads but only see account-gated comment actions', async () => {
  const html = await render('pages/post-detail.ejs', {
    currentUser: null,
    title: 'Poll by A',
    pagePath: '/posts/p102',
    description: 'A public poll',
    post: {
      ...post(102),
      type: 'poll',
      poll: { question: 'Which topic?', options: [{ label: 'Craft', votes: ['u1'] }] },
      liked: false,
      bookmarked: false,
      quotedPost: null,
      replyTo: null
    },
    comments: [{ _id: 'c1' }],
    commentTree: [{
      _id: 'c1', author: { _id: 'a2', name: 'B' }, body: 'A readable comment',
      createdAt: new Date(), likes: ['u1'], reactions: [], children: []
    }]
  });

  assert.match(html, /A readable comment/);
  assert.match(html, /Create an account to vote in this poll/);
  assert.match(html, /Create an account to like this comment/);
  assert.match(html, /Join the conversation/);
  assert.doesNotMatch(html, /<form[^>]+action="\/(?:posts\/p102\/(?:like|poll\/vote|comments)|comments\/c1\/like)"/);
});

test('dashboard keeps surveys one tap away (under More) without a panel of its own', async () => {
  const dashboardProfile = { ...currentUser, profilePicture: '/images/member.png' };
  const data = {
    title: 'Your Crowdwide', pagePath: '/dashboard', noIndex: true,
    feed: { posts: [], visiblePosts: [], hasMore: false, activeTab: 'for-you' },
    communities: [], composerCommunities: [], availableQuests: [], selectedQuestId: '', selectedCommunityId: '',
    people: [], coAuthorSuggestions: [], joinedCommunities: [], following: [], wordLimits: { post: 60, article: 300 },
    profileUser: dashboardProfile, showEarnTip: false
  };
  const withSurveys = await render('pages/dashboard.ejs', { ...data, openSurveys: [{ _id: 's1', title: 'Feed feedback', questionCount: 4 }] });
  assert.match(withSurveys, /href="\/surveys"/);
  assert.match(withSurveys, /side-badge/);
  assert.match(withSurveys, /href="\/u\/u1"[^>]*data-tip="Profile"[^>]*><span class="avatar small has-image"/);
  assert.match(withSurveys, /src="\/images\/member\.png"/);
  assert.doesNotMatch(withSurveys, /survey-help-panel/);
  const none = await render('pages/dashboard.ejs', { ...data, openSurveys: [] });
  assert.match(none, /href="\/surveys"/);
  assert.doesNotMatch(none, /side-badge/);
});

test('home and Explore share the same sidebar rail (one navigation, no second copy inside the page)', async () => {
  const feedPost = post(1);
  const home = await render('pages/dashboard.ejs', { title: 't', pagePath: '/dashboard', noIndex: true, feed: { posts: [feedPost], visiblePosts: [feedPost], hasMore: false, activeTab: 'for-you', note: 'n' }, communities: [], people: [], suggestions: [], quests: [], availableQuests: [] });
  assert.equal((home.match(/class="app-rail"/g) || []).length, 1);
  assert.match(home, /<a class="side-active" href="\/dashboard"/);
  assert.doesNotMatch(home, /class="app-sidebar"|data-sidebar-toggle/);
  const recap = await render('partials/app-nav.ejs', { active: 'home' });
  assert.match(recap, /class="app-rail"/);
});

test('sidebar profile shortcut always displays the signed-in viewer avatar, not the visited profile', async () => {
  const viewer = { ...currentUser, id: 'viewer', profilePicture: '/images/viewer-avatar.png' };
  const visited = { ...currentUser, id: 'visited', profilePicture: '/images/visited-avatar.png' };
  const html = await render('partials/side-links.ejs', { currentUser: viewer, profileUser: visited, active: 'profile' });
  assert.ok(html.includes('src="/images/viewer-avatar.png"'));
  assert.ok(!html.includes("visited-avatar"));
});

test('store collection and checkout expose visual previews and theme-token styling', () => {
  const store = fs.readFileSync(path.join(views, 'pages', 'store.ejs'), 'utf8');
  const profile = fs.readFileSync(path.join(views, 'pages', 'profile.ejs'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'store.css'), 'utf8');
  assert.ok(store.includes("data-store-payment-review"));
  assert.ok(store.includes("store-inventory-preview"));
  assert.ok(profile.includes("profile-cosmetic-grid"));
  assert.ok(profile.includes("profile-cosmetic-preview"));
  assert.ok(css.includes(".store-v2{color:var(--tx-hi)"));
  assert.ok(css.includes("@media(max-width:600px)"));
});

test('store page renders checkout review and a visual inventory card', async () => {
  const item = { id: 'sakura-halo', name: 'Sakura Halo', type: 'pfp', effect: 'sakura-halo', description: 'Pink sakura accents.', rarity: 'Epic' };
  const storeUser = { ...currentUser, _id: 'u1', profilePicture: '', bannerImage: '', wavesBalance: 120, ownedCosmetics: [], equippedAvatarCosmetic: '', equippedBannerCosmetic: '' };
  const html = await render('pages/store.ejs', {
    title: 'Crowdwide Store', pagePath: '/store', noIndex: true, storeUser,
    catalog: [item], pricing: { pfp: { m1: 25 } }, terms: [1],
    cart: [{ key: '0', item, months: 1, price: 25 }], cartTotal: 25,
    activeCosmetics: [{ cosmeticId: item.id, expiresAt: null, source: 'purchase' }],
    acquired: null, giftReceived: null
  });
  assert.match(html, /data-store-payment-review/);
  assert.match(html, /store-inventory-card/);
  assert.match(html, /Sakura Halo/);
  assert.match(html, /store-inventory-preview/);
});

test('profile lists show the true post total and a load-more control past the first page', async () => {
  const data = { title: 'Asha', pagePath: '/u/u1', noIndex: true, profileUser: { _id: 'u1', id: 'u1', name: 'Puneet K', email: 'p@x.com', isVerified: true, createdAt: new Date('2025-01-01'), bio: '', hashtags: [], links: [], profilePicture: '', bannerImage: '', profileViews: 0, wavesBalance: 0, equippedAvatarCosmetic: '', equippedBannerCosmetic: '' }, isSelf: true, activeCosmetics: [{ cosmeticId: 'sakura-halo', expiresAt: null }], cosmeticCatalog: [{ id: 'sakura-halo', name: 'Sakura Halo', type: 'pfp', effect: 'sakura-halo', description: 'Pink sakura accents.' }], profileTab: 'posts', posts: Array.from({ length: 20 }, (_, i) => post(i + 1)), profileLikes: [], savedPosts: [], profileComments: [], activity: [], suggestions: [], followersCount: 0, followingCount: 0, postCount: 45, listTotals: { posts: 45, likes: 0, pageSize: 20 }, profileStats: { totalLikes: 0, totalComments: 0, totalViews: 0, totalShares: 0 }, memberCommunities: [], questAchievements: [] };
  const html = await render('pages/profile.ejs', data);
  assert.match(html, /<h2>Your posts<\/h2><span>45<\/span>/);
  assert.match(html, /profile-cosmetic-card/);
  assert.match(html, /data-profile-more data-url="\/u\/u1\/posts\/more" data-tab="posts" data-page="1"/);
  const all = await render('pages/profile.ejs', { ...data, posts: Array.from({ length: 45 }, (_, i) => post(i + 1)) });
  assert.doesNotMatch(all, /data-profile-more /);
});

test('saved posts render as filterable folders and post saving offers collection choices', async () => {
  const savedPost = post(130, { author: { _id: 'u1', name: 'Puneet K' }, bookmarked: true, ama: { enabled: true }, collectionIds: ['col1'] });
  const detail = await render('pages/post-detail.ejs', {
    title: 'Post by Puneet K', pagePath: '/posts/p130', post: savedPost, comments: [], commentTree: [],
    postCollections: [{ _id: 'col1', name: 'Ideas', postIds: ['p130'] }]
  });
  assert.match(detail, /data-save-picker-open/);
  assert.match(detail, /data-save-collection="col1" data-confirmed="true" data-confirmed-count="1" checked/);
  assert.match(detail, /data-save-create/);
  assert.match(detail, /data-ama-toggle/);
  assert.match(detail, /Ask Me Anything/);

  const profile = await render('pages/profile.ejs', {
    title: 'Puneet K', pagePath: '/u/u1', noIndex: true,
    profileUser: { _id: 'u1', id: 'u1', name: 'Puneet K', email: 'p@x.com', isVerified: true, createdAt: new Date(), hashtags: [], links: [] },
    isSelf: true, profileTab: 'saved', posts: [], profileLikes: [], savedPosts: [savedPost], profileComments: [],
    postCollections: [{ _id: 'col1', name: 'Ideas', postIds: ['p130'] }], activity: [], suggestions: [],
    followersCount: 0, followingCount: 0, postCount: 1, listTotals: { posts: 1, likes: 0, pageSize: 20 },
    profileStats: { totalLikes: 0, totalComments: 0, totalViews: 0, totalShares: 0 }, memberCommunities: [],
    questAchievements: [], statsDetail: null
  });
  assert.match(profile, /data-collection-filter="col1"/);
  assert.match(profile, /data-saved-item data-collection-ids="\[&#34;col1&#34;\]"/);
  assert.match(profile, /data-folder-name="col1">Ideas/);
  assert.doesNotMatch(profile, /Add to collection:/);
});

test('comment threads render in root batches and replies stay collapsed until requested', async () => {
  const html = await render('pages/post-detail.ejs', {
    title: 'Threaded post', pagePath: '/posts/p1', post: post(1),
    comments: [{ _id: 'c1' }], totalComments: 43, hasMoreComments: true,
    commentPageSize: 15,
    commentTree: [{
      _id: 'c1', author: { _id: 'a2', name: 'Asha' }, body: 'A top-level comment',
      createdAt: new Date(), likes: [], reactions: [], children: [], childrenCount: 8
    }]
  });
  assert.match(html, /data-comments-list/);
  assert.match(html, /data-comment-total>43</);
  assert.match(html, /data-comments-load-more[^>]+data-cursor-date=/);
  assert.match(html, /Show 8 replies/);
  assert.match(html, /data-comment-replies hidden/);
  assert.match(html, /data-comment-replies-more[^>]+hidden/);
  const controller = fs.readFileSync(path.join(__dirname, '..', 'src', 'controllers', 'interactionController.js'), 'utf8');
  assert.match(controller, /const COMMENT_PAGE_SIZE = 15/);
  assert.match(controller, /const REPLY_PAGE_SIZE = 5/);
  assert.match(controller, /Comment\.find\(filter\)[\s\S]*?\.limit\(COMMENT_PAGE_SIZE \+ 1\)/);
  assert.match(controller, /\.limit\(REPLY_PAGE_SIZE \+ 1\)/);
  assert.doesNotMatch(controller, /\.skip\(skip\)/);
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'comment-pagination.js'), 'utf8');
  assert.match(script, /data-comment-replies-toggle/);
  assert.match(script, /data-comments-load-more/);
  assert.match(script, /credentials: 'same-origin'/);
  assert.match(script, /URLSearchParams/);
  const model = fs.readFileSync(path.join(__dirname, '..', 'src', 'models', 'Comment.js'), 'utf8');
  assert.match(model, /post: 1, parent: 1, createdAt: -1, _id: -1/);
});

test('related reading appears after the comments section and thread CSS stays bounded and shallow', async () => {
  const detail = await render('pages/post-detail.ejs', {
    title: 'Post by Author', pagePath: '/posts/p1', post: post(1),
    comments: [], commentTree: [], relatedPosts: [post(2)]
  });
  assert.ok(detail.indexOf('id="replies"') < detail.indexOf('class="related-reading"'));
  assert.ok(detail.indexOf('class="related-reading"') < detail.indexOf('</main>'));
  const reading = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'reading.css'), 'utf8');
  assert.match(reading, /max-height:\s*min\(520px,\s*62dvh\)/);
  assert.match(reading, /overflow-y:\s*auto/);
  assert.match(reading, /\.thread-comment\[data-depth="1"\]\s*\{\s*margin-left:\s*12px/);
  assert.match(reading, /\.thread-comment\[data-depth="3"\]\s*\{\s*margin-left:\s*36px/);
  assert.match(reading, /@media\s*\(max-width:\s*640px\)/);
});

test('homepage discovery and viral queries filter invalid or private content', () => {
  const home = fs.readFileSync(path.join(__dirname, '..', 'src', 'controllers', 'webController.js'), 'utf8');
  const trending = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'trending.js'), 'utf8');
  const viral = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'discovery.js'), 'utf8');
  assert.match(home, /moderationStatus:\s*\{\s*\$ne:\s*'reported'\s*\}/);
  assert.match(home, /post\.author\?\.isVerified/);
  assert.match(trending, /'authorDoc\.isVerified':\s*true/);
  assert.match(trending, /'communityDoc\.isPrivate':\s*false/);
  assert.match(viral, /moderationStatus:\s*\{\s*\$ne:\s*'reported'\s*\}/);
  assert.match(viral, /getHiddenAuthorIds\(null\)/);
  assert.match(viral, /getRestrictedCommunityIds\(null\)/);
  assert.match(viral, /'authorDoc\.isVerified':\s*true/);
});

test('trending discussions require a comment made in the recent window', () => {
  const controller = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'trending.js'), 'utf8');
  assert.match(controller, /Comment\.aggregate\(\[\s*\{\s*\$match:\s*\{\s*createdAt:\s*\{\s*\$gte:\s*new Date\(now - DAY_MS\)/);
  assert.match(controller, /\$group:\s*\{\s*_id:\s*'\$post',\s*recentCommentsCount:\s*\{\s*\$sum:\s*1\s*\}/);
  assert.match(controller, /'post\.commentsCount':\s*\{\s*\$gt:\s*0\s*\}/);
  assert.doesNotMatch(controller, /updatedAt:\s*\{\s*\$gte/);
});
