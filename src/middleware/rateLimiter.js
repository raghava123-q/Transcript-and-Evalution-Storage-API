'use strict';

/**
 * @module middleware/rateLimiter
 * @description Rate-limiting middleware powered by express-rate-limit.
 *              Exports two pre-configured limiters:
 *                • generalLimiter  – 100 requests per 15-minute window (general API use).
 *                • strictLimiter   – 20 requests per 15-minute window (sensitive operations).
 */

const rateLimit = require('express-rate-limit');

/**
 * General-purpose rate limiter.
 * Allows up to 100 requests per 15-minute sliding window per IP.
 */
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100,
  standardHeaders: true, // Return rate-limit info in RateLimit-* headers
  legacyHeaders: false,  // Disable X-RateLimit-* headers
  message: {
    success: false,
    statusCode: 429,
    message: 'Too many requests. Please try again later.',
  },
});

/**
 * Strict rate limiter for sensitive endpoints (e.g. session creation, finalisation).
 * Allows up to 20 requests per 15-minute sliding window per IP.
 */
const strictLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    statusCode: 429,
    message: 'Rate limit exceeded for this operation. Please slow down.',
  },
});

module.exports = { generalLimiter, strictLimiter };
