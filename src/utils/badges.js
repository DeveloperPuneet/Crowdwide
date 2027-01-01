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
  special: { label: 'Special', pips: 5, colors: ['#ffc0ed', '#c14dff', '#465bff'] },
  legacy: { label: 'Legacy', pips: 6, colors: ['#fff4b8', '#d9a441', '#67421a'] }
};

const CATEGORIES = [
  { id: 'start', label: 'Getting started', blurb: 'Your first steps on Crowdwide.' },
  { id: 'posting', label: 'Posting', blurb: 'Share what you know and make.' },
  { id: 'conversation', label: 'Conversation', blurb: 'Join in and help discussions along.' },
  { id: 'streak', label: 'Streaks', blurb: 'Show up on consecutive days.' },
  { id: 'recognition', label: 'Recognition', blurb: 'Earned when other people respond to you.' },
  { id: 'community', label: 'Community', blurb: 'Connect with people and groups.' },
  { id: 'trust', label: 'Trust & milestones', blurb: 'Look after your account and stick around.' },
  { id: 'moderation', label: 'Moderator Milestones', blurb: 'Recognising the care and consistency behind reviewing Crowdwide posts.', moderatorOnly: true }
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

  // Moderator milestones — earned only from distinct posts recorded in moderatorReviews.
  { ...b('reviewed-10', 'First Review', 'Completed 10 post reviews.', 'eye', 'bronze', 'moderation', 'moderatorReviews', 10), moderatorOnly: true },
  { ...b('reviewed-50', 'Reviewer', 'Completed 50 post reviews.', 'clipboard', 'silver', 'moderation', 'moderatorReviews', 50), moderatorOnly: true },
  { ...b('reviewed-100', 'Dedicated Reviewer', 'Completed 100 post reviews.', 'badge-check', 'silver', 'moderation', 'moderatorReviews', 100), moderatorOnly: true },
  { ...b('reviewed-200', 'Senior Reviewer', 'Completed 200 post reviews.', 'shield-check', 'gold', 'moderation', 'moderatorReviews', 200), moderatorOnly: true },
  { ...b('reviewed-300', 'Expert Reviewer', 'Completed 300 post reviews.', 'award', 'gold', 'moderation', 'moderatorReviews', 300), moderatorOnly: true },
  { ...b('reviewed-400', 'Elite Reviewer', 'Completed 400 post reviews.', 'award', 'gold', 'moderation', 'moderatorReviews', 400), moderatorOnly: true },
  { ...b('reviewed-500', 'Master Reviewer', 'Completed 500 post reviews.', 'trophy', 'platinum', 'moderation', 'moderatorReviews', 500), moderatorOnly: true },
  { ...b('reviewed-1000', 'Veteran Reviewer', 'Completed 1,000 post reviews.', 'crown', 'platinum', 'moderation', 'moderatorReviews', 1000), moderatorOnly: true },
  { ...b('reviewed-5000', 'Legendary Reviewer', 'Completed 5,000 post reviews.', 'star', 'special', 'moderation', 'moderatorReviews', 5000), moderatorOnly: true },
  { ...b('reviewed-10000', 'Grandmaster Reviewer', 'Completed 10,000 post reviews.', 'crown', 'special', 'moderation', 'moderatorReviews', 10000), moderatorOnly: true },
  { ...b('reviewed-10001', 'Legacy Reviewer', 'Joined the exclusive 10,000+ post review legacy.', 'sparkles', 'legacy', 'moderation', 'moderatorReviews', 10001), moderatorOnly: true },
  { ...b('reviewed-25000', 'Legacy Reviewer II', 'Completed 25,000 post reviews — a rare Crowdwide legacy milestone.', 'crown', 'legacy', 'moderation', 'moderatorReviews', 25000), moderatorOnly: true },
  { ...b('reviewed-50000', 'Legacy Reviewer III', 'Completed 50,000 post reviews — an extraordinary Crowdwide legacy milestone.', 'star', 'legacy', 'moderation', 'moderatorReviews', 50000), moderatorOnly: true },
  { ...b('reviewed-100000', 'Legacy Reviewer IV', 'Completed 100,000 post reviews — an unmatched Crowdwide legacy milestone.', 'sparkles', 'legacy', 'moderation', 'moderatorReviews', 100000), moderatorOnly: true },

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
// Each badge is a sci-fi emblem drawn as inline SVG: a bevelled metal frame around a dark glass core lit in
// the family colour. The silhouette and light say which family it belongs to; the metal and the blades at
// the sides grow with the tier; the plate (or diamonds) underneath says how far it goes.
let medalSerial = 0;

// Polar points, used for the angular silhouettes.
const ring = (count, radiusAt, cy = 46) => Array.from({ length: count }, (_, i) => {
  const angle = (Math.PI * 2 * i) / count - Math.PI / 2;
  const radius = radiusAt(i);
  return `${(48 + radius * Math.cos(angle)).toFixed(1)} ${(cy + radius * Math.sin(angle)).toFixed(1)}`;
});
const closed = (points) => `M${points.join('L')}Z`;

const SILHOUETTES = {
  chamfer: 'M30 8H66L86 28V64L66 84H30L10 64V28Z',
  pillar: 'M48 3L80 17V70L64 89H32L16 70V17Z',
  comm: 'M24 9H72L87 24V60L72 75H46L24 90L28 75H24L9 60V24Z',
  blaze: 'M52 2L60 21L71 14L72 30L86 42V63L67 87H29L10 63V44L24 31L25 45L38 34L38 17Z',
  nova: closed(ring(16, (i) => (i % 4 === 0 ? 45 : i % 2 ? 36 : 40))),
  hexagon: closed(ring(6, () => 44)),
  shield: 'M48 3L63 10H84V46L70 72L48 91L26 72L12 46V10H33Z',
  rosette: closed(ring(20, (i) => (i % 2 ? 37 : 45)))
};

const FAMILIES = {
  start: { shape: 'chamfer', light: '#2ff5c0', deep: '#06483f' },
  posting: { shape: 'pillar', light: '#8b8cff', deep: '#231c6b' },
  conversation: { shape: 'comm', light: '#35d6ff', deep: '#08395f' },
  streak: { shape: 'blaze', light: '#ff8a2a', deep: '#5c1020' },
  recognition: { shape: 'nova', light: '#ff4fb0', deep: '#520d44' },
  community: { shape: 'hexagon', light: '#8dfb4f', deep: '#10451f' },
  trust: { shape: 'shield', light: '#7db4ff', deep: '#14284f' },
  moderation: { shape: 'rosette', light: '#ffc76a', deep: '#55300d' }
};

// Swept blades on the left side; the right side is the mirror image. Higher tiers carry more of them.
const BLADES = ['M17 36L1 24L5 41L17 48Z', 'M15 51L1 47L7 60L19 61Z', 'M19 65L7 70L16 76L27 73Z'];
const BLADE_COUNT = { bronze: 0, silver: 1, gold: 2, platinum: 3, special: 3, legacy: 3 };

// Returns an inline <svg> string. `locked` greys it out (badges not yet earned).
function badgeMedal(badgeOrKey, { size = 64, locked = false, label = true } = {}) {
  const badge = typeof badgeOrKey === 'string' ? badgeInfo(badgeOrKey) : badgeOrKey;
  if (!badge) return '';
  const tier = TIERS[badge.tier] || TIERS.bronze;
  const [light, mid, dark] = tier.colors;
  const family = FAMILIES[badge.category] || FAMILIES.start;
  const d = SILHOUETTES[badge.shape === 'rosette' ? 'rosette' : family.shape];
  const glowColor = family.light;
  const id = `cwmedal${medalSerial = (medalSerial + 1) % 1e6}`;
  const shrink = (k) => `translate(48 46) scale(${k}) translate(-48 -46)`;
  const metal = badge.tier === 'special'
    ? '<stop stop-color="#ffe27a"/><stop offset=".33" stop-color="#ff5fc4"/><stop offset=".66" stop-color="#8f6bff"/><stop offset="1" stop-color="#38e8ff"/>'
    : `<stop stop-color="${light}"/><stop offset=".3" stop-color="${mid}"/><stop offset=".5" stop-color="${light}"/><stop offset=".72" stop-color="${mid}"/><stop offset="1" stop-color="${dark}"/>`;

  const blades = BLADES.slice(0, BLADE_COUNT[badge.tier] || 0)
    .map((path) => `<path d="${path}" fill="url(#${id}m)" stroke="${dark}" stroke-width="1" stroke-linejoin="round"/>`).join('');
  const wings = blades ? `<g>${blades}</g><g transform="matrix(-1 0 0 1 96 0)">${blades}</g>` : '';

  const plate = badge.target > 1 && label ? compact(badge.target) : '';
  const half = plate.length * 4 + 9;
  const bottom = plate
    ? `<path d="M${48 - half - 6} 85L${48 - half} 76H${48 + half}L${48 + half + 6} 85L${48 + half} 94H${48 - half}Z" fill="#0a0f22" stroke="url(#${id}m)" stroke-width="2" stroke-linejoin="round"/>`
      + `<text x="48" y="89.5" text-anchor="middle" font-family="DM Sans,system-ui,sans-serif" font-size="12.5" font-weight="800" letter-spacing=".5" fill="#fff">${plate}</text>`
    : label ? Array.from({ length: tier.pips }, (_, i) => {
      const x = 48 + (i - (tier.pips - 1) / 2) * 9;
      return `<path d="M${x} 82l4 5-4 5-4-5Z" fill="${glowColor}" stroke="#0a0f22" stroke-width="1.4"/>`;
    }).join('') : '';

  const accessible = `${badge.name} badge, ${tier.label.toLowerCase()}${locked ? ', not earned yet' : ''}`;
  const cy = family.shape === 'blaze' ? 54 : family.shape === 'comm' ? 42 : 45;
  const scale = 1.6;
  const art = `<g transform="translate(${48 - 12 * scale} ${cy - 12 * scale}) scale(${scale})" fill="none" stroke-linecap="round" stroke-linejoin="round">`;
  return `<svg class="badge-medal badge-tier-${badge.tier}${locked ? ' is-locked' : ''}" width="${size}" height="${size}" viewBox="0 0 96 96" role="img" aria-label="${accessible}">`
    + `<defs><linearGradient id="${id}m" x1="0" y1="0" x2="1" y2="1">${metal}</linearGradient>`
    + `<radialGradient id="${id}g" cx=".5" cy=".62" r=".62"><stop stop-color="${glowColor}" stop-opacity=".95"/><stop offset=".42" stop-color="${family.deep}"/><stop offset="1" stop-color="#070a18"/></radialGradient></defs>`
    + wings
    + `<path d="${d}" transform="${shrink(0.94)}" fill="url(#${id}m)" stroke="${dark}" stroke-width="1.6" stroke-linejoin="round"/>`
    + `<path d="${d}" transform="${shrink(0.82)}" fill="#090d1e"/>`
    + `<path d="${d}" transform="${shrink(0.75)}" fill="url(#${id}g)" stroke="${glowColor}" stroke-width="2" stroke-linejoin="round"/>`
    // HUD ring, then a slice of reflected light across the glass.
    + `<circle cx="48" cy="${cy}" r="24" fill="none" stroke="${glowColor}" stroke-width="1.4" stroke-opacity=".7" stroke-dasharray="18 6 3 6"/>`
    + `<path d="M25 33L40 18H58L22 56V36Z" fill="#fff" opacity=".12"/>`
    // The icon is drawn twice: a wide faint stroke for the light, a thin bright one on top.
    + `${art}<g stroke="${glowColor}" stroke-width="5" stroke-opacity=".45">${iconInner(badge.icon)}</g><g stroke="#fff" stroke-width="1.9">${iconInner(badge.icon)}</g></g>`
    + (badge.tier === 'special' ? `<path d="M48 0l5 8-5 6-5-6Z" fill="#fff" stroke="#8f6bff" stroke-width="1.2"/><path d="M82 6l2.2 6.3 6.3 2.2-6.3 2.2L82 23l-2.2-6.3-6.3-2.2 6.3-2.2Z" fill="#fff6b0"/>` : '')
    + `${bottom}</svg>`;
}

module.exports = { BADGES, TIERS, CATEGORIES, badgeInfo, badgesFor, badgeProgress, nextBadges, badgeMedal };
