# 🌊 Crowdwide

> **A social discovery platform built around communities and curiosity instead of follower counts.**

Discover ideas. Find your people. Join communities that make you think. Share what you're learning, building, and exploring — without needing a huge audience to be seen.

<p align="center">
  <a href="https://www.crowdwide.run.place"><strong>🌐 Explore Crowdwide</strong></a>
  · <a href="https://www.crowdwide.run.place/explore">Discover communities</a>
  · <a href="https://www.crowdwide.run.place/guide">Getting started guide</a>
  · <a href="https://github.com/DeveloperPuneet/Crowdwide/issues">Report an issue</a>
</p>

<p align="center">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white">
  <img alt="Express" src="https://img.shields.io/badge/Express-MVC-111111?logo=express">
  <img alt="MongoDB" src="https://img.shields.io/badge/MongoDB-powered-47A248?logo=mongodb&logoColor=white">
  <img alt="License" src="https://img.shields.io/badge/License-See%20LICENSE-informational">
</p>

<p align="center">
  <em>Less chasing numbers. More finding your next favourite corner of the internet.</em>
</p>

---

## 🧭 Find your way around

| I want to… | Start here |
|---|---|
| See what Crowdwide is about | [Live platform](https://www.crowdwide.run.place) |
| Find communities and fresh voices | [Explore](https://www.crowdwide.run.place/explore) |
| Learn how to get started | [Community guide](https://www.crowdwide.run.place/guide) |
| Understand the API | [API reference](./API.md) |
| Run it locally | [Quick start](#-run-crowdwide-locally) |
| Deploy or configure services | [Deployment guide](./DEPLOYMENT.md) |
| Suggest an improvement | [Open an issue](https://github.com/DeveloperPuneet/Crowdwide/issues) |

## ✨ The idea

Most social platforms make follower counts and popularity feel like the whole game. Crowdwide is designed around a different question:

**What if the next interesting post you see came from a community you haven't discovered yet?**

Crowdwide brings people together through shared interests, thoughtful discovery, and communities. Your feed should help you find relevant conversations while still leaving room for surprises and creators who are just getting started.

## ✨ What you can do

### ✍️ Create and share
- Posts, articles and polls, with drafts and scheduled publishing.
- Word limits set by admins (defaults: 60 words for a post, 300 for an
  article).
- Up to two media files per post (images, video, audio) with **alt text,
  a caption and a transcript for each file**; images keep their aspect
  ratio, and video seeks smoothly (HTTP range support).
- Rich formatting in the body: `**bold**`, `*italic*`, `# headings`,
  `- lists`, paragraph breaks, and fenced code blocks with locally served
  syntax highlighting, language detection, and a copy button.
- Hashtags and @mentions with autocomplete, content warnings with
  click-to-reveal, quote posts and linked post replies.
- Link previews for the first link in a post (title, description, image).
- Edit and delete controls on your own posts and comments.

### 🧭 Discover beyond your network
- A "For you" feed that blends people you follow, communities you have
  joined, and a deliberate share (35-40%) of posts from outside your
  network, so new accounts and communities get real reach.
- The feed learns from what you do: likes, reactions, comments, saves,
  posts you open, hashtags you post, and searches.
- Feed tabs for your community, posts (new and viral) and articles (new
  and viral).
- `/explore` for communities, viral posts, popular people and new members;
  `/people` for people to follow (shared interests, mutual network,
  trending creators, new joiners).
- Search across people, communities, hashtags and posts, with recent and
  popular searches. Optional Meilisearch provides typo-tolerant post search;
  see [deployment setup](./DEPLOYMENT.md#meilisearch).
- Trending hashtags, RSS feeds for the site, profiles and communities.

### 🫂 Communities
- Open or private communities with banners, avatars, hashtags, guidelines,
  member lists and owner/moderator roles.
- Join requests for private communities, banned-word lists, optional
  review-before-posting, pinned posts and per-community feeds.
- **Private communities are private everywhere**: their posts, members and
  RSS feed are visible only to members across the community page, feeds,
  search, profiles, the public API and every RSS feed.

### 👤 Profiles
- Banner, avatar, bio, links, hashtags and privacy controls.
- Followers and following, saved posts, likes, comments and activity.
- Activity stats on every profile, plus a private Stats tab with posts per
  month, post mix, average likes and top posts.

### 💬 Messaging and notifications
- Direct messages and group chat (up to 50 members) with GIFs, sharing of
  posts and articles into chats, message replies, sender-only multi-select
  deletion, and @mentions in group chats; group admin tools (add/remove
  members, rename, group picture, invite links. Communities use a curated
  category list when created or managed.
- In-app notifications with grouping, per-type preferences, opt-in browser
  push notifications per device, and comment/reply alerts that can be limited
  to @mentions. Opening the notifications page does not mark items read;
  unread notifications stay visible until marked read.
- Chat messages, notifications, personal search history, recent-view history,
  and search trend events are retained for 30 days. A daily maintenance worker
  removes expired records; admins can run individual cleanup processes or all
  processes from the Data cleanup tab. Admin audit logs are preserved, and
  activity recaps are generated on demand rather than stored.
- Security emails for new sign-ins, password changes and 2FA changes.

### 🔐 Accounts and security
- Sign in or sign up with Google or GitHub (optional, see `DEPLOYMENT.md`),
  linked to an existing account by verified email.
- Email verification, password reset, five-attempt login lockouts, 75-day
  session/device records with remote log-out, and TOTP two-factor with
  recovery codes.
- Registration bot protection: an arithmetic challenge (or Cloudflare
  Turnstile when configured), an invisible honeypot and a minimum-fill-time
  check.
- CSRF protection, Helmet security headers, rate limits, upload
  validation and optional ClamAV virus scanning.
- Data export and account deletion from Settings.

### 🛡️ Moderation and safety
- Reports with optional evidence screenshots, moderator review with
  recommendations, and admin approval.
- Warnings, temporary posting restrictions and suspensions, each with
  reasons and durations; suspensions cannot be shortened by unrelated
  login lockouts.
- Appeals for suspensions (public form), restrictions and warnings
  (Settings > Moderation); admins approve or deny, and approval lifts the
  action automatically.
- Spam detection, an audit log, and a per-user account history timeline.
- An admin console at `/admin` (users, communities, posts, reports,
  appeals, audit log, site settings including word limits, suspension
  defaults and review thresholds) and a moderator console at `/moderator`.

### 🔌 Public pages and API
- `/about` (with live community charts), `/about/developer`, `/privacy`,
  `/terms`, `/community-guidelines`, `/accessibility`, `/contact`, `/help`,
  `/guide` and `/docs`.
- A read-only public API at `/api/v1/posts` plus RSS feeds - see
  [`API.md`](./API.md).
- Every page has a title, description, canonical URL, Open Graph and
  Twitter metadata; `robots.txt` and `sitemap.xml` are generated by the
  app.

### ⚙️ Operations
- Structured JSON logging, error alert emails, database-aware `/health`,
  backup and restore verification scripts, CI, staging mode, and a
  free-tier keep-alive ping. See [`DEPLOYMENT.md`](./DEPLOYMENT.md).

## 🚀 Run Crowdwide locally

### Requirements

- Node.js 22 or newer
- MongoDB running locally or a MongoDB Atlas connection string

### Install and run

```sh
npm install
cp .env.example .env
```

Set `MONGODB_URI` and a long, unique `SESSION_SECRET` in `.env`. Keep `APP_URL=http://localhost:3000` for local development. Then:

```sh
npm run dev
```

`npm run dev` starts Crowdwide.

Open [http://localhost:3000](http://localhost:3000). To run the test suite, use `npm test`. For a production-style start, use `npm start`.

Email delivery is optional during local development. Without mail credentials, verification codes and security email previews are written to the server log. See [Email delivery](#email-delivery) to configure Gmail OAuth2 or SMTP.

Without mail configured, verification codes and security emails print to
the server log instead of sending - fine for local development, not for
anything real users will hit.

For Render (or a similar platform), set `NODE_ENV=production` and
`TRUST_PROXY_HOPS=1`. Crowdwide trusts one reverse-proxy hop so Express
and `express-rate-limit` can safely read the platform's `X-Forwarded-For`
header. Don't set the Express trust-proxy value to `true` unless you
fully control the deployment topology - see `DEPLOYMENT.md` for the rest
of what a real deployment needs (CI, backups, virus scanning, alerting).

## 🧩 Environment variables

Every variable Crowdwide reads is listed in `.env.example` with a
one-line comment. Grouped by what breaks if you skip them:

**Required to run at all**
- `MONGODB_URI` - a MongoDB connection string. [MongoDB Atlas](https://www.mongodb.com/cloud/atlas)
  has a free tier; or run `mongod` locally for development.
- `SESSION_SECRET` - any long random string, used to sign session cookies.
  Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
- `APP_URL` - the public HTTPS URL of the deployment (or
  `http://localhost:3000` locally). Used for canonical links, Open Graph
  tags, the sitemap, RSS feed links, and API response URLs.

**Required for real email delivery** (without these, codes/alerts just
log to the console - see **Email via Google Cloud / Gmail API** below
for the full walkthrough)
- `MAIL_PROVIDER=gmail`
- `GMAIL_USER` - the Gmail address that will send mail.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` - from a Google Cloud OAuth
  2.0 Client ID.
- `GOOGLE_REFRESH_TOKEN` - obtained via a one-time OAuth authorization
  (walkthrough below).
- `MAIL_FROM` - same address as `GMAIL_USER`.

**Optional - each feature degrades gracefully to "off" without it**
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` - browser push
  notifications. Generate a pair with `npx web-push generate-vapid-keys`.
- `ADMIN_ALERT_EMAIL` - unhandled server errors email this address
  (rate-limited). Any address you actually check.
- `CLAMAV_HOST`/`CLAMAV_PORT` or `CLAMAV_SOCKET`, plus optional
  `CLAMAV_REQUIRED`/`CLAMAV_FAIL_OPEN` - upload virus scanning against a
  ClamAV daemon. See `DEPLOYMENT.md`.
- Translation works with no setup (free built-in providers; `TRANSLATE_FREE_FALLBACK=off` disables). Optional: `LIBRETRANSLATE_URL` and optional `LIBRETRANSLATE_API_KEY` - post/comment
  translation via a self-hosted LibreTranslate service. An optional
  `GOOGLE_TRANSLATE_API_KEY` enables paid fallback translation.
- `GCS_PROJECT_ID`, `GCS_BUCKET`, `GOOGLE_APPLICATION_CREDENTIALS`,
  `MEDIA_CDN_URL` - direct-to-cloud media uploads via Google Cloud
  Storage, instead of (or alongside) MongoDB GridFS. See **Extended
  media storage** below.
- `MONGO_DB_URL_0`, `MONGO_DB_URL_1`, ... - additional MongoDB clusters
  to spread media storage across. See **Extended media storage** below.
- `TRUST_PROXY_HOPS` - see **Run locally** above.
- `GOOGLE_AUTH_CLIENT_ID`, `GOOGLE_AUTH_CLIENT_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` - enable "Continue with Google" / "Continue with GitHub". Each button is hidden until its pair is set. See `DEPLOYMENT.md`.
- `GIPHY_API_KEY` (and optional `GIF_RATING`) - GIF search in chat, group chat and comments. Without a key the GIF buttons are hidden.
- `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` - use Cloudflare Turnstile for the sign-up CAPTCHA instead of the built-in arithmetic question.
- `APP_ENV=staging`, `STAGING_MAIL_ALLOWLIST` - staging mode for a second deployment. See `DEPLOYMENT.md`.
- `KEEP_ALIVE_*` - free-tier keep-alive ping (on by default in production).
- `FEED_DISCOVERY_RATIO`, `POPULAR_SEARCH_MIN_USERS`, `STATS_MID_COMMUNITY_MIN`, `STATS_LARGE_COMMUNITY_MIN` - feed and stats tuning.
- `BACKUP_DIR`, `BACKUP_RETENTION_DAYS` - see `DEPLOYMENT.md`.

Nothing in `.env.example` needs a paid service to get a working local
setup - MongoDB Atlas, Google Cloud, and web-push key generation are all
free. Mail, push, GIFs, alerting, virus scanning, and extended storage are all
independently optional; the app runs and every core feature works
without any of them configured.

## ✉️ Email via Google Cloud / Gmail API

Crowdwide sends mail through the **Gmail API via OAuth2 against a Google
Cloud project** - not a raw Gmail address/app-password combination, and
not a third-party transactional email service. If you're setting this up
for the first time:

1. In [Google Cloud Console](https://console.cloud.google.com/), create
   or select a project.
2. **APIs & Services > Library** - enable the **Gmail API** for that
   project.
3. **APIs & Services > OAuth consent screen** - configure it (External
   is fine for a small deployment). While the app is in "Testing" mode,
   add the Gmail address that will send mail as a test user - Google
   won't let an unverified app send as an account that isn't listed
   here.
4. **APIs & Services > Credentials > Create Credentials > OAuth client
   ID** - type "Web application" (or "Desktop app" if you're doing the
   OAuth flow locally). Add `https://developers.google.com/oauthplayground`
   as an authorized redirect URI - that's the easiest way to complete
   step 5 without writing a callback handler yourself.
5. Get a refresh token - the fiddly one-time step:
   - Go to [Google OAuth Playground](https://developers.google.com/oauthplayground/).
   - Click the gear icon (top right) -> check **"Use your own OAuth
     credentials"** -> paste in the Client ID and Client Secret from step 4.
   - In the left panel, find **Gmail API v1** and select the
     `https://mail.google.com/` scope.
   - Click **Authorize APIs**, sign in with the Gmail address from step
     3, and accept.
   - Click **Exchange authorization code for tokens**. The **Refresh
     token** field is what you need - it doesn't expire until you
     revoke it.
6. Set in `.env`:
   ```
   MAIL_PROVIDER=gmail
   GMAIL_USER=your-sending-address@gmail.com
   GOOGLE_CLIENT_ID=...           # from step 4
   GOOGLE_CLIENT_SECRET=...       # from step 4
   GOOGLE_REFRESH_TOKEN=...       # from step 5
   MAIL_FROM=your-sending-address@gmail.com
   ```

No Gmail password and no "less secure app access" toggle involved -
that's the whole point of doing it this way. Keep the client secret and
refresh token out of source control; in production, put them in your
host's secret manager (Render's environment groups, Google Secret
Manager, etc.), not in a committed `.env` file.

If mail is unconfigured, verification codes, password reset links, and
security alerts just print to the server log (`[Crowdwide mail preview]
...`) instead of sending - useful for local development, not something
to leave on in production, since real users won't see their verification
code anywhere.

## 🗂️ Project structure

- `server.js` - process entry point (env loading, DB connect, listen)
- `src/app.js` - the Express app itself, separated out so tests can
  import it without binding a port
- `src/config` - database configuration
- `src/controllers` - request handlers
- `src/middleware` - auth guards, upload handling, security (CSRF, rate
  limits, virus scanning hook)
- `src/models` - MongoDB/Mongoose schemas
- `src/routes` - web and auth route definitions
- `src/services` - mail, push notifications, link previews, GIFs, feed
  ranking, public stats, structured logging, error alerting, virus
  scanning, publication scheduling, keep-alive, environment/staging
- `src/utils` - small shared helpers (hashtags, spam detection, posting
  restrictions, private-community visibility)
- `src/views` - EJS pages and partials
- `public` - static assets, styles, service worker, and browser scripts
- `test` - DB-free unit tests (`npm test`) and end-to-end tests requiring
  MongoDB (`npm run test:e2e`) - see **Testing** below
- `scripts` - operational scripts (backup, restore verification)

## 🔎 Public pages and SEO

The site includes `/about`, `/about/developer`, `/privacy`, `/terms`, `/community-guidelines`, `/accessibility`, and `/contact`. Every page gets a title, description, canonical URL, Open Graph and Twitter metadata, favicon, and responsive layout. The homepage also emits WebSite JSON-LD, while `/robots.txt` and `/sitemap.xml` are generated by the application.

Homepage member, post, and community totals are queried from MongoDB on each request. Top communities are ordered by member count. If MongoDB is empty or unavailable, the homepage shows an honest starter state rather than invented activity.

## 🧠 How Crowdwide discovery works

Crowdwide's **For you** feed is designed to balance relevance with discovery. It is not a leaderboard where the biggest accounts automatically win.

- **A real mix:** the ranking pipeline aims for roughly 37.5% of each 16-item page to come from outside your follows and joined communities (the configurable range is 35–40%). This creates room for new creators and communities.
- **Interest-aware ranking:** likes, reactions, comments, saves, opened posts, hashtags, posts you create, and searches contribute to a changing interest profile. Older signals gradually lose influence.
- **Curiosity, not a filter bubble:** a reserved discovery slot can introduce related topics, adjacent interests, and relevant creators you have not encountered yet.
- **A fair first look:** substantial new posts can receive a temporary exposure opportunity. That boost fades as the post gets seen or earns real interactions.
- **Quality before reach:** low-quality or moderation-review content does not receive the same growth boost. Views alone do not make a post viral.
- **More than one voice:** author and community diversity limits reduce the chance that one creator or one large community fills the feed.
- **Freshness matters:** engagement decays over time, so yesterday's popular post does not permanently occupy the top of your feed.
- **You stay in control:** New, Viral, and My community views provide different ways to browse rather than forcing every post through one personalized ranking.

The aim is a feed that feels **useful, lively, varied, and explainable** — one that rewards meaningful participation without relying on artificial urgency, streak pressure, or endless engagement tricks.

The authenticated dashboard supports publishing posts or articles, assigning them to a community, creating communities, joining communities, and following verified users.

Community creators are stored as owners and can edit community details, view recent posts, and remove members from the owner dashboard. Profiles support a 280-character bio, a 1.5MB image avatar, and public/followers-only privacy. Post and article length limits are configurable by admins in Site settings. Defaults are 60 words for posts and 300 words for articles; the supported ranges are 10–2,000 words for posts and 50–20,000 words for articles. Post media is limited to images under 1.5MB, videos under 4MB, and audio under 2MB.

## 🌱 Community discovery and moderation

`/explore` is a discovery hub, not just a community list: alongside the searchable, category- and hashtag-filterable community grid, it surfaces viral posts, popular people, and newly joined members. Communities have their own hashtags, an optional banner (under 2MB) and profile picture (under 1.5MB), and public guidelines shown on their `/communities/:slug` page along with a public member list (owner/moderator/member roles visible to everyone).

Communities can be open or private. Open communities accept members immediately; private communities create a join request that the owner or a moderator must approve - this is the only difference in the join flow. Owners can edit details, hashtags, and guidelines; maintain a banned-word list; toggle "review posts before they appear" (new posts to that community land in a pending queue moderators/owners approve or reject from the manage page); add moderators by username or email (adding them as a member automatically if needed); and remove members. Posts addressed to a community require membership and are checked against that community's banned words.

## 🤝 Social interactions and security

Likes, bookmarks, nested/threaded comments (with reply-to-reply), share counters, hashtags, and notifications are stored in MongoDB. Posts and communities support `#hashtags`, searchable from `/search?q=%23tag` or by typing `#tag` in the search box. Users can follow/unfollow and block/unblock each other; blocking removes any follow relationship and filters the blocked account's posts, comments, and notifications out of your feed and search results. A profile's Followers and Following counts open a dedicated page (`/u/:id/followers`, `/u/:id/following`) with suggestions. Helmet security headers, CSRF tokens, authentication rate limits, interaction rate limits, five-attempt login lockouts, 75-day device records, and new-device email alerts are enabled. Users can configure TOTP two-factor authentication at `/settings/security/2fa`, which issues eight one-time recovery codes (downloadable as a .txt file) for signing in if the authenticator app is unavailable; codes can be regenerated at any time with a password confirmation.

## 🗄️ Extended media storage (multi-cluster MongoDB)

Uploaded post media, generated image thumbnails, and profile pictures
are stored in MongoDB GridFS and served through `/media/:cluster/:id`.
By default everything lives on the primary `MONGODB_URI` cluster
("cluster 0") - no extra setup required.

To scale storage horizontally, add any number of extra MongoDB clusters
as `MONGO_DB_URL_0`, `MONGO_DB_URL_1`, `MONGO_DB_URL_2`, ... in `.env`.
Every configured cluster gets its own GridFS bucket, and uploads
distribute across all of them round-robin
(`src/services/storageCluster.js`). `GET /media/status` (authenticated)
reports which clusters are currently connected.

Set `GCS_PROJECT_ID`, `GCS_BUCKET`, `GOOGLE_APPLICATION_CREDENTIALS`, and
optionally `MEDIA_CDN_URL` to enable `/media/signed-upload` for
direct-to-cloud uploads via Google Cloud Storage, as an alternative or
addition to GridFS. The endpoint returns a V4 signed upload URL that
expires after 15 minutes.

If `CLAMAV_HOST`/`CLAMAV_PORT` or `CLAMAV_SOCKET` is set, every upload
(post media, profile pictures, community banners, report evidence) is
scanned through a ClamAV daemon before it's accepted - see
`DEPLOYMENT.md` for setup. Scanner outages block uploads by default;
`CLAMAV_FAIL_OPEN=true` opts into allowing uploads without a completed scan.

## 🧪 Testing

- `npm test` - the DB-free unit suite (permission logic, upload
  validation, mailer/alerting resilience, link previews, spam detection,
  CAPTCHA, the private-community access gate, and more). No setup beyond
  `npm install`.
- `npm run test:e2e` - full route-level and end-to-end tests (signup
  through posting, admin permissions, the suspension-bypass regression,
  the full appeal lifecycle, the private-community privacy regression)
  against a real MongoDB - either a `MONGODB_URI` you provide, or an
  auto-downloaded in-memory instance via `mongodb-memory-server`.
- CI runs both automatically on every push/PR - see
  `.github/workflows/ci.yml` and `DEPLOYMENT.md`.

## 👥 Profiles, following, and search

Every author name and avatar across the app links to a public profile at `/u/:id`, showing a banner image, bio, up to four custom links, join date, post count, followers/following counts, and that user's posts. Viewing your own profile shows an additional "Recent activity" feed (your latest likes and comments) and a "People to follow" panel, Twitter-style. Users can follow, unfollow, or block each other; following/blocking are reflected immediately (AJAX). The home feed mixes posts from people you follow, a second-degree "extended network" (people your follows follow, and people who follow your followers), new voices and communities, and larger communities - so growing accounts and new communities are not permanently buried under popularity, and the feed lazy-loads further posts as you scroll. `/search?q=` searches people, communities, hashtags, and post text in one place and is wired to the header search box and the mobile menu on every page.

## 🔑 Auth flow

New accounts receive a six-digit verification code and cannot access `/dashboard` until verified. An unverified login generates a fresh code and redirects to verification. Password reset tokens are stored with an expiry on the user document.

## ✉️ Email delivery

Crowdwide supports Gmail OAuth2 and generic SMTP. Configure either provider in `.env`; never commit OAuth tokens, passwords, or service-account credentials. The Gmail OAuth2 setup below is the recommended option for Gmail.

### Gmail OAuth2 setup

1. In Google Cloud Console, create or select a project.
2. Enable the Gmail API for the project.
3. Configure the OAuth consent screen. Add the Gmail account that will send Crowdwide mail as a test user while the app is in testing mode.
4. Create an OAuth 2.0 Client ID for a Web/Desktop application and obtain a refresh token with the Gmail scope `https://mail.google.com/`.
5. Set `MAIL_PROVIDER=gmail`, `GMAIL_USER`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REFRESH_TOKEN` in `.env`.
6. Set `MAIL_FROM` to the same verified sender address as `GMAIL_USER`.

The mailer uses Gmail OAuth2 through Nodemailer, so no Gmail password or less-secure-app access is required. `MAIL_FROM` should use the verified sender address configured as `GMAIL_USER`. For generic SMTP, set `MAIL_HOST`, `MAIL_PORT`, `MAIL_USER`, `MAIL_PASS`, and `MAIL_FROM`; do not set `MAIL_PROVIDER=gmail`. In production, store credentials in your deployment platform's secret manager or Google Secret Manager.

## 🗺️ Routes

- `/` landing page
- `/auth/register`, `/auth/login`, `/auth/verify`,
  `/auth/forgot-password`, `/auth/reset?token=...`, `/auth/appeal`
  (public suspension-appeal form), `/auth/2fa`
- `/dashboard` (`/dashboard/feed/more` powers lazy-loaded scrolling)
- `/explore` discovery hub
- `/communities/:slug` community detail (members-only content if
  private); `/communities/:id/manage` owner/moderator controls;
  `/communities/:slug/rss.xml`
- `/u/:id` public profile; `/u/:id/followers`, `/u/:id/following`;
  `/u/:id/rss.xml`
- `/search?q=`
- `/posts/:id` post detail with nested threaded comments
- `/messages`, `/messages/:id`; `/groups`, `/groups/:id`
- `/notifications`
- `/settings/:section` - `profile`, `security` (including
  `/settings/security/2fa`, `/settings/security/2fa/recovery-codes`),
  `privacy`, `notifications`, `moderation` (only shown if relevant),
  `history`, `account`
- `/admin` (admin console), `/moderator` (moderator review)
- `/rss.xml`; `/api/v1/posts` (see `API.md`)
- `/people` people to follow: common interests, mutual network, trending creators, new joiners
- `/guide` tips for growing a profile, a community, and staying secure
- `/docs` public API reference; `/help` frequently asked questions
- `/about`, `/about/developer`, `/privacy`, `/terms`,
  `/community-guidelines`, `/accessibility`, `/contact`

## ⚙️ Operations

CI, staging, backups/restore verification, upload virus scanning, and
error alerting are covered in [`DEPLOYMENT.md`](./DEPLOYMENT.md).

## 🔌 Public API

`/api/v1/posts` and the RSS feeds are documented in [`API.md`](./API.md).

## 🛣️ Roadmap

`todo.txt` lists what has been built and what is planned next.

## 📮 Contact

For product feedback, bug reports, accessibility concerns, or security questions, email [developerpuneet2010@gmail.com](mailto:developerpuneet2010@gmail.com). Do not include passwords, recovery codes, OAuth tokens, or other secrets in support messages.
