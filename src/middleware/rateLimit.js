const rateLimit = require('express-rate-limit');
const AppError = require('../utils/AppError');

function jsonLimitResponse(res, message) {
  const error = { status: 429, message, code: 'RATE_LIMITED' };
  res.status(429).json({ error });
}

function createLimiter({ windowMs, limit, message, keyGenerator }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    ...(keyGenerator ? { keyGenerator } : {}),
    handler: (_req, res) => jsonLimitResponse(res, message),
  });
}

// Global safety net, far above normal API use (including concurrency tests).
const globalLimiter = createLimiter({
  windowMs: 60 * 1000,
  limit: 10000,
  message: 'Too many requests. Try again shortly',
});

// Registration/login are more sensitive; keyed by IP by default.
const limitSignIns = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  message: 'Too many sign-in attempts. Try again later',
});

// Password guessing guard: account + IP is hashed by the default key generator
// (rate-limit keys include the request IP); this limiter adds a tighter cap.
const limitGuesses = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  message: 'Too many login attempts. Try again later',
});

const limitQuestions = createLimiter({
  windowMs: 60 * 1000,
  limit: 60,
  message: 'Too many support questions. Try again in a minute',
});

module.exports = { globalLimiter, limitSignIns, limitGuesses, limitQuestions, createLimiter };
