'use strict';

/**
 * @module server
 * @description HTTP server entry point for the AI Voice Interview System.
 *
 * Responsibilities:
 *   1. Import the fully-configured Express app from ./app.
 *   2. Read the PORT from environment variables (defaults to 3000).
 *   3. Start listening for incoming connections.
 *   4. Register global handlers for unhandled promise rejections and
 *      uncaught exceptions to ensure the process exits gracefully
 *      (preventing zombie processes).
 */

const app = require('./app');
const logger = require('./utils/logger');

// ─── Configuration ──────────────────────────────────────────────────────────────

/** @type {number} Port the HTTP server binds to. */
const PORT = parseInt(process.env.PORT, 10) || 3000;

// ─── Start Listening ────────────────────────────────────────────────────────────

const server = app.listen(PORT, () => {
  logger.info(`AI Voice Interview System API server running on port ${PORT}`, {
    port: PORT,
    environment: process.env.NODE_ENV || 'development',
    pid: process.pid,
  });
});

// ─── Graceful Shutdown Handlers ─────────────────────────────────────────────────

/**
 * Handle unhandled promise rejections.
 * Logs the error and shuts down the process after closing existing connections.
 */
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Promise Rejection – shutting down', {
    reason: reason instanceof Error ? reason.message : reason,
    stack: reason instanceof Error ? reason.stack : undefined,
  });

  // Close the server gracefully, then exit
  server.close(() => {
    process.exit(1);
  });
});

/**
 * Handle uncaught exceptions.
 * Logs the error and exits immediately – the process manager (e.g. PM2, Docker)
 * is expected to restart the process.
 */
process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception – shutting down', {
    message: error.message,
    stack: error.stack,
  });

  // Close the server gracefully, then exit
  server.close(() => {
    process.exit(1);
  });
});

/**
 * Handle SIGTERM (e.g. from Docker / Kubernetes / systemd).
 */
process.on('SIGTERM', () => {
  logger.info('SIGTERM received – shutting down gracefully');
  server.close(() => {
    logger.info('Server closed');
    process.exit(0);
  });
});

module.exports = server;
