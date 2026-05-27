'use strict';

/**
 * @module app
 * @description Express application setup for the AI Voice Interview System.
 *
 * This module is responsible for:
 *   1. Loading environment variables (dotenv).
 *   2. Initialising Express and applying global middleware:
 *      - helmet          → security headers
 *      - cors            → cross-origin requests
 *      - express.json    → JSON body parsing (10 MB limit)
 *      - morgan          → HTTP access logging
 *      - requestLogger   → structured request / response logging
 *   3. Applying rate limiters (general + strict).
 *   4. Mounting all API routes from routes/index.js.
 *   5. Registering a catch-all 404 handler for unknown routes.
 *   6. Registering the global error handler (must be last).
 *
 * The module exports the configured `app` instance so that server.js
 * (or test harnesses) can start listening independently.
 */

// Load environment variables as early as possible
require('dotenv').config();

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');

const routes = require('./routes/index');
const { errorHandler, requestLogger } = require('./middleware/errorHandler');
const { generalLimiter } = require('./middleware/rateLimiter');
const logger = require('./utils/logger');

// ─── Initialise Express ─────────────────────────────────────────────────────────

const app = express();

// ─── Security & Parsing Middleware ──────────────────────────────────────────────

/** Set various security-related HTTP headers. */
app.use(helmet());

/** Enable Cross-Origin Resource Sharing for all origins (tighten in production). */
app.use(cors());

/**
 * Parse incoming JSON request bodies.
 * The 10 MB limit accommodates large transcript payloads.
 */
app.use(express.json({ limit: '10mb' }));

/** URL-encoded body support (for form submissions, if any). */
app.use(express.urlencoded({ extended: true }));

/** HTTP access log in Apache combined format (stdout). */
app.use(morgan('combined'));

/** Structured per-request logging with duration tracking. */
app.use(requestLogger);

// ─── Rate Limiting ──────────────────────────────────────────────────────────────

/** Apply the general rate limiter to all routes. */
app.use(generalLimiter);

// ─── API Routes ─────────────────────────────────────────────────────────────────

/**
 * Mount all domain-specific routes.
 * @see module:routes/index
 */
app.use('/', routes);

// ─── 404 Catch-All ──────────────────────────────────────────────────────────────

/**
 * Catch-all handler for routes that do not match any defined endpoint.
 * Returns a JSON 404 response consistent with the error envelope format.
 */
app.use((req, res) => {
  logger.warn('Route not found', { method: req.method, url: req.originalUrl });

  return res.status(404).json({
    success: false,
    statusCode: 404,
    message: `Route ${req.method} ${req.originalUrl} not found`,
  });
});

// ─── Global Error Handler ───────────────────────────────────────────────────────

/**
 * Must be the last middleware registered so that it catches errors
 * thrown / forwarded by any preceding handler.
 */
app.use(errorHandler);

// ─── Export ─────────────────────────────────────────────────────────────────────

module.exports = app;
