const multer = require('multer');
const { scanRequestFiles } = require('../services/virusScan');
const logger = require('../services/logger');
const storage = multer.memoryStorage();

const mediaLimits = {
  image: 1.5 * 1024 * 1024,
  video: 4 * 1024 * 1024,
  audio: 2 * 1024 * 1024
};
const PROFILE_PICTURE_LIMIT = 1.5 * 1024 * 1024;
const PROFILE_BANNER_LIMIT = 1.5 * 1024 * 1024;
const COMMUNITY_AVATAR_LIMIT = 1.5 * 1024 * 1024;
const COMMUNITY_BANNER_LIMIT = 2 * 1024 * 1024;
const REPORT_EVIDENCE_LIMIT = 2 * 1024 * 1024;
const GROUP_AVATAR_LIMIT = 1.5 * 1024 * 1024;
const BRAND_AMBASSADOR_PHOTO_LIMIT = 2 * 1024 * 1024;
const CHAT_ATTACHMENT_LIMIT = 3 * 1024 * 1024;

function classify(file) {
  if (file.mimetype.startsWith('image/')) return 'image';
  if (file.mimetype.startsWith('video/')) return 'video';
  if (file.mimetype.startsWith('audio/')) return 'audio';
  return null;
}

const postUpload = multer({
  storage,
  limits: { fileSize: 4 * 1024 * 1024, files: 2 },
  fileFilter: (req, file, callback) => callback(null, Boolean(classify(file)))
}).array('media', 2);

// Profile picture + profile banner can be submitted together from Settings.
const profileUpload = multer({
  storage,
  limits: { fileSize: PROFILE_BANNER_LIMIT + 1, files: 2 },
  fileFilter: (req, file, callback) => callback(null, file.mimetype.startsWith('image/'))
}).fields([{ name: 'profilePicture', maxCount: 1 }, { name: 'bannerImage', maxCount: 1 }]);

// Community avatar (pfp) + banner, submitted together from community management.
const communityUpload = multer({
  storage,
  limits: { fileSize: COMMUNITY_BANNER_LIMIT + 1, files: 2 },
  fileFilter: (req, file, callback) => callback(null, file.mimetype.startsWith('image/'))
}).fields([{ name: 'avatarImage', maxCount: 1 }, { name: 'bannerImage', maxCount: 1 }]);

// Optional single evidence screenshot attached to a report.
const reportUpload = multer({
  storage,
  limits: { fileSize: REPORT_EVIDENCE_LIMIT + 1, files: 1 },
  fileFilter: (req, file, callback) => callback(null, file.mimetype.startsWith('image/'))
}).single('evidence');

// Group chat picture (one image), set from the group's info page.
const groupUpload = multer({
  storage,
  limits: { fileSize: GROUP_AVATAR_LIMIT + 1, files: 1 },
  fileFilter: (req, file, callback) => callback(null, file.mimetype.startsWith('image/'))
}).single('avatar');

// Partner logos are added by admins only. PNG, JPEG and WebP only (no SVG: it can carry script).
const PARTNER_LOGO_LIMIT = 1024 * 1024;
const partnerLogoUpload = multer({
  storage,
  limits: { fileSize: PARTNER_LOGO_LIMIT + 1, files: 1 },
  fileFilter: (req, file, callback) => callback(null, ['image/png', 'image/jpeg', 'image/webp'].includes(file.mimetype))
}).single('logo');

const brandAmbassadorPhotoUpload = multer({
  storage,
  limits: { fileSize: BRAND_AMBASSADOR_PHOTO_LIMIT + 1, files: 1 },
  fileFilter: (req, file, callback) => callback(null, ['image/png', 'image/jpeg', 'image/webp'].includes(file.mimetype))
}).single('photo');

async function validateBrandAmbassadorPhoto(req, res, next) {
  const back = '/admin#brand-ambassadors';
  if (!req.file) return next();
  if (req.file.size > BRAND_AMBASSADOR_PHOTO_LIMIT) {
    req.session.flash = { type: 'error', message: 'Ambassador photos must be 2MB or smaller.' };
    return res.redirect(back);
  }
  try {
    const { getImageSize } = require('../services/storage');
    if (!await getImageSize(req.file.buffer)) {
      req.session.flash = { type: 'error', message: 'Choose a valid PNG, JPEG or WebP photo.' };
      return res.redirect(back);
    }
    return next();
  } catch (error) {
    logger.error('Brand ambassador photo validation failed', error);
    req.session.flash = { type: 'error', message: 'The ambassador photo could not be validated.' };
    return res.redirect(back);
  }
}

async function validatePartnerLogo(req, res, next) {
  const back = '/admin#partners';
  if (!req.file) return next();
  if (req.file.size > PARTNER_LOGO_LIMIT) {
    req.session.flash = { type: 'error', message: 'Partner logos must be 1MB or smaller.' };
    return res.redirect(back);
  }
  try {
    const { getImageSize } = require('../services/storage');
    if (!await getImageSize(req.file.buffer)) {
      req.session.flash = { type: 'error', message: 'Choose a valid PNG, JPEG or WebP logo.' };
      return res.redirect(back);
    }
    req.file.mediaKind = 'image';
    return next();
  } catch (error) {
    logger.error('Partner logo validation failed', error);
    req.session.flash = { type: 'error', message: 'The partner logo could not be validated.' };
    return res.redirect(back);
  }
}

const chatAttachmentUpload = multer({
  storage,
  limits: { fileSize: CHAT_ATTACHMENT_LIMIT, files: 1 }
}).single('attachment');

function detectChatAttachmentType(buffer, declaredType) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) && declaredType === 'image/jpeg') return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && declaredType === 'image/png') return 'image/png';
  if (['GIF87a', 'GIF89a'].includes(buffer.subarray(0, 6).toString('ascii')) && declaredType === 'image/gif') return 'image/gif';
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP' && declaredType === 'image/webp') return 'image/webp';
  if (declaredType === 'video/mp4' && buffer.subarray(4, 8).toString('ascii') === 'ftyp') return 'video/mp4';
  if (declaredType === 'video/webm' && buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return 'video/webm';
  if (declaredType === 'video/quicktime' && buffer.subarray(4, 8).toString('ascii') === 'ftyp') return 'video/quicktime';
  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-' && declaredType === 'application/pdf') return 'application/pdf';
  if (declaredType === 'text/plain' && !buffer.includes(0)) {
    try { new TextDecoder('utf-8', { fatal: true }).decode(buffer); return 'text/plain'; } catch (error) { return null; }
  }
  return null;
}

function validateChatAttachment(req, res, next) {
  if (!req.file) return next();
  const contentType = detectChatAttachmentType(req.file.buffer, req.file.mimetype);
  if (req.file.size >= CHAT_ATTACHMENT_LIMIT || !contentType) {
    req.session.flash = { type: 'error', message: 'Choose a supported image, PDF, or text file smaller than 3 MB.' };
    return res.redirect(req.get('referer') || '/messages');
  }
  req.file.safeContentType = contentType;
  req.file.safeFilename = String(req.file.originalname || 'attachment').replace(/[\\/\r\n"\0]/g, '_').slice(0, 180) || 'attachment';
  next();
}

function validateGroupUpload(req, res, next) {
  if (req.file && req.file.size >= GROUP_AVATAR_LIMIT) {
    req.session.flash = { type: 'error', message: 'Group pictures must be smaller than 1.5MB.' };
    return res.redirect(req.get('referer') || '/groups');
  }
  next();
}

function validatePostUpload(req, res, next) {
  if (!req.files?.length) return next();
  for (const file of req.files) {
    const kind = classify(file);
    if (file.size >= mediaLimits[kind]) {
      req.session.flash = { type: 'error', message: `${kind} files must be smaller than ${kind === 'image' ? '1.5MB' : kind === 'video' ? '4MB' : '2MB'}.` };
      return res.redirect(req.get('referer') || req.uploadReturnTo || '/dashboard');
    }
    file.mediaKind = kind;
  }
  next();
}

function validateProfileUpload(req, res, next) {
  const picture = req.files?.profilePicture?.[0];
  const banner = req.files?.bannerImage?.[0];
  if (picture && picture.size >= PROFILE_PICTURE_LIMIT) {
    req.session.flash = { type: 'error', message: 'Profile pictures must be smaller than 1.5MB.' };
    return res.redirect('/settings/profile');
  }
  if (banner && banner.size >= PROFILE_BANNER_LIMIT) {
    req.session.flash = { type: 'error', message: 'Profile banners must be smaller than 1.5MB.' };
    return res.redirect('/settings/profile');
  }
  next();
}

function validateCommunityUpload(req, res, next) {
  const avatar = req.files?.avatarImage?.[0];
  const banner = req.files?.bannerImage?.[0];
  if (avatar && avatar.size >= COMMUNITY_AVATAR_LIMIT) {
    req.session.flash = { type: 'error', message: 'Community profile pictures must be smaller than 1.5MB.' };
    return res.redirect('back');
  }
  if (banner && banner.size >= COMMUNITY_BANNER_LIMIT) {
    req.session.flash = { type: 'error', message: 'Community banners must be smaller than 2MB.' };
    return res.redirect('back');
  }
  next();
}

function validateReportUpload(req, res, next) {
  if (req.file && req.file.size >= REPORT_EVIDENCE_LIMIT) {
    req.session.flash = { type: 'error', message: 'Evidence screenshots must be smaller than 2MB.' };
    return res.redirect(req.get('referer') || '/dashboard');
  }
  next();
}

// Event banners, mail banners and the event video (admin only).
const EVENT_IMAGE_LIMIT = 2 * 1024 * 1024;
const EVENT_VIDEO_LIMIT = (Number(process.env.EVENT_VIDEO_MAX_MB) || 20) * 1024 * 1024;
const EVENT_IMAGE_SLOTS = ['wide', 'tablet', 'mobile', 'feed', 'mailTop', 'mailBottom'];
const eventUpload = multer({
  storage,
  limits: { fileSize: Math.max(EVENT_VIDEO_LIMIT, EVENT_IMAGE_LIMIT) + 1, files: 7, fields: 60 }
}).fields([...EVENT_IMAGE_SLOTS, 'video'].map((name) => ({ name, maxCount: 1 })));

// The real file contents decide the type, not the name or what the browser claims.
function detectEventFile(buffer, slot) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (slot === 'video') {
    if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') return 'video/mp4';
    return buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) ? 'video/webm' : null;
  }
  return ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].find((type) => detectChatAttachmentType(buffer, type)) || null;
}

function validateEventUpload(req, res, next) {
  for (const [slot, [file]] of Object.entries(req.files || {})) {
    const limit = slot === 'video' ? EVENT_VIDEO_LIMIT : EVENT_IMAGE_LIMIT;
    const type = detectEventFile(file.buffer, slot);
    if (file.size > limit || !type) {
      req.session.flash = { type: 'error', message: slot === 'video' ? `The video must be MP4 or WebM, up to ${Math.round(EVENT_VIDEO_LIMIT / 1048576)}MB.` : 'Banners must be JPEG, PNG, WebP or GIF, up to 2MB each.' };
      return res.redirect('/admin#events');
    }
    file.safeContentType = type;
  }
  next();
}

async function scanUploadsForViruses(req, res, next) {
  try {
    const infectedFilename = await scanRequestFiles(req);
    if (infectedFilename) {
      req.session.flash = { type: 'error', message: `"${infectedFilename}" was flagged by virus scanning and was not uploaded.` };
      return res.redirect(req.get('referer') || '/dashboard');
    }
    next();
  } catch (error) {
    logger.error('Virus scan could not be completed', error);
    if (process.env.CLAMAV_FAIL_OPEN === 'true') return next();
    req.session.flash = { type: 'error', message: 'Uploads are temporarily unavailable because security scanning could not be completed.' };
    res.redirect(req.get('referer') || '/dashboard');
  }
}

function handleUploadError(error, req, res, next) {
  if (!error) return next();
  req.session.flash = { type: 'error', message: error.code === 'LIMIT_FILE_SIZE' ? 'That file is larger than the allowed limit.' : 'We could not process that upload.' };
  if (req.path.startsWith('/groups')) return res.redirect(req.get('referer') || '/groups');
  if (req.path.startsWith('/messages')) return res.redirect(req.get('referer') || '/messages');
  if (req.path.startsWith('/settings')) return res.redirect('/settings/profile');
  if (req.path.startsWith('/admin/events')) return res.redirect('/admin#events');
  if (req.path.startsWith('/admin/partners')) return res.redirect('/admin#partners');
  if (req.path.startsWith('/admin/brand-ambassadors')) return res.redirect('/admin#brand-ambassadors');
  if (req.path.includes('/manage') || req.path.includes('/report')) return res.redirect(req.get('referer') || '/dashboard');
  res.redirect('/dashboard');
}

module.exports = { eventUpload, validateEventUpload, detectEventFile, partnerLogoUpload, validatePartnerLogo, brandAmbassadorPhotoUpload, validateBrandAmbassadorPhoto, postUpload, profileUpload, communityUpload, reportUpload, groupUpload, chatAttachmentUpload, validateChatAttachment, detectChatAttachmentType, validateGroupUpload, validatePostUpload, validateProfileUpload, validateCommunityUpload, validateReportUpload, scanUploadsForViruses, handleUploadError };
