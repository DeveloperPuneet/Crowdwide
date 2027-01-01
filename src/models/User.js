const mongoose = require('mongoose');

const linkSchema = new mongoose.Schema({
  label: { type: String, trim: true, maxlength: 40, required: true },
  url: { type: String, trim: true, maxlength: 300, required: true }
}, { _id: false });

const recoveryCodeSchema = new mongoose.Schema({
  codeHash: { type: String, required: true },
  usedAt: Date
}, { _id: false });

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  username: { type: String, lowercase: true, trim: true, minlength: 3, maxlength: 24, match: /^[a-z0-9_]+$/, unique: true, sparse: true },
  password: { type: String, required: true },
  // False for accounts created with Google/GitHub: they hold a random password
  // nobody knows until the person chooses one (via "Forgot password").
  passwordSet: { type: Boolean, default: true },
  // Linked "Continue with Google / GitHub" identities. `providerId` is the
  // provider's stable account id (never the email, which can change).
  socialLogins: [new mongoose.Schema({
    provider: { type: String, enum: ['google', 'github'], required: true },
    providerId: { type: String, required: true },
    email: { type: String, lowercase: true, trim: true },
    linkedAt: { type: Date, default: Date.now }
  }, { _id: false })],
  bio: {
    type: String,
    trim: true,
    maxlength: 2000,
    default: '',
    validate: {
      validator: (value) => !value || value.trim().split(/\s+/).length <= 40,
      message: 'Bio cannot exceed 40 words.'
    }
  },
  hashtags: [{ type: String, trim: true, lowercase: true }],
  links: { type: [linkSchema], validate: (value) => value.length <= 4 },
  profilePicture: { type: String, default: '' },
  bannerImage: { type: String, default: '' },
  profileViews: { type: Number, default: 0 },
  privacy: { type: String, enum: ['public', 'followers'], default: 'public' },
  inactivityLogoutDays: { type: Number, enum: [0, 7, 30, 90], default: 0 },
  notificationPreferences: {
    likes: { type: Boolean, default: true },
    comments: { type: Boolean, default: true },
    mentionsOnly: { type: Boolean, default: false },
    follows: { type: Boolean, default: true },
    messages: { type: Boolean, default: true },
    security: { type: Boolean, default: true },
    emailNewsletter: { type: Boolean, default: true },
    emailUnreadSummary: { type: Boolean, default: true },
    // "Come-back" reminders: a question to answer after a day away, a useful
    // discussion after three, and one win-back note later. Covers email and push.
    emailReminders: { type: Boolean, default: true },
    // Welcome emails in the first week and the "your post got its first reply" email.
    emailWelcome: { type: Boolean, default: true },
    // Announcements of Crowdwide events, written by the admins.
    emailEvents: { type: Boolean, default: true }
  },
  // First reply ever received on one of their posts (any age), and whether we emailed about it.
  firstReplyAt: Date,
  firstReplyEmailSentAt: Date,
  // First-week welcome series: stages already sent/skipped and when the last one went out.
  welcome: {
    sent: [{ type: String }],
    lastSentAt: Date
  },
  // Posting streak (consecutive days with a post or comment, on the member's own
  // clock) and the badges earned so far.
  streak: {
    current: { type: Number, default: 0 },
    longest: { type: Number, default: 0 },
    lastDay: { type: String, default: '' },
    saverSentDay: { type: String, default: '' }
  },
  badges: [new mongoose.Schema({
    key: { type: String, required: true },
    earnedAt: { type: Date, default: Date.now }
  }, { _id: false })],
  // Last time this member actually used the site (touched by requireAuth at
  // most every 5 minutes, and at sign-in). Drives the re-engagement reminders.
  lastActiveAt: { type: Date, index: true },
  // Bookkeeping for the re-engagement reminders. `sent` lists the stages already
  // sent in the current inactivity spell; a visit after `lastSentAt` starts a new spell.
  reengagement: {
    sent: [{ type: String }],
    lastSentAt: Date,
    sentPosts: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Post' }]
  },
  // IANA zone (e.g. "Asia/Kolkata") reported by the member's browser; the weekly
  // newsletter is delivered at 10:30 on this clock. Empty = use the server default.
  timezone: { type: String, trim: true, maxlength: 64, default: '' },
  theme: { type: String, enum: ['default', 'light', 'dark', 'violet', 'pink'], default: 'default' },
  newsletterSentPosts: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Post' }],
  newsletterSentExternalItems: [{ type: mongoose.Schema.Types.ObjectId, ref: 'ExternalFeedItem' }],
  newsletterLastSentAt: Date,
  unreadSummarySentAt: Date,
  // Push is opt-in and off by default -- a user only gets an entry here
  // (and pushNotificationsEnabled flips to true) after they explicitly
  // click "Enable" in Settings and their browser grants permission.
  pushNotificationsEnabled: { type: Boolean, default: false },
  pushSubscriptions: [{
    endpoint: { type: String, required: true },
    keys: {
      p256dh: { type: String, required: true },
      auth: { type: String, required: true }
    },
    createdAt: { type: Date, default: Date.now }
  }],
  bookmarks: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Post' }],
  followedTopics: [{ type: String, trim: true, lowercase: true }],
  followedDiscussions: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Post' }],
  mutedDiscussions: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Post' }],
  hiddenPosts: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Post' }],
  postCollections: [new mongoose.Schema({
    name: { type: String, required: true, trim: true, maxlength: 40 },
    postIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Post' }],
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now }
  })],
  blockedUsers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  mutedUsers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  // Message requests: a DM from someone the recipient has never messaged
  // shows in a separate requests inbox instead of the ordinary one, until the
  // recipient accepts (or declines) it. Replying to someone auto-accepts
  // them, so these lists only need to track the explicit decisions.
  acceptedDmFrom: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  declinedDmFrom: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  dmContacts: [new mongoose.Schema({
    person: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    lastMessagedAt: { type: Date, default: Date.now }
  }, { _id: false })],
  twoFactorEnabled: { type: Boolean, default: false },
  twoFactorSecret: String,
  twoFactorPromptDismissedAt: Date,
  recoveryCodes: [recoveryCodeSchema],
  role: { type: String, enum: ['user', 'moderator', 'admin'], default: 'user', index: true },
  moderatorId: { type: String, unique: true, sparse: true, index: true },
  loginAttempts: { type: Number, default: 0 },
  loginLockedUntil: Date,
  // Admin-imposed suspension, kept separate from loginLockedUntil (which is
  // only ever a self-clearing failed-password lockout) so that a handful of
  // wrong password guesses against a suspended account can never shorten
  // or clear a moderator's suspension.
  suspendedUntil: Date,
  suspensionReason: { type: String, trim: true, maxlength: 500, default: '' },
  // A moderator-imposed temporary block on creating new posts/comments -
  // shorter and less severe than a suspension, and distinct from
  // `mutedUsers` below (which is a personal "hide this person's content
  // from me" preference, not a moderation action).
  postingRestrictedUntil: Date,
  postingRestrictionReason: { type: String, trim: true, maxlength: 500, default: '' },
  // Most-recent-first, capped at 20 by the $slice in webController.search.
  searchHistory: [{
    query: { type: String, trim: true, maxlength: 200 },
    searchedAt: { type: Date, default: Date.now }
  }],
  // Lightweight post-open log used only to personalize the feed (what this
  // person actually stops to read, not just what they like/comment on).
  // Most-recent-first, capped at 60 by the $slice in interactionController.
  recentViews: [{
    post: { type: mongoose.Schema.Types.ObjectId, ref: 'Post' },
    viewedAt: { type: Date, default: Date.now }
  }],
  // Bounded positive feedback used to personalize the feed. Unlike likes,
  // bookmarks and reactions, these entries retain when the interaction happened.
  interestInteractions: [{
    post: { type: mongoose.Schema.Types.ObjectId, ref: 'Post', required: true },
    type: { type: String, enum: ['like', 'reaction', 'comment', 'save', 'open', 'pollVote'], required: true },
    occurredAt: { type: Date, default: Date.now },
    explorationType: { type: String, enum: ['related', 'adjacent', 'creator'] }
  }],
  // Feed-served exploration posts are remembered separately from opens so a
  // refresh cannot keep selecting the same exploration item.
  explorationHistory: [{
    post: { type: mongoose.Schema.Types.ObjectId, ref: 'Post', required: true },
    type: { type: String, enum: ['related', 'adjacent', 'creator'], required: true },
    servedAt: { type: Date, default: Date.now }
  }],
  warnings: [{
    reason: { type: String, trim: true, maxlength: 500 },
    issuedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    createdAt: { type: Date, default: Date.now }
  }],
  twoFactorAttempts: { type: Number, default: 0 },
  twoFactorLockedUntil: Date,
  isVerified: { type: Boolean, default: false },
  // Bot accounts never sign in.
  isBot: { type: Boolean, default: false },
  following: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  // People who asked to follow this (private) profile and are waiting for approval.
  followRequests: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  joinedCommunities: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Community' }],
  // Cosmetics are account-owned inventory; only catalogue IDs are stored, never client-provided effect markup.
  ownedCosmetics: [{ cosmeticId: { type: String, required: true }, acquiredAt: { type: Date, default: Date.now }, expiresAt: { type: Date, default: null }, durationMonths: { type: Number, default: 0 }, purchaseRef: { type: String, default: '' }, source: { type: String, enum: ['purchase', 'gift'], default: 'purchase' }, giftedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null } }],
  equippedAvatarCosmetic: { type: String, default: '' },
  equippedAvatarCosmeticExpiresAt: { type: Date, default: null },
  equippedBannerCosmetic: { type: String, default: '' },
  equippedBannerCosmeticExpiresAt: { type: Date, default: null },
  wavesBalance: { type: Number, default: 0, min: 0 },
  adFreeUntil: { type: Date, default: null },
  wavesTotalEarned: { type: Number, default: 0, min: 0 },
  wavesTotalSpent: { type: Number, default: 0, min: 0 },
  wavesSuspendedUntil: Date,
  wavesSuspensionReason: { type: String, trim: true, maxlength: 500, default: '' },
  verificationCode: String,
  verificationExpires: Date,
  // Wrong guesses against the current code; after 5 the code is thrown away and a new one must be requested.
  verificationAttempts: { type: Number, default: 0 },
  // One-click verification link sent in the reminder emails (only a hash is stored).
  verificationLinkHash: String,
  verificationLinkExpires: Date,
  // Reminder emails sent to someone who signed up but never verified.
  verificationReminders: {
    sent: [{ type: String }],
    lastSentAt: Date
  },
  // "Finish setting up" nudges: when the last one went out, which items it was about, and items the member dismissed.
  setupNudge: {
    lastAt: Date,
    sent: [new mongoose.Schema({ key: String, at: Date }, { _id: false })]
  },
  setupDismissed: [{ type: String }],
  setupCardDismissedAt: Date,
  resetToken: String,
  resetExpires: Date,
  dataDownloadRequestedAt: Date,
  // First-time onboarding (interests, people, communities). A user with neither
  // field set - every existing account too - is shown it once.
  onboardingCompletedAt: Date,
  onboardingSkippedAt: Date,
  firstPostPublishedAt: Date
}, { timestamps: true });

// Feed ranking counts followers ("who follows this author") from this field.
userSchema.index({ following: 1 });
userSchema.index({ isVerified: 1, createdAt: -1 });
userSchema.index({ isVerified: 1, privacy: 1, wavesBalance: -1 });
userSchema.index({ 'socialLogins.provider': 1, 'socialLogins.providerId': 1 });

module.exports = mongoose.model('User', userSchema);
