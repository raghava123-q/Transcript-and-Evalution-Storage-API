'use strict';

/**
 * @fileoverview Application-wide constants for the AI Voice Interview System.
 * Centralizes all magic strings, default values, and configuration constants
 * to ensure consistency across the entire codebase.
 *
 * @module config/constants
 */

/**
 * Valid states for an interview session lifecycle.
 * Transitions: initialized → in_progress → paused/completed → finalized
 * @readonly
 * @enum {string}
 */
const SESSION_STATUS = Object.freeze({
  /** Session created but interview has not started */
  INITIALIZED: 'initialized',
  /** Interview is actively in progress */
  IN_PROGRESS: 'in_progress',
  /** Interview temporarily paused (can resume) */
  PAUSED: 'paused',
  /** Interview completed, awaiting evaluation */
  COMPLETED: 'completed',
  /** Evaluation done, session fully closed */
  FINALIZED: 'finalized'
});

/**
 * Allowed speaker identifiers for transcript chunks.
 * @readonly
 * @enum {string}
 */
const SPEAKER_TYPES = Object.freeze({
  /** AI interviewer */
  AI: 'ai',
  /** Human candidate being interviewed */
  CANDIDATE: 'candidate'
});

/**
 * Possible hiring recommendations generated after evaluation.
 * Ordered from most positive to most negative.
 * @readonly
 * @enum {string}
 */
const RECOMMENDATION_TYPES = Object.freeze({
  /** Exceptional candidate, strongly recommend hiring */
  STRONG_HIRE: 'strong_hire',
  /** Good candidate, recommend hiring */
  HIRE: 'hire',
  /** Candidate does not meet requirements */
  NO_HIRE: 'no_hire',
  /** Significant concerns, strongly advise against hiring */
  STRONG_NO_HIRE: 'strong_no_hire'
});

/**
 * Pagination defaults and limits.
 * MAX_LIMIT prevents excessive data fetching that could degrade performance.
 * @readonly
 * @enum {number}
 */
const PAGINATION = Object.freeze({
  /** Default page number when not specified */
  DEFAULT_PAGE: 1,
  /** Default number of items per page */
  DEFAULT_LIMIT: 50,
  /** Maximum allowed items per page to prevent abuse */
  MAX_LIMIT: 500
});

/**
 * Retry mechanism configuration for resilient database operations.
 * Uses exponential backoff: delay = min(baseDelay * 2^attempt, maxDelay)
 * @readonly
 * @enum {number}
 */
const RETRY = Object.freeze({
  /** Maximum number of retry attempts before failing */
  MAX_RETRIES: 3,
  /** Initial delay in milliseconds before first retry */
  BASE_DELAY: 200,
  /** Maximum delay cap in milliseconds to prevent excessive waits */
  MAX_DELAY: 5000
});

/**
 * Compression configuration for large transcript storage.
 * Transcripts exceeding the threshold are gzip-compressed before storage.
 * @readonly
 * @enum {number}
 */
const COMPRESSION = Object.freeze({
  /** Size threshold in bytes (50 KB) above which compression is applied */
  THRESHOLD_BYTES: 51200
});

/**
 * Supabase/PostgreSQL table names matching the database schema.
 * Avoids hardcoding table names in repository queries.
 * @readonly
 * @enum {string}
 */
const TABLES = Object.freeze({
  /** Interview session records */
  SESSIONS: 'interview_sessions',
  /** Real-time transcript chunk storage */
  CHUNKS: 'transcript_chunks',
  /** Post-interview evaluation records */
  EVALUATIONS: 'evaluations'
});

/**
 * Valid status transitions for session state machine.
 * Maps each status to the set of statuses it can transition to.
 * @readonly
 */
const SESSION_TRANSITIONS = Object.freeze({
  [SESSION_STATUS.INITIALIZED]: [SESSION_STATUS.IN_PROGRESS],
  [SESSION_STATUS.IN_PROGRESS]: [SESSION_STATUS.PAUSED, SESSION_STATUS.COMPLETED],
  [SESSION_STATUS.PAUSED]: [SESSION_STATUS.IN_PROGRESS, SESSION_STATUS.COMPLETED],
  [SESSION_STATUS.COMPLETED]: [SESSION_STATUS.FINALIZED],
  [SESSION_STATUS.FINALIZED]: []
});

/**
 * HTTP status codes used throughout the application.
 * @readonly
 * @enum {number}
 */
const HTTP_STATUS = Object.freeze({
  OK: 200,
  CREATED: 201,
  NO_CONTENT: 204,
  PARTIAL_CONTENT: 206,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  CONFLICT: 409,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_SERVER_ERROR: 500
});

module.exports = {
  SESSION_STATUS,
  SPEAKER_TYPES,
  RECOMMENDATION_TYPES,
  PAGINATION,
  RETRY,
  COMPRESSION,
  TABLES,
  SESSION_TRANSITIONS,
  HTTP_STATUS
};
