const mongoose = require('mongoose');

const certificateSchema = new mongoose.Schema({
  certificateNumber: { type: String, required: true, unique: true, index: true },
  verificationCode: { type: String, required: true, unique: true, index: true },
  recipientName: { type: String, required: true, trim: true, maxlength: 100 },
  recipientUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  roleTitle: { type: String, required: true, default: 'CrowdWide Brand Ambassador' },
  appointedAt: { type: Date, required: true },
  completedAt: { type: Date, required: true },
  issuedAt: { type: Date, default: Date.now, required: true },
  issuerName: { type: String, required: true, default: 'Puneet Kumar' },
  issuerTitle: { type: String, required: true, default: 'Founder, CrowdWide' },
  status: { type: String, enum: ['valid', 'revoked'], default: 'valid', index: true },
  issuedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  revokedAt: { type: Date, default: null },
  revocationReason: { type: String, trim: true, maxlength: 300, default: '' }
}, { timestamps: true });

const ambassadorTermSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  userName: { type: String, required: true, trim: true, maxlength: 100 },
  roleTitle: { type: String, trim: true, maxlength: 100, default: 'CrowdWide Brand Ambassador' },
  startedAt: { type: Date, required: true, default: Date.now },
  endedAt: { type: Date, default: null },
  status: { type: String, enum: ['active', 'completed', 'removed'], default: 'active', index: true },
  certificate: { type: mongoose.Schema.Types.ObjectId, ref: 'BrandAmbassadorCertificate', default: null }
}, { timestamps: true });

ambassadorTermSchema.index({ user: 1, status: 1 });
const AmbassadorTerm = mongoose.model('BrandAmbassadorTerm', ambassadorTermSchema);
const Certificate = mongoose.model('BrandAmbassadorCertificate', certificateSchema);
module.exports = { AmbassadorTerm, Certificate };
