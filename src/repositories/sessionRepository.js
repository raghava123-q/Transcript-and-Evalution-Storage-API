'use strict';

/**
 * @fileoverview Repository layer for the `interview_sessions` table.
 *
 * Encapsulates every Supabase query that touches interview sessions, ensuring
 * the rest of the application never constructs raw queries directly.
 * All reads enforce the soft-delete guard (`is_deleted = false`).
 * All writes are wrapped in {@link withRetry} to survive transient failures.
 *
 * @module repositories/sessionRepository
 */

const supabase = require('../config/supabase');
const { withRetry } = require('../utils/retry');
const logger = require('../utils/logger');
const { NotFoundError, DatabaseError, ValidationError } = require('../utils/errors');
const { TABLES, SESSION_STATUS, SESSION_TRANSITIONS, PAGINATION } = require('../config/constants');

/**
 * @class SessionRepository
 * @classdesc Data-access object for the `interview_sessions` table.
 *
 * Design decisions:
 *  - Every public method is `async` and returns plain JS objects (no Supabase wrappers).
 *  - Write operations use `withRetry` for resilience against transient DB/network errors.
 *  - Optimistic-locking support in `update()` prevents lost-update anomalies.
 *  - `findAll()` returns `{ data, count }` to support paginated UIs.
 */
class SessionRepository {
  constructor() {
    /** @type {string} Supabase table name sourced from constants. */
    this.table = TABLES.SESSIONS;
  }

  // ---------------------------------------------------------------------------
  // CREATE
  // ---------------------------------------------------------------------------

  /**
   * Insert a new interview session.
   *
   * @async
   * @param {Object} sessionData - Fields for the new session.
   * @param {string} sessionData.session_id  - Unique human-readable session identifier.
   * @param {string} sessionData.candidate_id - Identifier of the candidate.
   * @param {string} sessionData.interviewer_type - e.g. "ai", "human".
   * @param {string} sessionData.interview_role  - Role being interviewed for.
   * @param {string} [sessionData.status='initialized'] - Initial status.
   * @param {string} [sessionData.started_at] - ISO timestamp of session start.
   * @param {Object} [sessionData.metadata={}] - Arbitrary metadata JSONB.
   * @param {Object} [sessionData.memory_context={}] - Conversational memory JSONB.
   * @returns {Promise<Object>} The created session record.
   * @throws {DatabaseError} If the insert fails after retries.
   */
  async create(sessionData) {
    logger.info('[SessionRepository] Creating new session', {
      session_id: sessionData.session_id,
      candidate_id: sessionData.candidate_id
    });

    const record = {
      session_id: sessionData.session_id,
      candidate_id: sessionData.candidate_id,
      interviewer_type: sessionData.interviewer_type,
      interview_role: sessionData.interview_role,
      status: sessionData.status || SESSION_STATUS.INITIALIZED,
      started_at: sessionData.started_at || null,
      metadata: sessionData.metadata || {},
      memory_context: sessionData.memory_context || {}
    };

    const result = await withRetry(
      async () => {
        const { data, error } = await supabase
          .from(this.table)
          .insert(record)
          .select()
          .single();

        if (error) throw error;
        return data;
      },
      { maxAttempts: 3, operationName: 'SessionRepository.create' }
    );

    logger.info('[SessionRepository] Session created successfully', {
      session_id: result.session_id,
      id: result.id
    });

    return result;
  }

  // ---------------------------------------------------------------------------
  // READ – single record
  // ---------------------------------------------------------------------------

  /**
   * Find a session by its human-readable `session_id`.
   *
   * @async
   * @param {string} sessionId - The `session_id` column value.
   * @returns {Promise<Object>} The session record.
   * @throws {NotFoundError} If no active (non-deleted) session matches.
   * @throws {DatabaseError} If the query fails.
   */
  async findBySessionId(sessionId) {
    logger.debug('[SessionRepository] Finding session by session_id', { session_id: sessionId });

    const { data, error } = await supabase
      .from(this.table)
      .select('*')
      .eq('session_id', sessionId)
      .eq('is_deleted', false)
      .single();

    if (error) {
      // Supabase returns code PGRST116 when `.single()` matches zero rows
      if (error.code === 'PGRST116') {
        throw new NotFoundError(`Session not found: ${sessionId}`);
      }
      logger.error('[SessionRepository] Error finding session by session_id', { error: error.message });
      throw new DatabaseError(`Failed to find session: ${error.message}`);
    }

    return data;
  }

  /**
   * Find a session by its UUID primary key (`id`).
   *
   * @async
   * @param {string} id - UUID primary key.
   * @returns {Promise<Object>} The session record.
   * @throws {NotFoundError} If no active session matches.
   * @throws {DatabaseError} If the query fails.
   */
  async findById(id) {
    logger.debug('[SessionRepository] Finding session by id', { id });

    const { data, error } = await supabase
      .from(this.table)
      .select('*')
      .eq('id', id)
      .eq('is_deleted', false)
      .single();

    if (error) {
      if (error.code === 'PGRST116') {
        throw new NotFoundError(`Session not found with id: ${id}`);
      }
      logger.error('[SessionRepository] Error finding session by id', { error: error.message });
      throw new DatabaseError(`Failed to find session by id: ${error.message}`);
    }

    return data;
  }

  // ---------------------------------------------------------------------------
  // UPDATE
  // ---------------------------------------------------------------------------

  /**
   * Update an existing session.
   *
   * Supports **optimistic locking**: if `updateData.expected_updated_at` is
   * provided, the query adds an extra `eq('updated_at', …)` filter.  When the
   * row's `updated_at` has changed since the caller last read it, zero rows
   * are matched and a {@link DatabaseError} with code `OPTIMISTIC_LOCK_FAILED`
   * is thrown, signalling a concurrent modification.
   *
   * @async
   * @param {string} sessionId - The `session_id` to update.
   * @param {Object} updateData - Fields to update (spread onto the row).
   * @param {string} [updateData.expected_updated_at] - Optimistic lock token.
   * @returns {Promise<Object>} The updated session record.
   * @throws {NotFoundError} If the session does not exist.
   * @throws {DatabaseError} If the update fails or the lock check fails.
   */
  async update(sessionId, updateData) {
    logger.info('[SessionRepository] Updating session', {
      session_id: sessionId,
      fields: Object.keys(updateData)
    });

    // Pull out the optimistic-lock token before spreading into the DB payload
    const { expected_updated_at, ...fields } = updateData;

    const result = await withRetry(
      async () => {
        let query = supabase
          .from(this.table)
          .update(fields)
          .eq('session_id', sessionId)
          .eq('is_deleted', false);

        // Optimistic locking: only update if updated_at matches the expected value
        if (expected_updated_at) {
          query = query.eq('updated_at', expected_updated_at);
        }

        const { data, error } = await query.select().single();

        if (error) {
          if (error.code === 'PGRST116') {
            // If optimistic locking was requested the mismatch means a concurrent write
            if (expected_updated_at) {
              throw new DatabaseError(
                `Optimistic lock failed for session ${sessionId}: the record was modified by another process`,
                'OPTIMISTIC_LOCK_FAILED'
              );
            }
            throw new NotFoundError(`Session not found: ${sessionId}`);
          }
          throw error;
        }

        return data;
      },
      { maxAttempts: 3, operationName: 'SessionRepository.update' }
    );

    logger.info('[SessionRepository] Session updated successfully', { session_id: sessionId });
    return result;
  }

  // ---------------------------------------------------------------------------
  // SOFT DELETE
  // ---------------------------------------------------------------------------

  /**
   * Soft-delete a session by setting `is_deleted = true`.
   *
   * The row is preserved for auditing / data-recovery purposes.
   *
   * @async
   * @param {string} sessionId - The `session_id` to delete.
   * @returns {Promise<Object>} The updated session record.
   * @throws {NotFoundError} If the session does not exist or is already deleted.
   * @throws {DatabaseError} If the operation fails.
   */
  async softDelete(sessionId) {
    logger.info('[SessionRepository] Soft-deleting session', { session_id: sessionId });

    const result = await withRetry(
      async () => {
        const { data, error } = await supabase
          .from(this.table)
          .update({ is_deleted: true })
          .eq('session_id', sessionId)
          .eq('is_deleted', false)
          .select()
          .single();

        if (error) {
          if (error.code === 'PGRST116') {
            throw new NotFoundError(`Session not found or already deleted: ${sessionId}`);
          }
          throw error;
        }

        return data;
      },
      { maxAttempts: 3, operationName: 'SessionRepository.softDelete' }
    );

    logger.info('[SessionRepository] Session soft-deleted', { session_id: sessionId });
    return result;
  }

  // ---------------------------------------------------------------------------
  // STATUS MANAGEMENT
  // ---------------------------------------------------------------------------

  /**
   * Transition a session's status after validating the transition is allowed.
   *
   * @async
   * @param {string} sessionId - The `session_id` to update.
   * @param {string} newStatus - Target status (must exist in SESSION_STATUS).
   * @returns {Promise<Object>} The updated session record.
   * @throws {ValidationError} If the status value is invalid or the transition
   *                           is not allowed.
   * @throws {NotFoundError}   If the session does not exist.
   * @throws {DatabaseError}   If the update fails.
   */
  async updateStatus(sessionId, newStatus) {
    logger.info('[SessionRepository] Updating session status', {
      session_id: sessionId,
      new_status: newStatus
    });

    // Validate that the new status is a known value
    const validStatuses = Object.values(SESSION_STATUS);
    if (!validStatuses.includes(newStatus)) {
      throw new ValidationError(
        `Invalid status "${newStatus}". Allowed: ${validStatuses.join(', ')}`
      );
    }

    // Fetch the current session to validate the transition
    const currentSession = await this.findBySessionId(sessionId);
    const allowedTransitions = SESSION_TRANSITIONS[currentSession.status] || [];

    if (!allowedTransitions.includes(newStatus)) {
      throw new ValidationError(
        `Cannot transition from "${currentSession.status}" to "${newStatus}". ` +
        `Allowed transitions: ${allowedTransitions.join(', ') || 'none'}`
      );
    }

    return this.update(sessionId, { status: newStatus });
  }

  // ---------------------------------------------------------------------------
  // FINALIZE
  // ---------------------------------------------------------------------------

  /**
   * Finalize a completed session by setting its terminal state.
   *
   * Sets `status` to `finalized`, records `ended_at`, stores the aggregated
   * `final_transcript`, and persists the interview `duration` (seconds).
   *
   * @async
   * @param {string} sessionId - The `session_id` to finalize.
   * @param {string} finalTranscript - Complete concatenated transcript text.
   * @param {number} duration - Interview duration in seconds.
   * @returns {Promise<Object>} The finalized session record.
   * @throws {NotFoundError} If the session does not exist.
   * @throws {DatabaseError} If the update fails.
   */
  async finalize(sessionId, finalTranscript, duration) {
    logger.info('[SessionRepository] Finalizing session', {
      session_id: sessionId,
      duration
    });

    const result = await withRetry(
      async () => {
        const { data, error } = await supabase
          .from(this.table)
          .update({
            status: SESSION_STATUS.FINALIZED,
            ended_at: new Date().toISOString(),
            final_transcript: finalTranscript,
            duration
          })
          .eq('session_id', sessionId)
          .eq('is_deleted', false)
          .select()
          .single();

        if (error) {
          if (error.code === 'PGRST116') {
            throw new NotFoundError(`Session not found: ${sessionId}`);
          }
          throw error;
        }

        return data;
      },
      { maxAttempts: 3, operationName: 'SessionRepository.finalize' }
    );

    logger.info('[SessionRepository] Session finalized', { session_id: sessionId });
    return result;
  }

  // ---------------------------------------------------------------------------
  // LIST / SEARCH
  // ---------------------------------------------------------------------------

  /**
   * List sessions with optional filters and pagination.
   *
   * @async
   * @param {Object} [filters={}] - Query filters.
   * @param {string}  [filters.candidate_id]    - Filter by candidate.
   * @param {string}  [filters.status]          - Filter by session status.
   * @param {string}  [filters.interviewer_type] - Filter by interviewer type.
   * @param {string}  [filters.date_from]       - ISO date lower bound (inclusive) on `created_at`.
   * @param {string}  [filters.date_to]         - ISO date upper bound (inclusive) on `created_at`.
   * @param {number}  [filters.offset=0]        - Number of records to skip.
   * @param {number}  [filters.limit=50]        - Maximum records to return (capped at MAX_LIMIT).
   * @returns {Promise<{data: Object[], count: number}>}
   *          `data` – array of session records; `count` – total matching records.
   * @throws {DatabaseError} If the query fails.
   */
  async findAll(filters = {}) {
    logger.debug('[SessionRepository] Listing sessions', { filters });

    const {
      candidate_id,
      status,
      interviewer_type,
      date_from,
      date_to,
      offset = 0,
      limit = PAGINATION.DEFAULT_LIMIT
    } = filters;

    // Clamp the limit to the configured maximum to prevent abuse
    const safeLimit = Math.min(limit, PAGINATION.MAX_LIMIT);

    let query = supabase
      .from(this.table)
      .select('*', { count: 'exact' })
      .eq('is_deleted', false)
      .order('created_at', { ascending: false });

    // Apply optional filters
    if (candidate_id) query = query.eq('candidate_id', candidate_id);
    if (status)        query = query.eq('status', status);
    if (interviewer_type) query = query.eq('interviewer_type', interviewer_type);
    if (date_from)     query = query.gte('created_at', date_from);
    if (date_to)       query = query.lte('created_at', date_to);

    // Pagination: Supabase `.range()` is inclusive on both ends
    query = query.range(offset, offset + safeLimit - 1);

    const { data, error, count } = await query;

    if (error) {
      logger.error('[SessionRepository] Error listing sessions', { error: error.message });
      throw new DatabaseError(`Failed to list sessions: ${error.message}`);
    }

    logger.debug('[SessionRepository] Sessions listed', { returned: data.length, total: count });
    return { data, count };
  }

  // ---------------------------------------------------------------------------
  // EXISTENCE CHECK
  // ---------------------------------------------------------------------------

  /**
   * Quick existence check without fetching the full row.
   *
   * Uses a `select('session_id')` with `head: true` (Supabase counts-only
   * mode) for maximum efficiency.
   *
   * @async
   * @param {string} sessionId - The `session_id` to check.
   * @returns {Promise<boolean>} `true` if an active session exists.
   * @throws {DatabaseError} If the query fails.
   */
  async exists(sessionId) {
    logger.debug('[SessionRepository] Checking session existence', { session_id: sessionId });

    const { count, error } = await supabase
      .from(this.table)
      .select('session_id', { count: 'exact', head: true })
      .eq('session_id', sessionId)
      .eq('is_deleted', false);

    if (error) {
      logger.error('[SessionRepository] Error checking session existence', { error: error.message });
      throw new DatabaseError(`Failed to check session existence: ${error.message}`);
    }

    return count > 0;
  }

  // ---------------------------------------------------------------------------
  // MEMORY CONTEXT
  // ---------------------------------------------------------------------------

  /**
   * Update the `memory_context` JSONB field for a session.
   *
   * This is called frequently during an active interview to persist the
   * evolving conversational context used by the AI interviewer.
   *
   * @async
   * @param {string} sessionId - The `session_id` to update.
   * @param {Object} memoryContext - New memory context object (replaces existing).
   * @returns {Promise<Object>} The updated session record.
   * @throws {NotFoundError} If the session does not exist.
   * @throws {DatabaseError} If the update fails.
   */
  async updateMemoryContext(sessionId, memoryContext) {
    logger.debug('[SessionRepository] Updating memory context', { session_id: sessionId });

    const result = await withRetry(
      async () => {
        const { data, error } = await supabase
          .from(this.table)
          .update({ memory_context: memoryContext })
          .eq('session_id', sessionId)
          .eq('is_deleted', false)
          .select()
          .single();

        if (error) {
          if (error.code === 'PGRST116') {
            throw new NotFoundError(`Session not found: ${sessionId}`);
          }
          throw error;
        }

        return data;
      },
      { maxAttempts: 3, operationName: 'SessionRepository.updateMemoryContext' }
    );

    logger.debug('[SessionRepository] Memory context updated', { session_id: sessionId });
    return result;
  }
}

/**
 * Singleton instance of {@link SessionRepository}.
 * @type {SessionRepository}
 */
module.exports = new SessionRepository();
