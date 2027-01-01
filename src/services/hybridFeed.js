const ExternalFeedItem = require('../models/ExternalFeedItem');
const Post = require('../models/Post');
const User = require('../models/User');
const SiteSetting = require('../models/SiteSetting');
const logger = require('./logger');

const DAY_MS = 24 * 60 * 60 * 1000;
const COMPOSITION_STEP = 0.03;
const COMPOSITION_INTERVAL_MS = 15 * 60 * 1000;
const ACTIVITY_WINDOW_DAYS = 7;
const MIN_EXTERNAL_ITEMS = 12;
const MAX_EXTERNAL_ITEMS = 300;
const STALE_ITEM_DAYS = 90;
let lastCompositionAt = 0;
let cachedComposition = null;

function decodeXml(value = '') {
  const decodeEntities = (text) => String(text)
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\\d+);/g, (_, code) => (Number(code) > 0 && Number(code) <= 0x10ffff ? String.fromCodePoint(Number(code)) : ''))
    .replace(/&#x([\\da-f]+);/gi, (_, code) => (parseInt(code, 16) > 0 && parseInt(code, 16) <= 0x10ffff ? String.fromCodePoint(parseInt(code, 16)) : ''));
  // Decode entities before stripping tags: some feeds encode HTML markup
  // inside descriptions, which otherwise leaks into the UI.
  let text = String(value).replace(/<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>/g, '$1');
  for (let i = 0; i < 2; i += 1) text = decodeEntities(text);
  return decodeEntities(text.replace(/<[^>]*>/g, ' ')).replace(/\\s+/g, ' ').trim();
}

function tagValue(block, names) {
  for (const name of names) {
    const match = block.match(new RegExp('<(?:[\\w.-]+:)?' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?' + name + '\\s*>', 'i'));
    if (match) return decodeXml(match[1]);
  }
  return '';
}

function parseFeed(xml, source) {
  const blocks = [...String(xml).matchAll(/<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)].map((match) => match[2]);
  return blocks.map((block) => {
    const linkTag = block.match(/<link\b([^>]*)>([\s\S]*?)<\/link>/i);
    const href = block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?\s*>/i);
    const canonicalUrl = (href?.[1] || decodeXml(linkTag?.[2] || '') || tagValue(block, ['guid', 'id'])).trim();
    const title = tagValue(block, ['title']);
    const description = tagValue(block, ['description', 'summary', 'content']);
    const authorName = tagValue(block, ['creator', 'author', 'name']);
    const dateText = tagValue(block, ['pubDate', 'published', 'updated', 'date']);
    const image = block.match(/<media:content\b[^>]*url=["']([^"']+)["']/i)
      || block.match(/<media:thumbnail\b[^>]*url=["']([^"']+)["']/i)
      || block.match(/<enclosure\b[^>]*url=["']([^"']+)["'][^>]*type=["']image\//i);
    const publishedAt = dateText ? new Date(dateText) : new Date();
    if (!canonicalUrl || !/^https?:\/\//i.test(canonicalUrl) || !title) return null;
    return {
      sourceKey: source.key,
      sourceName: source.name,
      sourceUrl: source.url,
      canonicalUrl,
      guid: tagValue(block, ['guid', 'id']).slice(0, 1000),
      title: title.slice(0, 300),
      excerpt: description.slice(0, 500),
      authorName: authorName.slice(0, 160),
      imageUrl: image?.[1] && /^https?:\/\//i.test(image[1]) ? image[1].slice(0, 2000) : '',
      publishedAt: Number.isNaN(publishedAt.getTime()) ? new Date() : publishedAt
    };
  }).filter(Boolean);
}

function configuredSources() {
  const raw = process.env.EXTERNAL_FEED_SOURCES;
  if (!raw) {
    return [
      { key: 'devto-community', name: 'DEV Community', type: 'rss', url: 'https://dev.to/feed' },
      { key: 'github-blog', name: 'GitHub Blog', type: 'rss', url: 'https://github.blog/feed/' },
      { key: 'google-news-tech-in', name: 'Google News · Technology (India)', type: 'rss', url: 'https://news.google.com/rss/search?q=technology&hl=en-IN&gl=IN&ceid=IN:en' },
      { key: 'techcrunch', name: 'TechCrunch', type: 'rss', url: 'https://techcrunch.com/feed/' },
      { key: 'hacker-news', name: 'Hacker News', type: 'hackernews', url: '' }
    ];
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((source) => source && typeof source.key === 'string'
      && typeof source.name === 'string'
      && (source.type === 'hackernews' || (typeof source.url === 'string' && /^https:\/\//i.test(source.url))))
      .slice(0, 30).map((source) => ({
        key: source.key.trim().slice(0, 120),
        name: source.name.trim().slice(0, 120),
        type: source.type === 'hackernews' ? 'hackernews' : 'rss',
        url: typeof source.url === 'string' ? source.url.trim().slice(0, 1000) : ''
      }));
  } catch (error) {
    logger.warn('EXTERNAL_FEED_SOURCES is not valid JSON; external feeds are disabled.', error);
    return [];
  }
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error(`External API returned HTTP ${response.status}`);
  return response.json();
}

async function collectHackerNews(source) {
  const ids = await fetchJson('https://hacker-news.firebaseio.com/v0/topstories.json');
  const stories = await Promise.all((Array.isArray(ids) ? ids.slice(0, 30) : []).map(async (id) => {
    try {
      const story = await fetchJson(`https://hacker-news.firebaseio.com/v0/item/${Number(id)}.json`);
      if (!story || story.deleted || story.dead || story.type !== 'story' || !story.title) return null;
      const canonicalUrl = /^https?:\/\//i.test(story.url || '')
        ? story.url
        : `https://news.ycombinator.com/item?id=${Number(story.id)}`;
      return {
        sourceKey: source.key,
        sourceName: source.name,
        sourceUrl: 'https://news.ycombinator.com/',
        canonicalUrl,
        guid: String(story.id),
        title: String(story.title).slice(0, 300),
        excerpt: '',
        authorName: String(story.by || '').slice(0, 160),
        imageUrl: '',
        publishedAt: new Date(Number(story.time || 0) * 1000)
      };
    } catch (error) {
      return null;
    }
  }));
  return stories.filter(Boolean);
}

async function saveExternalItems(items) {
  const unique = Array.from(new Map(items.filter((item) => item?.canonicalUrl).map((item) => [item.canonicalUrl, item])).values());
  if (!unique.length) return 0;
  await ExternalFeedItem.bulkWrite(unique.map((item) => ({
    updateOne: {
      filter: { canonicalUrl: item.canonicalUrl },
      update: { $set: item, $setOnInsert: { active: true } },
      upsert: true
    }
  })), { ordered: false });
  return unique.length;
}

async function collectSource(source) {
  if (source.type === 'hackernews') {
    const items = await collectHackerNews(source);
    return saveExternalItems(items);
  }
  const response = await fetch(source.url, {
    headers: { accept: 'application/atom+xml, application/rss+xml, application/xml, text/xml' },
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error(`Feed source ${source.key} returned HTTP ${response.status}`);
  const xml = await response.text();
  if (xml.length > 2_000_000) throw new Error(`Feed source ${source.key} exceeded the 2 MB limit`);
  return saveExternalItems(parseFeed(xml, source).slice(0, 60));
}

async function pruneStaleExternalItems(now = new Date()) {
  const cutoff = new Date(now.getTime() - STALE_ITEM_DAYS * DAY_MS);
  const result = await ExternalFeedItem.deleteMany({ publishedAt: { $lt: cutoff } });
  return result.deletedCount || 0;
}

async function collectExternalFeeds() {
  const sources = configuredSources();
  const results = [];
  for (const source of sources) {
    try {
      results.push({ source: source.key, collected: await collectSource(source), ok: true });
    } catch (error) {
      logger.warn(`External feed collection failed for ${source.key}`, error);
      results.push({ source: source.key, collected: 0, ok: false });
    }
  }
  return results;
}

// Activity combines publishing, available fresh inventory and real participation.
// A small community can therefore recover from a quiet spell without waiting for
// registrations to change. This function intentionally excludes account totals.
async function measureCrowdwideActivity(now = new Date()) {
  const since = new Date(now.getTime() - ACTIVITY_WINDOW_DAYS * DAY_MS);
  const [published, inventory, activeAuthors, replies] = await Promise.all([
    Post.countDocuments({ status: 'published', createdAt: { $gte: since }, moderationStatus: { $ne: 'reported' } }),
    Post.countDocuments({ status: 'published', createdAt: { $gte: new Date(now.getTime() - 30 * DAY_MS) }, moderationStatus: { $ne: 'reported' } }),
    Post.distinct('author', { status: 'published', createdAt: { $gte: since }, moderationStatus: { $ne: 'reported' } }),
    Post.aggregate([
      { $match: { status: 'published', createdAt: { $gte: since }, moderationStatus: { $ne: 'reported' } } },
      { $group: { _id: null, comments: { $sum: '$commentsCount' }, likes: { $sum: { $size: { $ifNull: ['$likes', []] } } } } }
    ])
  ]);
  const memberCount = await User.countDocuments({ isVerified: true });
  const interactionCount = (replies[0]?.comments || 0) + (replies[0]?.likes || 0);
  // Normalize against a modest community baseline, then combine independent signals.
  const publishingScore = Math.min(1, published / 70);
  const inventoryScore = Math.min(1, inventory / 120);
  const contributorScore = Math.min(1, activeAuthors.length / Math.max(8, Math.sqrt(Math.max(memberCount, 1)) * 2));
  const interactionScore = Math.min(1, interactionCount / 140);
  const activity = 0.4 * publishingScore + 0.2 * inventoryScore + 0.2 * contributorScore + 0.2 * interactionScore;
  return { activity, published, inventory, activeAuthors: activeAuthors.length, interactions: interactionCount, memberCount };
}

function targetExternalShare(activity) {
  // A continuous curve: no binary enable/disable boundary. Activity 0 -> 100%
  // external; activity 1 -> 0% external.
  return Math.max(0, Math.min(1, 1 - activity));
}

async function getHybridComposition({ now = Date.now(), force = false } = {}) {
  if (!force && cachedComposition && now - lastCompositionAt < COMPOSITION_INTERVAL_MS) return cachedComposition;
  const measuredAt = new Date(now);
  const metrics = await measureCrowdwideActivity(measuredAt);
  const target = targetExternalShare(metrics.activity);
  const settings = await SiteSetting.getSingleton();
  const previous = Number.isFinite(settings.hybridExternalShare) ? settings.hybridExternalShare : target;
  const delta = Math.max(-COMPOSITION_STEP, Math.min(COMPOSITION_STEP, target - previous));
  const current = Math.max(0, Math.min(1, previous + delta));
  settings.hybridExternalShare = current;
  settings.hybridActivityScore = metrics.activity;
  settings.hybridCompositionUpdatedAt = measuredAt;
  await settings.save();
  cachedComposition = { externalShare: current, internalShare: 1 - current, targetExternalShare: target, activity: metrics.activity, metrics, updatedAt: measuredAt };
  lastCompositionAt = now;
  return cachedComposition;
}

async function getExternalFeedItems({ limit = 24, before = null, skip = 0 } = {}) {
  const safeLimit = Math.max(1, Math.min(MAX_EXTERNAL_ITEMS, Number(limit) || 24));
  const query = { active: true, ...(before ? { publishedAt: { $lt: new Date(before) } } : {}) };
  return ExternalFeedItem.find(query).sort({ publishedAt: -1, _id: -1 }).skip(Math.max(0, Number(skip) || 0)).limit(safeLimit).lean();
}

module.exports = {
  ACTIVITY_WINDOW_DAYS,
  STALE_ITEM_DAYS,
  COMPOSITION_STEP,
  MIN_EXTERNAL_ITEMS,
  MAX_EXTERNAL_ITEMS,
  parseFeed,
  configuredSources,
  collectExternalFeeds,
  pruneStaleExternalItems,
  measureCrowdwideActivity,
  targetExternalShare,
  getHybridComposition,
  getExternalFeedItems
};
