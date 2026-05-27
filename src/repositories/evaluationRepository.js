'use strict';

/**
 * @fileoverview Repository layer for the `evaluations` table.
 *
 * Each interview session may have **at most one** evaluation (enforced by
 * the `unique_session_evaluation` constraint on `session_id`).  The `save()`
 * method uses upsert semantics so callers never have to check for existence
 * before persisting an evaluation result.
 *
 * @module repositories/evaluationRepository
 */

const supabase = require('../config/supabase');
const { withRetry } = require('../utils/retry');
const logger = require('../utils/logger');
const { NotFoundError, DatabaseError } = require('../utils/errors');
const { TABLES, PAGINATION } = require('../config/constants');

/**
 * @class EvaluationRepository
 * @classdesc Data-access object for the `evaluations` table.
 *
 * Design decisions:
 *  - `save()` uses Supabase's `upsert` with `onConflict: 'session_id'` so
 *    re-evaluating a session overwrites the previous result atomically.
 *  - `findAll()` supports range filters on individual score dimensions for
 *    analytics dashboards.
 */
class EvaluationRepository {
  constructor() {
    /** @type {string} Supabase table name sourced from constants. */
    this.table = TABLES.EVALUATIONS;
  }

  // ---------------------------------------------------------------------------
  // CREATE / UPSERT
  // ---------------------------------------------------------------------------

  /**
   * Insert or update an evaluation for a session (upsert).
   *
   * Because of the `UNIQUE(session_id)` constraint, calling `save()` twice
   * for the same session will update the existing row rather than throwing.
   *
   * @async
   * @param {Object} evaluationData - Evaluation fields.
   * @param {string}   evaluationData.session_id         - Parent session identifier.
   * @param {number}   [evaluationData.communication_score] - Communication score.
   * @param {number}   [evaluationData.technical_score]     - Technical score.
   * @param {number}   [evaluationData.confidence_score]    - Confidence score.
   * @param {number}   [evaluationData.behavioral_score]    - Behavioral score.
   * @param {string[]} [evaluationData.strengths]           - List of strengths.
   * @param {string[]} [evaluationData.weaknesses]          - List of weaknesses.
   * @param {string}   [evaluationData.ai_feedback]         - AI-generated feedback text.
   * @param {string}   [evaluationData.recommendation]      - Hiring recommendation.
   * @returns {Promise<Object>} The created or updated evaluation record.
   * @throws {DatabaseError} If the upsert fails after retries.
   */
  async save(evaluationData) {
    logger.info('[EvaluationRepository] Saving evaluation', {
      session_id: evaluationData.session_id
    });

    const record = {
      session_id: evaluationData.session_id,
      communication_score: evaluationData.communication_score ?? null,
      technical_score: evaluationData.technical_score ?? null,
      confidence_score: evaluationData.confidence_score ?? null,
      behavioral_score: evaluationData.behavioral_score ?? null,
      strengths: evaluationData.strengths || [],
      weaknesses: evaluationData.weaknesses || [],
      ai_feedback: evaluationData.ai_feedback || null,
      recommendation: evaluationData.recommendation || null,
      generated_at: new Date().toISOString()
    };

    const result = await withRetry(
      async () => {
        const { data, error } = await supabase
          .from(this.table)
          .upsert(record, { onConflict: 'session_id' })
          .select()
          .single();

        if (error) throw error;
        return data;
      },
      { maxAttempts: 3, operationName: 'EvaluationRepository.save' }
    );

    logger.info('[EvaluationRepository] Evaluation saved', {
      session_id: result.session_id,
      id: result.id
    });

    return result;
  }

  // ---------------------------------------------------------------------------
  // READ
  // ---------------------------------------------------------------------------

  /**
   * Retrieve the evaluation for a session.
   *
   * Returns `null` (rather than throwing) when no evaluation exists yet,
   * because a missing evaluation is a normal state for sessions that are
   * still in progress.
   *
   * @async
   * @param {string} sessionId - The parent session identifier.
   * @returns {Promise<Object|null>} The evaluation record or `null`.
   * @throws {DatabaseError} If the query fails.
   */
  async findBySessionId(sessionId) {
    logger.debug('[EvaluationRepository] Finding evaluation by session', { session_id: sessionId });

    const { data, error } = await supabase
      .from(this.table)
      .select('*')
      .eq('session_id', sessionId)
      .maybeSingle();

    if (error) {
      logger.error('[EvaluationRepository] Error finding evaluation', { error: error.message });
      throw new DatabaseError(`Failed to find evaluation for session ${sessionId}: ${error.message}`);
    }

    return data; // null when no row matches
  }

  // ---------------------------------------------------------------------------
  // UPDATE
  // ---------------------------------------------------------------------------

  /**
   * Update specific fields on an existing evaluation.
   *
   * Use this when only a subset of scores or feedback needs to be refreshed
   * without overwriting the entire record (unlike `save()` which replaces).
   *
   * @async
   * @param {string} sessionId - The parent session identifier.
   * @param {Object} updateData - Fields to update.
   * @returns {Promise<Object>} The updated evaluation record.
   * @throws {NotFoundError} If no evaluation exists for the session.
   * @throws {DatabaseError} If the update fails.
   */
  async update(sessionId, updateData) {
    logger.info('[EvaluationRepository] Updating evaluation', {
      session_id: sessionId,
      fields: Object.keys(updateData)
    });

    const result = await withRetry(
      async () => {
        const { data, error } = await supabase
          .from(this.table)
          .update(updateData)
          .eq('session_id', sessionId)
          .select()
          .single();

        if (error) {
          if (error.code === 'PGRST116') {
            throw new NotFoundError(`Evaluation not found for session: ${sessionId}`);
          }
          throw error;
        }

        return data;
      },
      { maxAttempts: 3, operationName: 'EvaluationRepository.update' }
    );

    logger.info('[EvaluationRepository] Evaluation updated', { session_id: sessionId });
    return result;
  }

  // ---------------------------------------------------------------------------
  // DELETE
  // ---------------------------------------------------------------------------

  /**
   * Delete the evaluation for a session (hard delete).
   *
   * Called when a session is re-evaluated from scratch or discarded.
   *
   * @async
   * @param {string} sessionId - The parent session identifier.
   * @returns {Promise<boolean>} `true` if a row was deleted, `false` if none existed.
   * @throws {DatabaseError} If the delete fails.
   */
  async deleteBySessionId(sessionId) {
    logger.info('[EvaluationRepository] Deleting evaluation for session', { session_id: sessionId });

    const result = await withRetry(
      async () => {
        const { data, error } = await supabase
          .from(this.table)
          .delete()
          .eq('session_id', sessionId)
          .select();

        if (error) {
          logger.error('[EvaluationRepository] Error deleting evaluation', { error: error.message });
          throw new DatabaseError(`Failed to delete evaluation for session ${sessionId}: ${error.message}`);
        }

        return data && data.length > 0;
      },
      { maxAttempts: 3, operationName: 'EvaluationRepository.deleteBySessionId' }
    );

    logger.info('[EvaluationRepository] Evaluation deleted', {
      session_id: sessionId,
      was_deleted: result
    });

    return result;
  }

  // ---------------------------------------------------------------------------
  // EXISTENCE CHECK
  // ---------------------------------------------------------------------------

  /**
   * Check whether an evaluation exists for a session.
   *
   * Uses a count-only query for minimal data transfer.
   *
   * @async
   * @param {string} sessionId - The parent session identifier.
   * @returns {Promise<boolean>} `true` if an evaluation exists.
   * @throws {DatabaseError} If the query fails.
   */
  async exists(sessionId) {
    logger.debug('[EvaluationRepository] Checking evaluation existence', { session_id: sessionId });

    const { count, error } = await supabase
      .from(this.table)
      .select('id', { count: 'exact', head: true })
      .eq('session_id', sessionId);

    if (error) {
      logger.error('[EvaluationRepository] Error checking existence', { error: error.message });
      throw new DatabaseError(`Failed to check evaluation existence: ${error.message}`);
    }

    return count > 0;
  }

  // ---------------------------------------------------------------------------
  // LIST / SEARCH
  // ---------------------------------------------------------------------------

  /**
   * List evaluations with optional filters and pagination.
   *
   * @async
   * @param {Object} [filters={}] - Query filters.
   * @param {string}  [filters.recommendation]    - Filter by recommendation value.
   * @param {number}  [filters.min_communication]  - Min communication_score (inclusive).
   * @param {number}  [filters.max_communication]  - Max communication_score (inclusive).
   * @param {number}  [filters.min_technical]      - Min technical_score (inclusive).
   * @param {number}  [filters.max_technical]      - Max technical_score (inclusive).
   * @param {number}  [filters.min_confidence]     - Min confidence_score (inclusive).
   * @param {number}  [filters.max_confidence]     - Max confidence_score (inclusive).
   * @param {number}  [filters.min_behavioral]     - Min behavioral_score (inclusive).
   * @param {number}  [filters.max_behavioral]     - Max behavioral_score (inclusive).
   * @param {string}  [filters.date_from]          - ISO date lower bound on `generated_at`.
   * @param {string}  [filters.date_to]            - ISO date upper bound on `generated_at`.
   * @param {number}  [filters.offset=0]           - Records to skip.
   * @param {number}  [filters.limit=50]           - Max records to return.
   * @returns {Promise<{data: Object[], count: number}>}
   * @throws {DatabaseError} If the query fails.
   */
  async findAll(filters = {}) {
    logger.debug('[EvaluationRepository] Listing evaluations', { filters });

    const {
      recommendation,
      min_communication,
      max_communication,
      min_technical,
      max_technical,
      min_confidence,
      max_confidence,
      min_behavioral,
      max_behavioral,
      date_from,
      date_to,
      offset = 0,
      limit = PAGINATION.DEFAULT_LIMIT
    } = filters;

    const safeLimit = Math.min(limit, PAGINATION.MAX_LIMIT);

    let query = supabase
      .from(this.table)
      .select('*', { count: 'exact' })
      .order('generated_at', { ascending: false });

    // Apply optional filters
    if (recommendation)    query = query.eq('recommendation', recommendation);

    // Score range filters — communication
    if (min_communication != null) query = query.gte('communication_score', min_communication);
    if (max_communication != null) query = query.lte('communication_score', max_communication);

    // Score range filters — technical
    if (min_technical != null) query = query.gte('technical_score', min_technical);
    if (max_technical != null) query = query.lte('technical_score', max_technical);

    // Score range filters — confidence
    if (min_confidence != null) query = query.gte('confidence_score', min_confidence);
    if (max_confidence != null) query = query.lte('confidence_score', max_confidence);

    // Score range filters — behavioral
    if (min_behavioral != null) query = query.gte('behavioral_score', min_behavioral);
    if (max_behavioral != null) query = query.lte('behavioral_score', max_behavioral);

    // Date range
    if (date_from) query = query.gte('generated_at', date_from);
    if (date_to)   query = query.lte('generated_at', date_to);

    // Pagination
    query = query.range(offset, offset + safeLimit - 1);

    const { data, error, count } = await query;

    if (error) {
      logger.error('[EvaluationRepository] Error listing evaluations', { error: error.message });
      throw new DatabaseError(`Failed to list evaluations: ${error.message}`);
    }

    logger.debug('[EvaluationRepository] Evaluations listed', {
      returned: data.length,
      total: count
    });

    return { data, count };
  }
}

/**
 * Singleton instance of {@link EvaluationRepository}.
 * @type {EvaluationRepository}
 */
module.exports = new EvaluationRepository();
