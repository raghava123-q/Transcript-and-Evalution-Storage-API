'use strict';

/**
 * @fileoverview Custom error classes for the AI Voice Interview System.
 * Provides a hierarchy of operational errors with HTTP status codes, enabling
 * the global error handler to produce consistent, client-safe API responses.
 *
 * All custom errors extend AppError, which distinguishes "operational" errors
 * (expected failures like validation or not-found) from "programmer" errors
 * (unexpected bugs) via the `isOperational` flag.
 *
 * @module utils/errors
 * @example
 *   const { NotFoundError } = require('./utils/errors');
 *   throw new NotFoundError('Session not found', { sessionId: 'abc-123' });
 */

/**
 * Base application error class.
 * All custom errors inherit from this class. The `isOperational` flag tells
 * the error handler whether the error is a known, recoverable situation (true)
 * or an unexpected bug that may require process restart (false).
 *
 * @class AppError
 * @extends Error
 */
class AppError extends Error {
  /**
   * @param {string} message - Human-readable error description
   * @param {number} [statusCode=500] - HTTP status code to return to the client
   * @param {boolean} [isOperational=true] - Whether this is an expected operational error
   * @param {Object} [details={}] - Additional context (e.g. field names, IDs)
   */
  constructor(message, statusCode = 500, isOperational = true, details = {}) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.isOperational = isOperational;
    this.details = details;
    this.timestamp = new Date().toISOString();

    // Capture stack trace, excluding the constructor call from the trace
    Error.captureStackTrace(this, this.constructor);
  }

  /**
   * Serializes the error into a JSON-safe object for API responses.
   * Intentionally omits the stack trace to prevent information leakage.
   * @returns {Object} Serializable error representation
   */
  toJSON() {
    return {
      name: this.name,
      message: this.message,
      statusCode: this.statusCode,
      details: this.details,
      timestamp: this.timestamp
    };
  }
}

/**
 * 404 Not Found - Resource does not exist or has been soft-deleted.
 * @class NotFoundError
 * @extends AppError
 * @example
 *   throw new NotFoundError('Interview session not found');
 */
class NotFoundError extends AppError {
  /**
   * @param {string} [message='Resource not found'] - Error message
   * @param {Object} [details={}] - Additional context (e.g. { sessionId })
   */
  constructor(message = 'Resource not found', details = {}) {
    super(message, 404, true, details);
  }
}

/**
 * 400 Bad Request - Input validation failure.
 * @class ValidationError
 * @extends AppError
 * @example
 *   throw new ValidationError('Invalid speaker type', { field: 'speaker', value: 'unknown' });
 */
class ValidationError extends AppError {
  /**
   * @param {string} [message='Validation failed'] - Error message
   * @param {Object} [details={}] - Validation failure details (field, expected, received)
   */
  constructor(message = 'Validation failed', details = {}) {
    super(message, 400, true, details);
  }
}

/**
 * 409 Conflict - Duplicate resource or state conflict.
 * Typically thrown when attempting to create a resource that already exists
 * (e.g. duplicate session_id or chunk_id).
 * @class ConflictError
 * @extends AppError
 */
class ConflictError extends AppError {
  /**
   * @param {string} [message='Resource already exists'] - Error message
   * @param {Object} [details={}] - Conflict details (e.g. { conflictingField })
   */
  constructor(message = 'Resource already exists', details = {}) {
    super(message, 409, true, details);
  }
}

/**
 * 500 Internal Server Error - Database or infrastructure failure.
 * Marked as operational since the app can continue serving other requests,
 * but the specific operation failed.
 * @class DatabaseError
 * @extends AppError
 */
class DatabaseError extends AppError {
  /**
   * @param {string} [message='Database operation failed'] - Error message
   * @param {Object} [details={}] - Database error context (e.g. { table, operation })
   */
  constructor(message = 'Database operation failed', details = {}) {
    super(message, 500, true, details);
  }
}

/**
 * 401 Unauthorized - Missing or invalid authentication credentials.
 * @class AuthenticationError
 * @extends AppError
 */
class AuthenticationError extends AppError {
  /**
   * @param {string} [message='Authentication required'] - Error message
   * @param {Object} [details={}] - Auth failure context (e.g. { reason: 'token_expired' })
   */
  constructor(message = 'Authentication required', details = {}) {
    super(message, 401, true, details);
  }
}

/**
 * 429 Too Many Requests - Rate limit exceeded.
 * @class RateLimitError
 * @extends AppError
 */
class RateLimitError extends AppError {
  /**
   * @param {string} [message='Too many requests, please try again later'] - Error message
   * @param {Object} [details={}] - Rate limit details (e.g. { retryAfter })
   */
  constructor(message = 'Too many requests, please try again later', details = {}) {
    super(message, 429, true, details);
  }
}

/**
 * 206 Partial Content - Some transcript chunks saved but others failed.
 * Used when a batch save partially succeeds, allowing the client to
 * retry only the failed chunks.
 * @class PartialSaveError
 * @extends AppError
 */
class PartialSaveError extends AppError {
  /**
   * @param {string} [message='Partial save completed with errors'] - Error message
   * @param {Object} [details={}] - Details about what succeeded and what failed
   * @param {Array} [details.savedChunks] - Chunk IDs that were saved successfully
   * @param {Array} [details.failedChunks] - Chunk IDs that failed to save
   */
  constructor(message = 'Partial save completed with errors', details = {}) {
    super(message, 206, true, details);
  }
}

/**
 * 500 Recovery Error - A recovery/retry operation itself failed.
 * Distinct from DatabaseError to help distinguish between first-attempt
 * failures and failures during retry/recovery logic.
 * @class RecoveryError
 * @extends AppError
 */
class RecoveryError extends AppError {
  /**
   * @param {string} [message='Recovery operation failed'] - Error message
   * @param {Object} [details={}] - Recovery context (e.g. { originalError, attemptNumber })
   */
  constructor(message = 'Recovery operation failed', details = {}) {
    super(message, 500, true, details);
  }
}

module.exports = {
  AppError,
  NotFoundError,
  ValidationError,
  ConflictError,
  DatabaseError,
  AuthenticationError,
  RateLimitError,
  PartialSaveError,
  RecoveryError
};
