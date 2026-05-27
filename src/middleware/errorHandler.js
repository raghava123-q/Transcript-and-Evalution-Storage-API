'use strict';

/**
 * @module middleware/errorHandler
 * @description Global error-handling middleware for Express.
 *              Catches any error propagated via next(err), logs it through
 *              the application logger, and returns a consistent JSON error
 *              envelope to the client. Also exports a lightweight request
 *              logger middleware.
 */

const logger = require('../utils/logger');

/**
 * Express request logger middleware.
 * Logs the HTTP method, URL, and originating IP for every incoming request.
 *
 * @param {import('express').Request}  req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
const requestLogger = (req, res, next) => {
  const start = Date.now();

  // Log after the response finishes so we can capture status & duration
  res.on('finish', () => {
    logger.info('Request completed', {
      method: req.method,
      url: req.originalUrl,
      status: res.statusCode,
      durationMs: Date.now() - start,
      ip: req.ip,
    });
  });

  next();
};

/**
 * Global error handler – must be registered **after** all routes.
 *
 * @param {Error}  err
 * @param {import('express').Request}  req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} _next - Unused but required by Express signature.
 */
// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, _next) => {
  // Determine status code: prefer err.statusCode, fall back to 500
  const statusCode = err.statusCode || err.status || 500;

  logger.error('Unhandled error', {
    message: err.message,
    stack: err.stack,
    method: req.method,
    url: req.originalUrl,
  });

  const response = {
    success: false,
    statusCode,
    message: statusCode === 500 ? 'Internal Server Error' : err.message,
  };

  // In non-production environments, include the stack trace for debugging
  if (process.env.NODE_ENV !== 'production') {
    response.stack = err.stack;
  }

  return res.status(statusCode).json(response);
};

module.exports = { errorHandler, requestLogger };
