/**
 * Rate limits per client IP.
 *
 * NOTE: the default store is in-memory, so each server instance counts separately.
 * When you run more than one instance, plug in a shared store (e.g. `rate-limit-redis`)
 * via the `store` option below.
 */
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { config } from '#config/env.js';
import { ApiError } from '#utils/api-error.js';
import { verifyAccessToken } from '#utils/jwt.js';

const MINUTE = 60 * 1000;

function createLimiter({ windowMs, limit, message, skipSuccessfulRequests = false, keyGenerator }) {
  return rateLimit({
    windowMs,
    limit,
    skipSuccessfulRequests,
    ...(keyGenerator && { keyGenerator }),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => config.isTest,
    handler: (_req, _res, next) => next(ApiError.tooManyRequests(message, { code: 'RATE_LIMITED' })),
  });
}

/**
 * Signed-in requests count per person, everything else per IP. The whole office shares one
 * public IP, so counting signed-in staff per IP would lock everyone out at once.
 */
function userOrIpKey(req) {
  const [scheme, token] = (req.get('authorization') ?? '').split(' ');
  if (scheme === 'Bearer' && token) {
    try {
      return `user:${verifyAccessToken(token).sub}`;
    } catch {
      // Expired or invalid: fall through to the IP.
    }
  }
  return `ip:${ipKeyGenerator(req.ip)}`;
}

/** Applied to the whole API. */
export const apiLimiter = createLimiter({
  windowMs: 15 * MINUTE,
  limit: 1000,
  keyGenerator: userOrIpKey,
  message: 'Too many requests. Please slow down and try again shortly.',
});

/** The email typed in the form, so limits count per person (the whole office shares one IP). */
const emailKey = (prefix) => (req) =>
  `${prefix}:${String(req.body?.email ?? '')
    .trim()
    .toLowerCase()}`;

/**
 * Wrong passwords or codes: counted per email address, so one person's mistakes never lock out
 * the rest of the office (everyone there shares one public IP). Only failed tries count.
 */
export const loginLimiter = createLimiter({
  windowMs: 5 * MINUTE,
  limit: 10,
  skipSuccessfulRequests: true,
  keyGenerator: emailKey('login'),
  message:
    'Too many wrong tries for this account. Please wait 5 minutes, or use "Sign in with an email code".',
});

/** A roomy cap per network, so one machine can't guess passwords for every account. */
export const loginIpLimiter = createLimiter({
  windowMs: 15 * MINUTE,
  limit: 500,
  skipSuccessfulRequests: true,
  message: 'Too many failed sign-ins from this network. Please try again shortly.',
});

/**
 * Reset and change password: per email (reset forms) or per signed-in person (change password),
 * never per office IP, so the whole team can set their passwords at once.
 */
export const authLimiter = createLimiter({
  windowMs: 15 * MINUTE,
  limit: 20,
  keyGenerator: (req) => (req.body?.email ? emailKey('auth')(req) : userOrIpKey(req)),
  message: 'Too many attempts. Please try again in a few minutes.',
});

/** Emailed sign-in codes: per person (the office shares one IP), a handful per 15 minutes. */
export const codeLimiter = createLimiter({
  windowMs: 15 * MINUTE,
  limit: 5,
  message: 'Too many codes asked for. Please try again in 15 minutes.',
  keyGenerator: (req) => `user:${req.user.id}`,
});

/**
 * "Email me a sign-in code": counted per email address, because the office shares one IP and a
 * per-IP limit would lock everyone out. A roomier per-IP cap (below) stops one machine spraying.
 */
export const loginCodeEmailLimiter = createLimiter({
  windowMs: 15 * MINUTE,
  limit: 5,
  keyGenerator: (req) =>
    `login-code:${String(req.body?.email ?? '')
      .trim()
      .toLowerCase()}`,
  message: 'Too many codes asked for this email. Please try again in 15 minutes.',
});

export const loginCodeIpLimiter = createLimiter({
  windowMs: 60 * MINUTE,
  limit: 60,
  message: 'Too many sign-in codes asked for from this network. Please try again later.',
});

/** "Email me a password reset code": per email address (same reasoning as sign-in codes), plus a per-IP cap. */
export const resetCodeEmailLimiter = createLimiter({
  windowMs: 15 * MINUTE,
  limit: 5,
  keyGenerator: (req) =>
    `reset-code:${String(req.body?.email ?? '')
      .trim()
      .toLowerCase()}`,
  message: 'Too many reset codes asked for this email. Please try again in 15 minutes.',
});

export const resetCodeIpLimiter = createLimiter({
  windowMs: 60 * MINUTE,
  limit: 60,
  message: 'Too many password reset codes asked for from this network. Please try again later.',
});

/** Endpoints that send emails: keep low to prevent spamming someone's inbox. */
export const emailLimiter = createLimiter({
  windowMs: 60 * MINUTE,
  limit: 5,
  message: 'Too many email requests. Please try again in an hour.',
});

/**
 * Lead source webhooks that are checked with a shared key (Google Ads). Only refused calls
 * count, so real deliveries are never limited; guessing the key gets nowhere.
 */
export const webhookKeyLimiter = createLimiter({
  windowMs: 15 * MINUTE,
  limit: 30,
  skipSuccessfulRequests: true,
  message: 'Too many refused webhook calls. Try again later.',
});

/**
 * Website enquiry forms (called from visitors' browsers). Generous for a real visitor, but stops
 * one address flooding the CRM with fake enquiries.
 */
export const websiteLeadLimiter = createLimiter({
  windowMs: 15 * MINUTE,
  limit: 15,
  message: 'Too many enquiries from this device. Please try again later.',
});

/**
 * Shopping events from the brand websites (visitors' browsers). High, because many phones share one
 * address on mobile networks; an event that is refused is simply not counted.
 */
export const storefrontLimiter = createLimiter({
  windowMs: 15 * MINUTE,
  limit: 900,
  message: 'Too many events.',
});

/** Lead exports, counted per signed-in user (use after `authenticate`). */
export const exportLimiter = createLimiter({
  windowMs: 60 * MINUTE,
  limit: 5,
  keyGenerator: (req) => `user:${req.user.id}`,
  message: 'You can export at most 5 times an hour. Please try again later.',
});
