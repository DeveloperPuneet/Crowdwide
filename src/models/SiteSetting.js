const mongoose = require('mongoose');

const wavesRewardRangeSchema = new mongoose.Schema({
  minimum: { type: Number, min: 0, max: 10000, default: 1 },
  maximum: { type: Number, min: 0, max: 10000, default: 3 }
}, { _id: false });

const brandAmbassadorSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 100 },
  role: { type: String, trim: true, maxlength: 100, default: '' },
  bio: { type: String, trim: true, maxlength: 2000, default: '' },
  photoUrl: { type: String, trim: true, maxlength: 500, default: '' },
  isVisible: { type: Boolean, default: false },
  displayOrder: { type: Number, default: 100 }
}, { timestamps: true });

const cosmeticTermPricingSchema = new mongoose.Schema({
  pfp: {
    m1: { type: Number, default: 100, min: 1, max: 1000000 },
    m3: { type: Number, default: 270, min: 1, max: 1000000 },
    m6: { type: Number, default: 480, min: 1, max: 1000000 },
    m8: { type: Number, default: 600, min: 1, max: 1000000 },
    m12: { type: Number, default: 840, min: 1, max: 1000000 }
  },
  banner: {
    m1: { type: Number, default: 200, min: 1, max: 1000000 },
    m3: { type: Number, default: 540, min: 1, max: 1000000 },
    m6: { type: Number, default: 960, min: 1, max: 1000000 },
    m8: { type: Number, default: 1200, min: 1, max: 1000000 },
    m12: { type: Number, default: 1680, min: 1, max: 1000000 }
  },
  bundle: {
    m1: { type: Number, default: 190, min: 1, max: 1000000 },
    m3: { type: Number, default: 510, min: 1, max: 1000000 },
    m6: { type: Number, default: 900, min: 1, max: 1000000 },
    m8: { type: Number, default: 1120, min: 1, max: 1000000 },
    m12: { type: Number, default: 1560, min: 1, max: 1000000 }
  }
}, { _id: false });

// Singleton document (there is only ever one row) holding the site-wide
// controls the admin panel exposes: identity, registration, and a
// maintenance/announcement banner shown to everyone.
const siteSettingSchema = new mongoose.Schema({
  key: { type: String, default: 'singleton', unique: true },
  siteName: { type: String, trim: true, maxlength: 60, default: 'Crowdwide' },
  tagline: { type: String, trim: true, maxlength: 160, default: 'A fair chance at discovery.' },
  registrationOpen: { type: Boolean, default: true },
  maintenanceMode: { type: Boolean, default: false },
  maintenanceMessage: { type: String, trim: true, maxlength: 300, default: '' },
  announcement: { type: String, trim: true, maxlength: 300, default: '' },
  postApprovalDefault: { type: Boolean, default: false },
  // Adaptive hybrid feed: the external share moves gradually with real community activity.
  hybridExternalShare: { type: Number, default: 0, min: 0, max: 1 },
  hybridActivityScore: { type: Number, default: 0, min: 0, max: 1 },
  hybridCompositionUpdatedAt: { type: Date, default: null },
  // Content limits - configurable so the admin panel controls them instead
  // of them being buried as constants in controller code.
  postWordLimit: { type: Number, default: 60, min: 10, max: 2000 },
  articleWordLimit: { type: Number, default: 300, min: 50, max: 20000 },
  // Default length of a "Suspend" action when the admin does not pick a
  // custom end date for that user.
  suspensionDefaultDays: { type: Number, default: 365, min: 1, max: 3650 },
  // Once this many distinct moderators have looked at a post, it drops out
  // of everyone's moderation queue - no point re-showing something 5+
  // people already judged.
  // Master switch for the come-back reminders (email + push) sent to members who have been away.
  reengagementEnabled: { type: Boolean, default: true },
  // Master switch for the first-week welcome email series.
  welcomeEmailsEnabled: { type: Boolean, default: true },
  postReviewThreshold: { type: Number, default: 5, min: 1, max: 50 },
  wavesWelcomeBonus: { type: Number, default: 25, min: 0, max: 10000 },
  wavesPostReward: { type: wavesRewardRangeSchema, default: () => ({}) },
  wavesCommentReward: { type: wavesRewardRangeSchema, default: () => ({}) },
  wavesLikeReward: { type: wavesRewardRangeSchema, default: () => ({ minimum: 0.1, maximum: 1 }) },
  wavesReceivedCommentReward: { type: wavesRewardRangeSchema, default: () => ({ minimum: 0.1, maximum: 1 }) },
  wavesCommunityJoinReward: { type: wavesRewardRangeSchema, default: () => ({ minimum: 1, maximum: 2 }) },
  wavesCommunityCreateReward: { type: wavesRewardRangeSchema, default: () => ({ minimum: 2, maximum: 5 }) },
  wavesSurveyReward: { type: wavesRewardRangeSchema, default: () => ({ minimum: 2, maximum: 5 }) },
  wavesQuestCompletionReward: { type: wavesRewardRangeSchema, default: () => ({ minimum: 1, maximum: 5 }) },
  wavesDailyEarningLimit: { type: Number, default: 20, min: 0, max: 100000 },
  wavesMaxTransferAmount: { type: Number, default: 100, min: 0, max: 1000000 },
  wavesDailyTransferLimit: { type: Number, default: 500, min: 0, max: 10000000 },
  adFreeEnabled: { type: Boolean, default: true },
  adFreePrice1Month: { type: Number, default: 100, min: 1, max: 1000000 },
  adFreePrice4Months: { type: Number, default: 360, min: 1, max: 1000000 },
  adFreePrice12Months: { type: Number, default: 1000, min: 1, max: 1000000 },
  communityPromotionEnabled: { type: Boolean, default: true },
  communityPromotionWavesCost: { type: Number, default: 50, min: 1, max: 10000 },
  communityPromotionDurationHours: { type: Number, default: 48, min: 1, max: 168 },
  brandAmbassadors: { type: [brandAmbassadorSchema], default: [] },
  cosmeticPricing: { type: cosmeticTermPricingSchema, default: () => ({}) },
  // Optional per-decoration overrides; legacy category prices remain the fallback.
  cosmeticItemPricing: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },

  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
}, { timestamps: true });

siteSettingSchema.statics.getSingleton = async function () {
  // Read first: the upsert below is a write, and this runs on many ordinary page views.
  const existing = await this.findOne({ key: 'singleton' });
  if (existing) return existing;
  return this.findOneAndUpdate(
    { key: 'singleton' },
    { $setOnInsert: { key: 'singleton' } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
};

module.exports = mongoose.model('SiteSetting', siteSettingSchema);
