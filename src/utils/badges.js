// Badges members can earn. They are awarded automatically (services/streaks.js
// on every post/comment, services/badgeSweep.js for everything else) and each
// one is earned once.
//
// Every badge is plain data: a `metric` (a number we can measure about the
// member) and the `target` that earns it. That keeps the rules, the progress
// bars on /badges and the "what's next" hints all coming from one list.
const { iconInner } = require('./icons');

const TIERS = {
  bronze: { label: 'Bronze', pips: 1, colors: ['#ffe0a8', '#f07836', '#a83225'] },
  silver: { label: 'Silver', pips: 2, colors: ['#f4fbff', '#8bb8e8', '#5366a8'] },
  gold: { label: 'Gold', pips: 3, colors: ['#fff3a6', '#ffbd24', '#e46a13'] },
  platinum: { label: 'Platinum', pips: 4, colors: ['#c5fff4', '#27c9d2', '#3855c7'] },
  special: { label: 'Special', pips: 5, colors: ['#ffc0ed', '#c14dff', '#465bff'] }
};

const CATEGORIES = [
  { id: 'start', label: 'Getting started', blurb: 'Your first steps on Crowdwide.' },
  { id: 'posting', label: 'Posting', blurb: 'Share what you know and make.' },
  { id: 'conversation', label: 'Conversation', blurb: 'Join in and help discussions along.' },
  { id: 'streak', label: 'Streaks', blurb: 'Show up on consecutive days.' },
  { id: 'recognition', label: 'Recognition', blurb: 'Earned when other people respond to you.' },
  { id: 'community', label: 'Community', blurb: 'Connect with people and groups.' },
  { id: 'trust', label: 'Trust & milestones', blurb: 'Look after your account and stick around.' }
];

const b = (key, name, description, icon, tier, category, metric, target, shape = 'hex') => ({ key, name, description, icon, tier, category, metric, target, shape });

const BADGES = [
  // Getting started
  b('verified', 'Verified member', 'Confirmed your email address.', 'badge-check', 'bronze', 'start', 'verified', 1),
  b('onboarded', 'Welcome aboard', 'Finished the welcome tour.', 'rocket', 'bronze', 'start', 'onboarded', 1),
  b('profile-complete', 'Face of the crowd', 'Added a photo, a bio and at least 3 interests.', 'camera', 'bronze', 'start', 'profileComplete', 1),
  b('first-post', 'First post', 'Shared your first post.', 'edit', 'bronze', 'start', 'posts', 1),
  b('first-comment', 'First comment', 'Joined a conversation with your first comment.', 'message-square', 'bronze', 'start', 'comments', 1),
  b('first-reply', 'Conversation starter', 'Someone replied to your post for the first time.', 'message-circle', 'bronze', 'start', 'firstReply', 1),
  b('qotd', 'Question answerer', 'Answered the Question of the Day.', 'lightbulb', 'bronze', 'start', 'qotd', 1),

  // Posting
  b('posts-10', 'Regular', 'Published 10 posts.', 'file-text', 'silver', 'posting', 'posts', 10),
  b('posts-50', 'Storyteller', 'Published 50 posts.', 'award', 'gold', 'posting', 'posts', 50),
  b('posts-100', 'Prolific', 'Published 100 posts.', 'trophy', 'platinum', 'posting', 'posts', 100),
  b('article-1', 'Author', 'Published your first article.', 'file-text', 'bronze', 'posting', 'articles', 1),
  b('articles-5', 'Columnist', 'Published 5 articles.', 'layers', 'silver', 'posting', 'articles', 5),
  b('poll-1', 'Pollster', 'Asked the crowd with your first poll.', 'bar-chart', 'bronze', 'posting', 'polls', 1),

  // Conversation
  b('comments-25', 'Conversationalist', 'Left 25 comments.', 'users', 'silver', 'conversation', 'comments', 25),
  b('comments-100', 'Discussion regular', 'Left 100 comments.', 'message-square', 'gold', 'conversation', 'comments', 100),
  b('comments-500', 'Voice of the crowd', 'Left 500 comments.', 'megaphone', 'platinum', 'conversation', 'comments', 500),
  b('heart-1', 'Creator’s heart', 'An author gave one of your comments a heart.', 'heart', 'bronze', 'conversation', 'hearts', 1),
  b('hearts-10', 'Crowd favourite', 'Authors hearted 10 of your comments.', 'heart', 'silver', 'conversation', 'hearts', 10),

  // Streaks
  b('streak-3', '3-day streak', 'Posted or commented 3 days in a row.', 'flame', 'bronze', 'streak', 'streak', 3, 'circle'),
  b('streak-7', '7-day streak', 'Posted or commented 7 days in a row.', 'flame', 'silver', 'streak', 'streak', 7, 'circle'),
  b('streak-14', '14-day streak', 'Posted or commented 14 days in a row.', 'flame', 'silver', 'streak', 'streak', 14, 'circle'),
  b('streak-30', '30-day streak', 'Posted or commented 30 days in a row.', 'flame', 'gold', 'streak', 'streak', 30, 'circle'),
  b('streak-100', '100-day streak', 'Posted or commented 100 days in a row.', 'flame', 'platinum', 'streak', 'streak', 100, 'circle'),
  b('streak-365', 'Year-long streak', 'Posted or commented every day for a year.', 'crown', 'special', 'streak', 'streak', 365, 'circle'),

  // Recognition
  b('likes-10', 'Noticed', 'Your posts earned 10 likes.', 'thumbs-up', 'bronze', 'recognition', 'likes', 10),
  b('likes-100', 'Well liked', 'Your posts earned 100 likes.', 'thumbs-up', 'silver', 'recognition', 'likes', 100),
  b('likes-500', 'Crowd pleaser', 'Your posts earned 500 likes.', 'star', 'gold', 'recognition', 'likes', 500),
  b('likes-2000', 'Fan favourite', 'Your posts earned 2,000 likes.', 'sparkles', 'platinum', 'recognition', 'likes', 2000),

  // Community
  b('followers-10', 'Rising voice', '10 people follow you.', 'user-plus', 'bronze', 'community', 'followers', 10),
  b('followers-50', 'Familiar face', '50 people follow you.', 'user-plus', 'silver', 'community', 'followers', 50),
  b('followers-250', 'Community voice', '250 people follow you.', 'users', 'gold', 'community', 'followers', 250),
  b('followers-1000', 'Influencer', '1,000 people follow you.', 'crown', 'platinum', 'community', 'followers', 1000),
  b('following-10', 'Connector', 'Follow 10 people.', 'users', 'bronze', 'community', 'following', 10),
  b('community-1', 'Joiner', 'Joined your first community.', 'globe', 'bronze', 'community', 'communities', 1),
  b('community-5', 'Explorer', 'Joined 5 communities.', 'compass', 'silver', 'community', 'communities', 5),
  b('founder', 'Founder', 'Started your own community.', 'flag', 'gold', 'community', 'founded', 1),

  // Trust & milestones
  b('two-factor', 'Locked in', 'Turned on two-factor authentication.', 'shield-check', 'silver', 'trust', 'twoFactor', 1, 'shield'),
  b('early-member', 'Founding member', 'One of the first members of Crowdwide.', 'sparkles', 'special', 'trust', 'early', 1, 'rosette'),
  b('veteran-30', 'One month in', 'A member for 30 days.', 'clock', 'silver', 'trust', 'accountDays', 30),
  b('veteran-365', 'One year in', 'A member for a whole year.', 'trophy', 'gold', 'trust', 'accountDays', 365)
];

const BY_KEY = new Map(BADGES.map((badge) => [badge.key, badge]));
const badgeInfo = (key) => BY_KEY.get(key) || null;

// Badges a member qualifies for given their numbers (pure, so it is easy to test).
// Only the numbers that are provided are checked, so a caller that knows just
// a couple of them (a new post, a new comment) never awards anything else.
// `streak`, `posts`, `comments` and `answeredQotd` are the original names.
function badgesFor(facts = {}) {
  const numbers = { ...facts };
  if (facts.answeredQotd !== undefined) numbers.qotd = facts.answeredQotd ? 1 : 0;
  return BADGES.filter((badge) => {
    const value = numbers[badge.metric];
    return value !== null && value !== undefined && Number(value) >= badge.target;
  }).map((badge) => badge.key);
}

// How far along a badge is: { value, target, pct, done }.
function badgeProgress(badge, facts = {}) {
  const raw = Number(facts[badge.metric] || 0);
  const value = Math.max(0, Math.min(raw, badge.target));
  return { value, target: badge.target, pct: Math.round((value / badge.target) * 100), done: raw >= badge.target };
}

// The not-yet-earned badge in each category that is closest to being earned.
function nextBadges(facts = {}, ownedKeys = [], limit = 3) {
  const owned = new Set(ownedKeys);
  return BADGES.filter((badge) => !owned.has(badge.key))
    .map((badge) => ({ badge, ...badgeProgress(badge, facts) }))
    .filter((entry) => entry.value > 0 && entry.target > 1)
    .sort((a, c) => c.pct - a.pct)
    .slice(0, limit);
}

const compact = (n) => (n >= 1000 ? `${Math.round((n / 1000) * 10) / 10}K`.replace('.0K', 'K') : String(n));

// ------------------------------------------------------------------- medal art
// Each badge is an enamel pin drawn as inline SVG. Three things can be read at a
// glance: the silhouette and enamel colour say which family it belongs to, the
// metal rim says the tier, and the number plate (or gems) says how far it goes.
let medalSerial = 0;

// Polar points, used for the star, hexagon and rosette silhouettes.
const ring = (count, radiusAt, cy = 46) => Array.from({ length: count }, (_, i) => {
  const angle = (Math.PI * 2 * i) / count - Math.PI / 2;
  const radius = radiusAt(i);
  return `${(48 + radius * Math.cos(angle)).toFixed(1)} ${(cy + radius * Math.sin(angle)).toFixed(1)}`;
});
const closed = (points) => `M${points.join('L')}Z`;

const SILHOUETTES = {
  squircle: 'M48 5C77 5 89 17 89 46S77 87 48 87 7 75 7 46 19 5 48 5Z',
  page: 'M31 6H65L86 27V65L65 86H31L10 65V27Z',
  bubble: 'M48 6C73 6 90 22 90 44S73 82 48 82C43 82 38 81 33 80L14 89L18 70C10 63 6 54 6 44C6 22 23 6 48 6Z',
  flame: 'M50 3C52 16 63 21 72 29C81 37 85 46 85 55C85 75 69 89 48 89S11 75 11 55C11 43 17 33 26 25C27 34 31 39 37 41C33 27 38 11 50 3Z',
  burst: closed(ring(16, (i) => (i % 2 ? 37 : 44))),
  hexagon: closed(ring(6, () => 44)),
  shield: 'M48 4L86 17V46C86 68 70 82 48 91C26 82 10 68 10 46V17Z',
  rosette: closed(ring(24, (i) => (i % 2 ? 39 : 44)))
};

const FAMILIES = {
  start: { shape: 'squircle', enamel: ['#34d3a6', '#0b6e66'] },
  posting: { shape: 'page', enamel: ['#7b86ff', '#2f2a94'] },
  conversation: { shape: 'bubble', enamel: ['#3fc3f5', '#1456a8'] },
  streak: { shape: 'flame', enamel: ['#ff8a3d', '#b3202f'] },
  recognition: { shape: 'burst', enamel: ['#f8609f', '#8f1b6b'] },
  community: { shape: 'hexagon', enamel: ['#62d36a', '#17663c'] },
  trust: { shape: 'shield', enamel: ['#7389b8', '#1d2748'] }
};

// Returns an inline <svg> string. `locked` greys it out (badges not yet earned).
function badgeMedal(badgeOrKey, { size = 64, locked = false, label = true } = {}) {
  const badge = typeof badgeOrKey === 'string' ? badgeInfo(badgeOrKey) : badgeOrKey;
  if (!badge) return '';
  const tier = TIERS[badge.tier] || TIERS.bronze;
  const [light, mid, dark] = tier.colors;
  const family = FAMILIES[badge.category] || FAMILIES.start;
  const d = SILHOUETTES[badge.shape === 'rosette' ? 'rosette' : family.shape];
  const [enamelTop, enamelBottom] = family.enamel;
  const id = `cwmedal${medalSerial = (medalSerial + 1) % 1e6}`;
  const plate = badge.target > 1 && label ? compact(badge.target) : '';
  const width = plate.length * 8 + 20;
  const bottom = plate
    ? `<rect x="${48 - width / 2}" y="76" width="${width}" height="18" rx="9" fill="#fff" stroke="${dark}" stroke-width="2"/><text x="48" y="89" text-anchor="middle" font-family="DM Sans,system-ui,sans-serif" font-size="12" font-weight="800" fill="#161a33">${plate}</text>`
    : label ? Array.from({ length: tier.pips }, (_, i) => `<circle cx="${48 + (i - (tier.pips - 1) / 2) * 9}" cy="86" r="3.6" fill="${light}" stroke="${dark}" stroke-width="1.6"/>`).join('') : '';
  const accessible = `${badge.name} badge, ${tier.label.toLowerCase()}${locked ? ', not earned yet' : ''}`;
  // The flame's visual weight sits low, so its icon does too.
  const cy = family.shape === 'flame' ? 54 : family.shape === 'bubble' ? 43 : 45;
  const scale = 1.75;
  const rim = badge.tier === 'special'
    ? '<stop stop-color="#ffd36e"/><stop offset=".35" stop-color="#ff6fc3"/><stop offset=".68" stop-color="#9b6bff"/><stop offset="1" stop-color="#3fd0ff"/>'
    : `<stop stop-color="${light}"/><stop offset=".55" stop-color="${mid}"/><stop offset="1" stop-color="${dark}"/>`;
  return `<svg class="badge-medal badge-tier-${badge.tier}${locked ? ' is-locked' : ''}" width="${size}" height="${size}" viewBox="0 0 96 96" role="img" aria-label="${accessible}">`
    + `<defs><linearGradient id="${id}r" x1="0" y1="0" x2="1" y2="1">${rim}</linearGradient><linearGradient id="${id}e" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${enamelTop}"/><stop offset="1" stop-color="${enamelBottom}"/></linearGradient><clipPath id="${id}c"><path d="${d}" transform="translate(48 46) scale(.8) translate(-48 -46)"/></clipPath></defs>`
    + `<path d="${d}" fill="url(#${id}r)" stroke="${dark}" stroke-width="1.5" stroke-linejoin="round"/>`
    + `<path d="${d}" transform="translate(48 46) scale(.8) translate(-48 -46)" fill="url(#${id}e)" stroke="#fff" stroke-opacity=".85" stroke-width="2.2" stroke-linejoin="round"/>`
    + `<g clip-path="url(#${id}c)"><path d="M-4 -4H100V26C72 44 30 46 -4 62Z" fill="#fff" opacity=".16"/></g>`
    + `<g transform="translate(${48 - 12 * scale} ${cy - 12 * scale}) scale(${scale})" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${iconInner(badge.icon)}</g>`
    + (badge.tier === 'special' ? '<path d="M80 6l2.6 7.4 7.4 2.6-7.4 2.6L80 26l-2.6-7.4L70 16l7.4-2.6Z" fill="#fff6b0" stroke="#7a4bd1" stroke-width="1.2"/>' : '')
    + `${bottom}</svg>`;
}

module.exports = { BADGES, TIERS, CATEGORIES, badgeInfo, badgesFor, badgeProgress, nextBadges, badgeMedal };
