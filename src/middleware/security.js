const rateLimit = require('express-rate-limit');
const { csrfSync } = require('csrf-sync');

const { csrfSynchronisedProtection, generateToken } = csrfSync({
  getTokenFromRequest: (req) => req.headers['x-csrf-token'] || req.body?._csrf
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: 'Too many authentication attempts. Try again in a few minutes.'
});

// Creating an account takes several requests in a row (form, code, maybe a resend), and many
// visitors share one address (mobile carriers, colleges, offices), so the sign-up steps get a
// roomier limit of their own instead of sharing the 10-per-15-minutes budget used for passwords.
const signupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 40,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: 'Too many sign-up attempts from this connection. Try again in a few minutes.'
});

// Public partnership requests: a handful per hour per address is plenty for a real organization.
const partnershipLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 6,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: 'Too many partnership requests from this connection. Please try again later.'
});

// Mail-bombing guard: at most 5 verification/reset emails per hour for one address, however many
// IPs ask. Keyed on the email only, so it needs no IP handling.
const emailLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => `email:${typeof req.body?.email === 'string' ? req.body.email.toLowerCase().trim().slice(0, 254) : 'none'}`,
  validate: { keyGeneratorIpFallback: false },
  handler: (req, res) => {
    req.session.flash = { type: 'error', message: 'Too many emails requested for that address. Please wait an hour and try again.' };
    res.redirect(req.get('referer') ? new URL(req.get('referer'), 'http://x').pathname : '/auth/login');
  }
});

const interactionLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: 'You are moving too quickly. Try again shortly.'
});

// Chats poll for new messages every few seconds; this keeps a runaway tab (or a
// script) from hammering a small free-tier server.
const pollLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 150,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { messages: [], error: 'Slow down a little.' }
});

const messageSearchLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { ok: false, error: 'Message search is busy right now. Try again shortly.', results: [] }
});

const gifLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 40,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { results: [], next: null, error: 'GIF search is busy right now. Try again in a moment.' }
});

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many API requests. Try again shortly.' }
});

// Translation hits a paid/metered external API, so it gets its own tighter
// limit rather than sharing interactionLimiter's generous 60/min.
const translateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many translation requests. Try again shortly.' }
});

function csrfProtection(req, res, next) {
  if (req.is('multipart/form-data')) return next();
  // One-click unsubscribe (RFC 8058) is a POST from a mail client with no session
  // and no CSRF token; the signed link itself is the credential.
  if (/^\/unsubscribe\/(reminders|welcome|events)\/[a-f0-9]{24}\/[a-f0-9]{32}$/.test(req.path)) return next();
  return csrfSynchronisedProtection(req, res, next);
}

module.exports = { emailLimiter, csrfSynchronisedProtection, csrfProtection, generateToken, authLimiter, signupLimiter, partnershipLimiter, interactionLimiter, apiLimiter, pollLimiter, messageSearchLimiter, gifLimiter, translateLimiter };
