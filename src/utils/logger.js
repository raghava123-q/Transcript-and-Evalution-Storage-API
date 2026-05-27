'use strict';

/**
 * @fileoverview Structured logging utility for the AI Voice Interview System.
 * Provides context-aware, level-based logging with environment-specific formatting:
 * - Development: Color-coded, human-readable console output
 * - Production: JSON-structured logs for log aggregation services
 *
 * @module utils/logger
 * @example
 *   const { logger } = require('./utils/logger');
 *   logger.info('Session started', { sessionId: 'abc-123', operation: 'createSession' });
 *   logger.error('Database failure', { error: err, sessionId: 'abc-123' });
 */

/**
 * ANSI color codes for terminal output.
 * Only applied in development mode for visual differentiation of log levels.
 * @private
 */
const COLORS = {
  reset: '\x1b[0m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  green: '\x1b[32m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
  bold: '\x1b[1m'
};

/**
 * Maps log levels to their numeric priority and display color.
 * Lower numbers = higher priority (error is most critical).
 * @private
 */
const LOG_LEVELS = {
  error: { priority: 0, color: COLORS.red, label: 'ERROR' },
  warn: { priority: 1, color: COLORS.yellow, label: 'WARN' },
  info: { priority: 2, color: COLORS.green, label: 'INFO' },
  debug: { priority: 3, color: COLORS.cyan, label: 'DEBUG' }
};

/**
 * Formats a Date object into a consistent ISO-8601 timestamp string.
 * @private
 * @param {Date} [date=new Date()] - The date to format
 * @returns {string} ISO-8601 formatted timestamp
 */
function formatTimestamp(date = new Date()) {
  return date.toISOString();
}

/**
 * Sanitizes context objects for safe logging by removing circular references
 * and converting Error objects into serializable plain objects.
 * @private
 * @param {Object} context - The context object to sanitize
 * @returns {Object} A safely serializable copy of the context
 */
function sanitizeContext(context) {
  if (!context || typeof context !== 'object') {
    return {};
  }

  const sanitized = {};

  for (const [key, value] of Object.entries(context)) {
    if (value instanceof Error) {
      // Errors don't serialize well by default - extract useful fields
      sanitized[key] = {
        message: value.message,
        name: value.name,
        stack: value.stack,
        ...(value.statusCode && { statusCode: value.statusCode }),
        ...(value.code && { code: value.code })
      };
    } else if (typeof value === 'object' && value !== null) {
      try {
        // Test serializability to catch circular references
        JSON.stringify(value);
        sanitized[key] = value;
      } catch {
        sanitized[key] = '[Circular or non-serializable]';
      }
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}

/**
 * Structured logger class with context-aware, level-based logging.
 *
 * Supports both human-readable (development) and machine-parseable (production)
 * output formats. Each log entry includes a timestamp, level, message, and
 * optional context fields such as sessionId, operation, and requestId.
 *
 * @class Logger
 * @example
 *   const myLogger = new Logger({ level: 'debug', service: 'transcript-worker' });
 *   myLogger.info('Processing chunk', { sessionId: 's-1', chunkId: 'c-42' });
 */
class Logger {
  /**
   * Creates a new Logger instance.
   * @param {Object} [options={}] - Logger configuration
   * @param {string} [options.level='info'] - Minimum log level to output ('error'|'warn'|'info'|'debug')
   * @param {string} [options.service='ai-voice-interview-api'] - Service name included in every log entry
   * @param {boolean} [options.forceJson=false] - Force JSON output even in development
   */
  constructor(options = {}) {
    const {
      level = process.env.LOG_LEVEL || 'info',
      service = 'ai-voice-interview-api',
      forceJson = false
    } = options;

    this.level = level;
    this.service = service;
    this.isProduction = process.env.NODE_ENV === 'production';
    this.useJson = this.isProduction || forceJson;

    // Validate the supplied level
    if (!LOG_LEVELS[this.level]) {
      console.warn(`[Logger] Invalid log level "${this.level}", defaulting to "info"`);
      this.level = 'info';
    }
  }

  /**
   * Determines whether a message at the given level should be output
   * based on the logger's configured minimum level.
   * @private
   * @param {string} level - The level to check
   * @returns {boolean} True if the message should be logged
   */
  _shouldLog(level) {
    return LOG_LEVELS[level].priority <= LOG_LEVELS[this.level].priority;
  }

  /**
   * Formats and outputs a log entry in the appropriate format.
   * @private
   * @param {string} level - Log level ('error'|'warn'|'info'|'debug')
   * @param {string} message - Human-readable log message
   * @param {Object} [context={}] - Additional context fields
   * @param {string} [context.sessionId] - Interview session identifier
   * @param {string} [context.operation] - Current operation name
   * @param {string} [context.requestId] - HTTP request correlation ID
   */
  _log(level, message, context = {}) {
    if (!this._shouldLog(level)) {
      return;
    }

    const timestamp = formatTimestamp();
    const sanitizedContext = sanitizeContext(context);
    const levelConfig = LOG_LEVELS[level];

    if (this.useJson) {
      // Production: structured JSON for log aggregators
      const logEntry = {
        timestamp,
        level: levelConfig.label,
        service: this.service,
        message,
        ...sanitizedContext
      };

      const output = JSON.stringify(logEntry);

      if (level === 'error') {
        process.stderr.write(output + '\n');
      } else {
        process.stdout.write(output + '\n');
      }
    } else {
      // Development: color-coded, human-readable output
      const coloredLevel = `${levelConfig.color}${COLORS.bold}[${levelConfig.label}]${COLORS.reset}`;
      const grayTimestamp = `${COLORS.gray}${timestamp}${COLORS.reset}`;
      const contextStr = Object.keys(sanitizedContext).length > 0
        ? `${COLORS.gray} ${JSON.stringify(sanitizedContext, null, 2)}${COLORS.reset}`
        : '';

      const output = `${grayTimestamp} ${coloredLevel} ${message}${contextStr}`;

      if (level === 'error') {
        console.error(output);
      } else if (level === 'warn') {
        console.warn(output);
      } else {
        console.log(output);
      }
    }
  }

  /**
   * Logs an informational message. Use for normal operational events.
   * @param {string} message - Log message
   * @param {Object} [context={}] - Additional context
   */
  info(message, context = {}) {
    this._log('info', message, context);
  }

  /**
   * Logs a warning message. Use for recoverable issues or deprecation notices.
   * @param {string} message - Log message
   * @param {Object} [context={}] - Additional context
   */
  warn(message, context = {}) {
    this._log('warn', message, context);
  }

  /**
   * Logs an error message. Use for failures that require attention.
   * @param {string} message - Log message
   * @param {Object} [context={}] - Additional context (include the Error object as `error` key)
   */
  error(message, context = {}) {
    this._log('error', message, context);
  }

  /**
   * Logs a debug message. Use for detailed diagnostic information.
   * Only output when log level is set to 'debug'.
   * @param {string} message - Log message
   * @param {Object} [context={}] - Additional context
   */
  debug(message, context = {}) {
    this._log('debug', message, context);
  }

  /**
   * Creates a child logger pre-bound with the given context fields.
   * Every log entry from the child will automatically include these fields.
   * Useful for request-scoped or session-scoped logging.
   *
   * @param {Object} defaultContext - Context fields to include in every log entry
   * @returns {{ info: Function, warn: Function, error: Function, debug: Function }}
   * @example
   *   const sessionLogger = logger.child({ sessionId: 'abc-123', operation: 'saveChunks' });
   *   sessionLogger.info('Saving 5 chunks'); // automatically includes sessionId & operation
   */
  child(defaultContext) {
    const parent = this;
    return {
      info: (msg, ctx = {}) => parent.info(msg, { ...defaultContext, ...ctx }),
      warn: (msg, ctx = {}) => parent.warn(msg, { ...defaultContext, ...ctx }),
      error: (msg, ctx = {}) => parent.error(msg, { ...defaultContext, ...ctx }),
      debug: (msg, ctx = {}) => parent.debug(msg, { ...defaultContext, ...ctx })
    };
  }
}

/** Default singleton logger instance for application-wide use */
const logger = new Logger();

module.exports = logger;
module.exports.Logger = Logger;
module.exports.logger = logger;
