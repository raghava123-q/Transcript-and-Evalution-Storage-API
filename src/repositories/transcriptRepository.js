'use strict';

/**
 * @fileoverview Repository layer for the `transcript_chunks` table.
 *
 * Manages real-time speech-to-text transcript chunks that are streamed into
 * the database during an active interview session.  Chunks are ordered by
 * `sequence_number` per session to reconstruct the full conversation.
 *
 * Key design choices:
 *  - `saveBulkChunks` performs a single multi-row insert and gracefully
 *    reports duplicates instead of failing the whole batch.
 *  - `getMaxSequenceNumber` enables the caller to derive the next sequence
 *    number without risking gaps.
 *  - Write operations use {@link withRetry} for transient failure resilience.
 *
 * @module repositories/transcriptRepository
 */

const supabase = require('../config/supabase');
const { withRetry } = require('../utils/retry');
const logger = require('../utils/logger');
const { NotFoundError, DatabaseError, ConflictError } = require('../utils/errors');
const { TABLES, PAGINATION } = require('../config/constants');

/**
 * @class TranscriptRepository
 * @classdesc Data-access object for the `transcript_chunks` table.
 */
class TranscriptRepository {
  constructor() {
    /** @type {string} Supabase table name sourced from constants. */
    this.table = TABLES.CHUNKS;
  }

  // ---------------------------------------------------------------------------
  // SINGLE CHUNK INSERT
  // ---------------------------------------------------------------------------

  /**
   * Insert a single transcript chunk.
   *
   * If the chunk's `chunk_id` already exists (unique constraint violation)
   * a {@link ConflictError} is thrown instead of a generic database error,
   * allowing callers to handle idempotent retries gracefully.
   *
   * @async
   * @param {Object} chunkData - Chunk fields.
   * @param {string} chunkData.session_id       - Parent session identifier.
   * @param {string} chunkData.chunk_id         - Unique chunk identifier.
   * @param {string} chunkData.speaker          - 'ai' or 'candidate'.
   * @param {number} chunkData.timestamp        - Audio timestamp (seconds).
   * @param {string} chunkData.text             - Transcribed text content.
   * @param {number} [chunkData.confidence]     - STT confidence score (0-1).
   * @param {boolean} [chunkData.partial=false] - Whether this is a partial/interim result.
   * @param {number} chunkData.sequence_number  - Ordering within the session.
   * @returns {Promise<Object>} The inserted chunk record.
   * @throws {ConflictError} If a chunk with the same `chunk_id` already exists.
   * @throws {DatabaseError} If the insert fails for other reasons.
   */
  async saveChunk(chunkData) {
    logger.info('[TranscriptRepository] Saving chunk', {
      session_id: chunkData.session_id,
      chunk_id: chunkData.chunk_id,
      sequence_number: chunkData.sequence_number
    });

    const result = await withRetry(
      async () => {
        const { data, error } = await supabase
          .from(this.table)
          .insert({
            session_id: chunkData.session_id,
            chunk_id: chunkData.chunk_id,
            speaker: chunkData.speaker,
            timestamp: chunkData.timestamp,
            text: chunkData.text,
            confidence: chunkData.confidence ?? null,
            partial: chunkData.partial ?? false,
            sequence_number: chunkData.sequence_number
          })
          .select()
          .single();

        if (error) {
          // PostgreSQL unique_violation code
          if (error.code === '23505') {
            throw new ConflictError(`Duplicate chunk: ${chunkData.chunk_id}`);
          }
          throw error;
        }

        return data;
      },
      { maxAttempts: 3, operationName: 'TranscriptRepository.saveChunk' }
    );

    logger.info('[TranscriptRepository] Chunk saved', { chunk_id: result.chunk_id });
    return result;
  }

  // ---------------------------------------------------------------------------
  // BULK CHUNK INSERT
  // ---------------------------------------------------------------------------

  /**
   * Insert multiple transcript chunks in a single operation.
   *
   * Rather than failing the whole batch on a single duplicate, this method
   * attempts individual fallback inserts for any rows that conflict, producing
   * a detailed result object.
   *
   * @async
   * @param {Object[]} chunks - Array of chunk data objects (same shape as `saveChunk`).
   * @returns {Promise<{inserted: Object[], duplicates: string[], errors: string[]}>}
   *   - `inserted`   – Successfully inserted chunk records.
   *   - `duplicates`  – `chunk_id` values that were skipped due to conflicts.
   *   - `errors`      – Error messages for chunks that failed for other reasons.
   * @throws {DatabaseError} If the entire batch operation fails catastrophically.
   */
  async saveBulkChunks(chunks) {
    logger.info('[TranscriptRepository] Saving bulk chunks', { count: chunks.length });

    if (!chunks || chunks.length === 0) {
      return { inserted: [], duplicates: [], errors: [] };
    }

    const inserted = [];
    const duplicates = [];
    const errors = [];

    const result = await withRetry(
      async () => {
        // Attempt a single multi-row insert first (optimistic fast path)
        const { data, error } = await supabase
          .from(this.table)
          .insert(chunks)
          .select();

        if (!error) {
          // All rows inserted successfully
          inserted.push(...data);
          return { inserted, duplicates, errors };
        }

        // If the batch failed due to a unique violation, fall back to
        // individual inserts so we can separate successes from conflicts
        if (error.code === '23505') {
          logger.warn('[TranscriptRepository] Bulk insert hit conflict, falling back to individual inserts');

          for (const chunk of chunks) {
            try {
              const { data: single, error: singleError } = await supabase
                .from(this.table)
                .insert(chunk)
                .select()
                .single();

              if (singleError) {
                if (singleError.code === '23505') {
                  duplicates.push(chunk.chunk_id);
                } else {
                  errors.push(`${chunk.chunk_id}: ${singleError.message}`);
                }
              } else {
                inserted.push(single);
              }
            } catch (individualError) {
              errors.push(`${chunk.chunk_id}: ${individualError.message}`);
            }
          }

          return { inserted, duplicates, errors };
        }

        // Non-conflict error on the batch – bubble up
        throw error;
      },
      { maxAttempts: 3, operationName: 'TranscriptRepository.saveBulkChunks' }
    );

    logger.info('[TranscriptRepository] Bulk save complete', {
      inserted: result.inserted.length,
      duplicates: result.duplicates.length,
      errors: result.errors.length
    });

    return result;
  }

  // ---------------------------------------------------------------------------
  // READ – by session
  // ---------------------------------------------------------------------------

  /**
   * Retrieve all chunks for a session, ordered by `sequence_number` ASC.
   *
   * @async
   * @param {string} sessionId - Parent session identifier.
   * @param {Object} [options={}] - Query options.
   * @param {number}  [options.offset=0]  - Records to skip.
   * @param {number}  [options.limit=50]  - Maximum records to return.
   * @param {boolean|string} [options.partial='all'] - Filter: `true` (only partial),
   *   `false` (only final), or `'all'` (no filter).
   * @returns {Promise<{data: Object[], count: number}>}
   * @throws {DatabaseError} If the query fails.
   */
  async findBySessionId(sessionId, options = {}) {
    logger.debug('[TranscriptRepository] Finding chunks by session', {
      session_id: sessionId,
      options
    });

    const {
      offset = 0,
      limit = PAGINATION.DEFAULT_LIMIT,
      partial = 'all'
    } = options;

    const safeLimit = Math.min(limit, PAGINATION.MAX_LIMIT);

    let query = supabase
      .from(this.table)
      .select('*', { count: 'exact' })
      .eq('session_id', sessionId)
      .order('sequence_number', { ascending: true });

    // Apply partial filter only when explicitly true or false
    if (partial === true || partial === 'true') {
      query = query.eq('partial', true);
    } else if (partial === false || partial === 'false') {
      query = query.eq('partial', false);
    }
    // 'all' → no filter applied

    query = query.range(offset, offset + safeLimit - 1);

    const { data, error, count } = await query;

    if (error) {
      logger.error('[TranscriptRepository] Error finding chunks by session', { error: error.message });
      throw new DatabaseError(`Failed to find chunks for session ${sessionId}: ${error.message}`);
    }

    logger.debug('[TranscriptRepository] Chunks found', { returned: data.length, total: count });
    return { data, count };
  }

  // ---------------------------------------------------------------------------
  // READ – single chunk
  // ---------------------------------------------------------------------------

  /**
   * Find a specific chunk by its unique `chunk_id`.
   *
   * @async
   * @param {string} chunkId - The unique chunk identifier.
   * @returns {Promise<Object>} The chunk record.
   * @throws {NotFoundError} If no chunk matches.
   * @throws {DatabaseError} If the query fails.
   */
  async findByChunkId(chunkId) {
    logger.debug('[TranscriptRepository] Finding chunk by chunk_id', { chunk_id: chunkId });

    const { data, error } = await supabase
      .from(this.table)
      .select('*')
      .eq('chunk_id', chunkId)
      .single();

    if (error) {
      if (error.code === 'PGRST116') {
        throw new NotFoundError(`Chunk not found: ${chunkId}`);
      }
      logger.error('[TranscriptRepository] Error finding chunk', { error: error.message });
      throw new DatabaseError(`Failed to find chunk: ${error.message}`);
    }

    return data;
  }

  // ---------------------------------------------------------------------------
  // UPDATE
  // ---------------------------------------------------------------------------

  /**
   * Update fields on an existing chunk (e.g. mark partial → final, fix text).
   *
   * @async
   * @param {string} chunkId - The `chunk_id` to update.
   * @param {Object} updateData - Fields to update.
   * @param {string}  [updateData.text]      - Corrected transcript text.
   * @param {boolean} [updateData.partial]   - Mark as partial/final.
   * @param {number}  [updateData.confidence] - Updated confidence score.
   * @returns {Promise<Object>} The updated chunk record.
   * @throws {NotFoundError} If the chunk does not exist.
   * @throws {DatabaseError} If the update fails.
   */
  async updateChunk(chunkId, updateData) {
    logger.info('[TranscriptRepository] Updating chunk', {
      chunk_id: chunkId,
      fields: Object.keys(updateData)
    });

    const result = await withRetry(
      async () => {
        const { data, error } = await supabase
          .from(this.table)
          .update(updateData)
          .eq('chunk_id', chunkId)
          .select()
          .single();

        if (error) {
          if (error.code === 'PGRST116') {
            throw new NotFoundError(`Chunk not found: ${chunkId}`);
          }
          throw error;
        }

        return data;
      },
      { maxAttempts: 3, operationName: 'TranscriptRepository.updateChunk' }
    );

    logger.info('[TranscriptRepository] Chunk updated', { chunk_id: chunkId });
    return result;
  }

  // ---------------------------------------------------------------------------
  // DELETE
  // ---------------------------------------------------------------------------

  /**
   * Delete **all** chunks belonging to a session.
   *
   * Used when a session is discarded or re-recorded. This is a hard delete
   * because transcript chunks have no `is_deleted` column (they cascade from
   * the session's soft-delete in the application layer).
   *
   * @async
   * @param {string} sessionId - The parent session identifier.
   * @returns {Promise<number>} Number of deleted rows.
   * @throws {DatabaseError} If the delete fails.
   */
  async deleteBySessionId(sessionId) {
    logger.info('[TranscriptRepository] Deleting all chunks for session', { session_id: sessionId });

    const result = await withRetry(
      async () => {
        const { data, error } = await supabase
          .from(this.table)
          .delete()
          .eq('session_id', sessionId)
          .select();

        if (error) {
          logger.error('[TranscriptRepository] Error deleting chunks', { error: error.message });
          throw new DatabaseError(`Failed to delete chunks for session ${sessionId}: ${error.message}`);
        }

        return data ? data.length : 0;
      },
      { maxAttempts: 3, operationName: 'TranscriptRepository.deleteBySessionId' }
    );

    logger.info('[TranscriptRepository] Chunks deleted', { session_id: sessionId, count: result });
    return result;
  }

  // ---------------------------------------------------------------------------
  // SEQUENCE HELPERS
  // ---------------------------------------------------------------------------

  /**
   * Get the highest `sequence_number` for a session.
   *
   * Returns `0` if the session has no chunks yet, so the caller can always
   * compute the next sequence as `max + 1`.
   *
   * @async
   * @param {string} sessionId - The parent session identifier.
   * @returns {Promise<number>} The maximum sequence number, or `0`.
   * @throws {DatabaseError} If the query fails.
   */
  async getMaxSequenceNumber(sessionId) {
    logger.debug('[TranscriptRepository] Getting max sequence number', { session_id: sessionId });

    const { data, error } = await supabase
      .from(this.table)
      .select('sequence_number')
      .eq('session_id', sessionId)
      .order('sequence_number', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      logger.error('[TranscriptRepository] Error getting max sequence', { error: error.message });
      throw new DatabaseError(`Failed to get max sequence for session ${sessionId}: ${error.message}`);
    }

    const maxSeq = data ? data.sequence_number : 0;
    logger.debug('[TranscriptRepository] Max sequence number', { session_id: sessionId, max: maxSeq });
    return maxSeq;
  }

  // ---------------------------------------------------------------------------
  // PARTIAL CHUNK MANAGEMENT
  // ---------------------------------------------------------------------------

  /**
   * Retrieve all chunks marked as `partial = true` for a session.
   *
   * Partial chunks represent interim STT results that may be replaced
   * once the final recognition result arrives.
   *
   * @async
   * @param {string} sessionId - The parent session identifier.
   * @returns {Promise<Object[]>} Array of partial chunk records.
   * @throws {DatabaseError} If the query fails.
   */
  async findPartialChunks(sessionId) {
    logger.debug('[TranscriptRepository] Finding partial chunks', { session_id: sessionId });

    const { data, error } = await supabase
      .from(this.table)
      .select('*')
      .eq('session_id', sessionId)
      .eq('partial', true)
      .order('sequence_number', { ascending: true });

    if (error) {
      logger.error('[TranscriptRepository] Error finding partial chunks', { error: error.message });
      throw new DatabaseError(`Failed to find partial chunks: ${error.message}`);
    }

    logger.debug('[TranscriptRepository] Partial chunks found', { count: data.length });
    return data;
  }

  /**
   * Mark specific chunks as complete (`partial = false`).
   *
   * Called when final STT results arrive to replace their interim versions.
   *
   * @async
   * @param {string}   sessionId - Parent session identifier (for safety).
   * @param {string[]} chunkIds  - Array of `chunk_id` values to mark complete.
   * @returns {Promise<Object[]>} Updated chunk records.
   * @throws {DatabaseError} If the update fails.
   */
  async markChunksAsComplete(sessionId, chunkIds) {
    logger.info('[TranscriptRepository] Marking chunks as complete', {
      session_id: sessionId,
      chunk_ids: chunkIds
    });

    if (!chunkIds || chunkIds.length === 0) {
      return [];
    }

    const result = await withRetry(
      async () => {
        const { data, error } = await supabase
          .from(this.table)
          .update({ partial: false })
          .eq('session_id', sessionId)
          .in('chunk_id', chunkIds)
          .select();

        if (error) {
          logger.error('[TranscriptRepository] Error marking chunks complete', { error: error.message });
          throw new DatabaseError(`Failed to mark chunks complete: ${error.message}`);
        }

        return data;
      },
      { maxAttempts: 3, operationName: 'TranscriptRepository.markChunksAsComplete' }
    );

    logger.info('[TranscriptRepository] Chunks marked complete', { count: result.length });
    return result;
  }

  // ---------------------------------------------------------------------------
  // COUNTING
  // ---------------------------------------------------------------------------

  /**
   * Get the total number of chunks for a session.
   *
   * Uses a count-only query (`head: true`) for efficiency.
   *
   * @async
   * @param {string} sessionId - The parent session identifier.
   * @returns {Promise<number>} Total chunk count.
   * @throws {DatabaseError} If the query fails.
   */
  async getChunkCount(sessionId) {
    logger.debug('[TranscriptRepository] Getting chunk count', { session_id: sessionId });

    const { count, error } = await supabase
      .from(this.table)
      .select('id', { count: 'exact', head: true })
      .eq('session_id', sessionId);

    if (error) {
      logger.error('[TranscriptRepository] Error getting chunk count', { error: error.message });
      throw new DatabaseError(`Failed to get chunk count for session ${sessionId}: ${error.message}`);
    }

    logger.debug('[TranscriptRepository] Chunk count', { session_id: sessionId, count });
    return count;
  }

  // ---------------------------------------------------------------------------
  // RANGE QUERY
  // ---------------------------------------------------------------------------

  /**
   * Retrieve chunks within a sequence number range (inclusive).
   *
   * Useful for replaying a specific segment of the interview or for
   * fetching a window of context for the AI interviewer.
   *
   * @async
   * @param {string} sessionId - Parent session identifier.
   * @param {number} startSeq  - Start of sequence range (inclusive).
   * @param {number} endSeq    - End of sequence range (inclusive).
   * @returns {Promise<Object[]>} Array of chunk records ordered by sequence.
   * @throws {DatabaseError} If the query fails.
   */
  async findBySequenceRange(sessionId, startSeq, endSeq) {
    logger.debug('[TranscriptRepository] Finding chunks by sequence range', {
      session_id: sessionId,
      start: startSeq,
      end: endSeq
    });

    const { data, error } = await supabase
      .from(this.table)
      .select('*')
      .eq('session_id', sessionId)
      .gte('sequence_number', startSeq)
      .lte('sequence_number', endSeq)
      .order('sequence_number', { ascending: true });

    if (error) {
      logger.error('[TranscriptRepository] Error finding chunks by range', { error: error.message });
      throw new DatabaseError(
        `Failed to find chunks in range [${startSeq}, ${endSeq}] for session ${sessionId}: ${error.message}`
      );
    }

    logger.debug('[TranscriptRepository] Chunks found in range', { count: data.length });
    return data;
  }
}

/**
 * Singleton instance of {@link TranscriptRepository}.
 * @type {TranscriptRepository}
 */
module.exports = new TranscriptRepository();
