'use strict';

/**
 * @fileoverview Retry mechanism with exponential backoff for the AI Voice Interview System.
 * Wraps async functions to automatically retry on transient failures (network timeouts,
 * database connection issues, Supabase rate limits). Uses exponential backoff with jitter
 * to avoid thundering-herd problems.
 *
 * @module utils/retry
 * @example
 *   const { withRetry } = require('./utils/retry');
 *   const result = await withRetry(() => supabase.from('sessions').select('*'), {
 *     maxRetries: 3,
 *     retryCondition: (err) => err.code === 'PGRST301'
 *   });
 */

const { logger } = require('./logger');
const { RecoveryError } = require('./errors');
const { RETRY } = require('../config/constants');

/**
 * Set of Supabase/PostgREST error codes that are safe to retry.
 * These typically indicate transient infrastructure issues, not data errors.
 * @private
 * @type {Set<string>}
 */
const RETRYABLE_SUPABASE_CODES = new Set([
  'PGRST301',  // Connection timeout
  'PGRST502',  // Bad gateway / upstream unavailable
  'PGRST503',  // Service unavailable
  'PGRST504',  // Gateway timeout
  '08006',     // PostgreSQL connection failure
  '08001',     // Unable to establish connection
  '57P03',     // Cannot connect now (server starting)
  '40001',     // Serialization failure (safe to retry)
  '40P01'      // Deadlock detected (safe to retry)
]);

/**
 * In-memory store for idempotency keys to prevent duplicate operations
 * during retries. Keys are automatically cleaned up after their TTL expires.
 * @private
 * @type {Map<string, { result: any, expiresAt: number }>}
 */
const idempotencyStore = new Map();

/** TTL for idempotency keys: 5 minutes */
const IDEMPOTENCY_TTL_MS = 5 * 60 * 1000;

/**
 * Removes expired entries from the idempotency store.
 * Called lazily before each store lookup to avoid unbounded memory growth.
 * @private
 */
function cleanupIdempotencyStore() {
  const now = Date.now();
  for (const [key, entry] of idempotencyStore) {
    if (entry.expiresAt <= now) {
      idempotencyStore.delete(key);
    }
  }
}

/**
 * Default retry condition: determines if an error is transient and worth retrying.
 * Checks Supabase-specific codes, HTTP status codes, and common network errors.
 * @private
 * @param {Error} error - The error to evaluate
 * @returns {boolean} True if the operation should be retried
 */
function defaultRetryCondition(error) {
  // Supabase / PostgREST specific error codes
  if (error.code && RETRYABLE_SUPABASE_CODES.has(error.code)) {
    return true;
  }

  // HTTP 5xx server errors and 429 rate limit are retryable
  if (error.statusCode >= 500 || error.statusCode === 429) {
    return true;
  }
  if (error.status >= 500 || error.status === 429) {
    return true;
  }

  // Common Node.js network errors
  const networkErrors = ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH'];
  if (error.code && networkErrors.includes(error.code)) {
    return true;
  }

  // Generic fetch / network failures
  if (error.message && /timeout|network|fetch|ECONNRESET/i.test(error.message)) {
    return true;
  }

  return false;
}

/**
 * Calculates the delay before the next retry using exponential backoff with jitter.
 * Formula: min(baseDelay * 2^attempt + random_jitter, maxDelay)
 * The jitter prevents multiple clients from retrying in lockstep.
 * @private
 * @param {number} attempt - Current attempt number (0-indexed)
 * @param {number} baseDelay - Base delay in milliseconds
 * @param {number} maxDelay - Maximum delay cap in milliseconds
 * @returns {number} Delay in milliseconds before the next retry
 */
function calculateBackoff(attempt, baseDelay, maxDelay) {
  const exponentialDelay = baseDelay * Math.pow(2, attempt);
  // Add up to 25% random jitter to avoid thundering herd
  const jitter = Math.random() * exponentialDelay * 0.25;
  return Math.min(exponentialDelay + jitter, maxDelay);
}

/**
 * Pauses execution for the specified duration.
 * @private
 * @param {number} ms - Milliseconds to sleep
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Wraps an async function with automatic retry logic using exponential backoff.
 *
 * On each failure, the function checks whether the error is retryable (using the
 * provided or default condition), logs the attempt, waits with exponential backoff,
 * and retries. If all attempts are exhausted, the last error is thrown wrapped in
 * a RecoveryError.
 *
 * @async
 * @param {Function} fn - The async function to execute. Receives no arguments.
 * @param {Object} [options={}] - Retry configuration
 * @param {number} [options.maxRetries=3] - Maximum number of retry attempts (not including the initial attempt)
 * @param {number} [options.baseDelay=200] - Base delay in ms before first retry
 * @param {number} [options.maxDelay=5000] - Maximum delay cap in ms
 * @param {Function} [options.retryCondition] - Custom function(error) => boolean to determine if retry is warranted
 * @param {string} [options.idempotencyKey] - Unique key to prevent duplicate operations during retries
 * @param {string} [options.operationName='unknown'] - Name of the operation for logging
 * @returns {Promise<*>} The result of the successful function execution
 * @throws {RecoveryError} When all retry attempts are exhausted
 *
 * @example
 *   // Basic usage
 *   const data = await withRetry(
 *     () => supabase.from('interview_sessions').select('*').eq('id', sessionId),
 *     { maxRetries: 3, operationName: 'fetchSession' }
 *   );
 *
 * @example
 *   // With idempotency key to prevent duplicate inserts
 *   const result = await withRetry(
 *     () => supabase.from('transcript_chunks').insert(chunkData),
 *     { idempotencyKey: `insert-chunk-${chunkData.chunk_id}`, operationName: 'insertChunk' }
 *   );
 */
async function withRetry(fn, options = {}) {
  const {
    maxRetries = RETRY.MAX_RETRIES,
    baseDelay = RETRY.BASE_DELAY,
    maxDelay = RETRY.MAX_DELAY,
    retryCondition = defaultRetryCondition,
    idempotencyKey = null,
    operationName = 'unknown'
  } = options;

  // ── Idempotency check: return cached result if this operation already succeeded ──
  if (idempotencyKey) {
    cleanupIdempotencyStore();
    const cached = idempotencyStore.get(idempotencyKey);
    if (cached) {
      logger.debug('Returning cached idempotent result', {
        operation: operationName,
        idempotencyKey
      });
      return cached.result;
    }
  }

  let lastError;

  // attempt 0 = initial call, attempts 1..maxRetries = retries
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const result = await fn();

      // ── Cache successful result for idempotent operations ──
      if (idempotencyKey) {
        idempotencyStore.set(idempotencyKey, {
          result,
          expiresAt: Date.now() + IDEMPOTENCY_TTL_MS
        });
      }

      // Log retries that eventually succeeded for observability
      if (attempt > 0) {
        logger.info('Operation succeeded after retry', {
          operation: operationName,
          attempt,
          totalAttempts: attempt + 1
        });
      }

      return result;
    } catch (error) {
      lastError = error;

      // Check if this error type is worth retrying
      const shouldRetry = attempt < maxRetries && retryCondition(error);

      if (!shouldRetry) {
        // Either exhausted retries or error is not retryable — fail immediately
        if (!retryCondition(error)) {
          logger.debug('Error is not retryable, failing immediately', {
            operation: operationName,
            attempt,
            errorMessage: error.message,
            errorCode: error.code
          });
        }
        break;
      }

      // Calculate backoff delay and wait before next attempt
      const delay = calculateBackoff(attempt, baseDelay, maxDelay);

      logger.warn('Retrying operation after transient failure', {
        operation: operationName,
        attempt: attempt + 1,
        maxRetries,
        delayMs: Math.round(delay),
        errorMessage: error.message,
        errorCode: error.code || 'N/A'
      });

      await sleep(delay);
    }
  }

  // ── All attempts exhausted — wrap in RecoveryError for consistent handling ──
  logger.error('All retry attempts exhausted', {
    operation: operationName,
    maxRetries,
    errorMessage: lastError.message,
    errorCode: lastError.code
  });

  throw new RecoveryError(
    `Operation "${operationName}" failed after ${maxRetries + 1} attempts: ${lastError.message}`,
    {
      originalError: lastError.message,
      originalCode: lastError.code,
      attempts: maxRetries + 1,
      operationName
    }
  );
}

module.exports = { withRetry };
