const { Storage } = require('@google-cloud/storage');
const sharp = require('sharp');

const storage = process.env.GCS_BUCKET ? new Storage({ projectId: process.env.GCS_PROJECT_ID || undefined }) : null;
const bucket = storage ? storage.bucket(process.env.GCS_BUCKET) : null;

function cdnUrl(key) {
  const base = process.env.MEDIA_CDN_URL || (process.env.GCS_BUCKET ? `https://storage.googleapis.com/${process.env.GCS_BUCKET}` : '/uploads');
  return `${base.replace(/\/$/, '')}/${key}`;
}

async function createSignedUpload({ userId, kind, contentType }) {
  if (!bucket) return { configured: false };
  const extension = contentType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'bin';
  const key = `media/${userId}/${Date.now()}-${Math.random().toString(36).slice(2)}.${extension}`;
  const [url] = await bucket.file(key).getSignedUrl({ version: 'v4', action: 'write', expires: Date.now() + 15 * 60 * 1000, contentType });
  return { configured: true, url, key, publicUrl: cdnUrl(key), expiresIn: 900 };
}

async function createImageThumbnail(buffer) {
  // rotate() with no arguments applies the EXIF orientation. The WebP output
  // has no EXIF, so without it phone photos taken in portrait showed up
  // sideways in the feed.
  return sharp(buffer).rotate().resize(640, 640, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
}

// Display dimensions (after EXIF rotation) so the feed can reserve the right
// aspect ratio before the image has loaded. Returns null if unreadable.
async function getImageSize(buffer) {
  try {
    const { width, height, orientation } = await sharp(buffer).metadata();
    if (!width || !height) return null;
    return orientation >= 5 ? { width: height, height: width } : { width, height };
  } catch (error) {
    return null;
  }
}

// Profile pictures, banners and group/community art are shown small, so there is
// no reason to store or send a multi-megabyte camera original.
const PICTURE_LIMITS = {
  'profile-picture': 384, 'community-avatar': 384, 'group-picture': 384, 'partner-logo': 480,
  'profile-banner': 1600, 'community-banner': 1600
};

async function shrinkPicture(buffer, kind) {
  const max = PICTURE_LIMITS[kind];
  if (!max) return null;
  try {
    const out = await sharp(buffer, { animated: true }).rotate().resize({ width: max, height: max, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
    return out.length < buffer.length ? out : null;
  } catch (error) {
    return null; // unreadable here: keep the original
  }
}

module.exports = { shrinkPicture, PICTURE_LIMITS, createSignedUpload, createImageThumbnail, getImageSize, cdnUrl, isConfigured: () => Boolean(bucket) };
