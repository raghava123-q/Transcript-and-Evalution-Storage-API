/**
 * @fileoverview Session Service - Business logic layer for interview session management.
 *
 * Orchestrates all operations related to interview sessions including creation,
 * retrieval, status transitions, finalization, and crash recovery. Acts as the
 * single source of truth for session lifecycle rules and validation.
 *
 * @module services/sessionService
 * @requires crypto
 * @requires repositories/sessionRepository
 * @requires repositories/transcriptRepository
 * @requires repositories/evaluationRepository
 * @requires utils/logger
 * @requires utils/errors
 * @requires config/constants
 * @requires helpers/transcript
 * @requires utils/compression
 */

'use strict';

const crypto = require('crypto');
const sessionRepository = require('../repositories/sessionRepository');
const transcriptRepository = require('../repositories/transcriptRepository');
const evaluationRepository = require('../repositories/evaluationRepository');
const logger = require('../utils/logger');
const { AppError, NotFoundError, ValidationError, ConflictError } = require('../utils/errors');
const { SESSION_STATUS, SPEAKER_TYPES } = require('../config/constants');
const {
  reconstructTranscript,
  validateChunkSequence,
  mergePartialChunks,
  formatTranscriptText,
  detectDuplicateChunks
} = require('../helpers/transcript');
const { compressTranscript, decompressTranscript, shouldCompress } = require('../utils/compression');

/**
 * Defines valid status transitions for sessions.
 * Each key is a current status, and its value is an array of statuses it can transition to.
 *
 * Flow: initialized -> in_progress -> paused/completed -> finalized
 *       paused can resume to in_progress or skip to completed
 *
 * @constant {Object<string, string[]>}
 */
const VALID_STATUS_TRANSITIONS = {
  [SESSION_STATUS.INITIALIZED]: [SESSION_STATUS.IN_PROGRESS],
  [SESSION_STATUS.IN_PROGRESS]: [SESSION_STATUS.PAUSED, SESSION_STATUS.COMPLETED],
  [SESSION_STATUS.PAUSED]: [SESSION_STATUS.IN_PROGRESS, SESSION_STATUS.COMPLETED],
  [SESSION_STATUS.COMPLETED]: [SESSION_STATUS.FINALIZED],
};

/**
 * Fields that are allowed to be updated on a session after creation.
 * Structural fields like session_id, candidate_id, status are excluded
 * to prevent accidental corruption of session identity or lifecycle.
 *
 * @constant {string[]}
 */
const ALLOWED_UPDATE_FIELDS = ['metadata', 'memory_context', 'interviewer_type', 'interview_role'];

/**
 * Service class encapsulating all business logic for interview session management.
 *
 * Responsibilities:
 * - Session CRUD with validation guards
 * - Status transition enforcement (state machine)
 * - Session finalization (transcript reconstruction, compression, duration calc)
 * - Crash/disconnect recovery with gap analysis
 *
 * @class SessionService
 */
class SessionService {
  /**
   * Creates a new interview session with a unique session ID and initial state.
   *
   * Business rules:
   * - Generates a unique session_id in the format 'sess_<uuid>'
   * - Sets initial status to INITIALIZED
   * - Records started_at timestamp
   * - candidate_id, interviewer_type, and interview_role are required
   *
   * @async
   * @param {Object} data - Session creation payload.
   * @param {string} data.candidate_id - Unique identifier of the candidate.
   * @param {string} data.interviewer_type - Type of AI interviewer (e.g., 'technical', 'behavioral').
   * @param {string} data.interview_role - Target role for the interview (e.g., 'backend_engineer').
   * @param {Object} [data.metadata={}] - Optional key-value metadata for the session.
   * @param {Object} [data.memory_context={}] - Optional initial memory/context for the AI.
   * @returns {Promise<Object>} The newly created session record.
   * @throws {ValidationError} If required fields (candidate_id, interviewer_type, interview_role) are missing.
   * @throws {AppError} If the repository layer fails to persist the session.
   *
   * @example
   * const session = await sessionService.createSession({
   *   candidate_id: 'cand_123',
   *   interviewer_type: 'technical',
   *   interview_role: 'backend_engineer',
   *   metadata: { source: 'web_app' }
   * });
   */
  async createSession(data) {
    logger.info('SessionService.createSession: Initiating new session creation', {
      candidate_id: data?.candidate_id,
      interviewer_type: data?.interviewer_type,
    });

    // --- Validate required fields ---
    if (!data || !data.candidate_id) {
      throw new ValidationError('candidate_id is required to create a session');
    }
    if (!data.interviewer_type) {
      throw new ValidationError('interviewer_type is required to create a session');
    }
    if (!data.interview_role) {
      throw new ValidationError('interview_role is required to create a session');
    }

    // --- Build session record with generated identifiers and defaults ---
    const sessionData = {
      session_id: `sess_${crypto.randomUUID()}`,
      candidate_id: data.candidate_id,
      interviewer_type: data.interviewer_type,
      interview_role: data.interview_role,
      status: SESSION_STATUS.INITIALIZED,
      started_at: new Date().toISOString(),
      metadata: data.metadata || {},
      memory_context: data.memory_context || {},
    };

    const createdSession = await sessionRepository.create(sessionData);

    logger.info('SessionService.createSession: Session created successfully', {
      session_id: createdSession.session_id,
    });

    return createdSession;
  }

  /**
   * Retrieves a session by its ID, enriched with summary info (chunk count, evaluation existence).
   *
   * This is the standard "get" that controllers should call for single-session views.
   * It avoids loading full transcript/evaluation data — only counts and flags are included
   * to keep the response lightweight for list/detail views.
   *
   * @async
   * @param {string} sessionId - The unique session_id (e.g., 'sess_abc-123').
   * @returns {Promise<Object>} Session object augmented with `summary` containing:
   *   - {number} chunkCount - Total number of transcript chunks recorded.
   *   - {boolean} hasEvaluation - Whether an evaluation record exists for this session.
   * @throws {NotFoundError} If no session exists with the given sessionId.
   *
   * @example
   * const session = await sessionService.getSession('sess_abc-123');
   * // session.summary.chunkCount => 42
   * // session.summary.hasEvaluation => true
   */
  async getSession(sessionId) {
    logger.info('SessionService.getSession: Retrieving session', { session_id: sessionId });

    const session = await sessionRepository.findBySessionId(sessionId);
    if (!session) {
      throw new NotFoundError(`Session not found: ${sessionId}`);
    }

    // --- Enrich with lightweight summary data (no full payloads) ---
    const [chunkCount, evaluation] = await Promise.all([
      transcriptRepository.countBySessionId(sessionId),
      evaluationRepository.findBySessionId(sessionId),
    ]);

    session.summary = {
      chunkCount,
      hasEvaluation: !!evaluation,
    };

    logger.info('SessionService.getSession: Session retrieved', {
      session_id: sessionId,
      chunkCount,
      hasEvaluation: !!evaluation,
    });

    return session;
  }

  /**
   * Retrieves a complete session view: session record, all transcript chunks with
   * reconstructed full text, and evaluation data.
   *
   * This is an expensive operation intended for export/review screens, not for
   * frequent polling. The full transcript is reconstructed from ordered chunks,
   * with statistics computed (speaker breakdown, word count, etc.).
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @returns {Promise<Object>} Full session object:
   *   - {Object} session - The session record.
   *   - {Object} transcript - Transcript data:
   *     - {Array<Object>} chunks - All transcript chunks ordered by sequence_number.
   *     - {string} fullText - Reconstructed readable transcript text.
   *     - {Object} stats - Chunk statistics (totalChunks, partialChunks, speakers).
   *   - {Object|null} evaluation - The evaluation record or null if none exists.
   * @throws {NotFoundError} If no session exists with the given sessionId.
   *
   * @example
   * const full = await sessionService.getFullSession('sess_abc-123');
   * console.log(full.transcript.fullText);
   * console.log(full.transcript.stats.totalChunks);
   */
  async getFullSession(sessionId) {
    logger.info('SessionService.getFullSession: Loading complete session data', {
      session_id: sessionId,
    });

    const session = await sessionRepository.findBySessionId(sessionId);
    if (!session) {
      throw new NotFoundError(`Session not found: ${sessionId}`);
    }

    // --- Parallel-fetch transcript chunks and evaluation for performance ---
    const [chunks, evaluation] = await Promise.all([
      transcriptRepository.findBySessionId(sessionId, { orderBy: 'sequence_number', order: 'asc' }),
      evaluationRepository.findBySessionId(sessionId),
    ]);

    // --- Reconstruct full transcript from ordered chunks ---
    const fullText = reconstructTranscript(chunks);

    // --- Compute transcript statistics ---
    const partialChunks = chunks.filter((c) => c.partial === true);
    const speakerSet = new Set(chunks.map((c) => c.speaker));

    const stats = {
      totalChunks: chunks.length,
      partialChunks: partialChunks.length,
      speakers: Array.from(speakerSet),
    };

    logger.info('SessionService.getFullSession: Complete session loaded', {
      session_id: sessionId,
      totalChunks: stats.totalChunks,
      hasEvaluation: !!evaluation,
    });

    return {
      session,
      transcript: {
        chunks,
        fullText,
        stats,
      },
      evaluation: evaluation || null,
    };
  }

  /**
   * Updates allowed fields on an existing session.
   *
   * Business rules:
   * - Only the fields in ALLOWED_UPDATE_FIELDS can be modified.
   * - Sessions in FINALIZED status are immutable — updates are rejected.
   * - Unknown/disallowed fields in updateData are silently stripped.
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @param {Object} updateData - Key-value pairs of fields to update.
   * @param {Object} [updateData.metadata] - Updated metadata object.
   * @param {Object} [updateData.memory_context] - Updated memory context for the AI.
   * @param {string} [updateData.interviewer_type] - Updated interviewer type.
   * @param {string} [updateData.interview_role] - Updated interview role.
   * @returns {Promise<Object>} The updated session record.
   * @throws {NotFoundError} If no session exists with the given sessionId.
   * @throws {ConflictError} If the session is already finalized.
   * @throws {ValidationError} If no valid update fields are provided.
   *
   * @example
   * const updated = await sessionService.updateSession('sess_abc-123', {
   *   metadata: { note: 'rescheduled' },
   *   interview_role: 'frontend_engineer',
   * });
   */
  async updateSession(sessionId, updateData) {
    logger.info('SessionService.updateSession: Updating session', {
      session_id: sessionId,
      fields: Object.keys(updateData || {}),
    });

    const session = await sessionRepository.findBySessionId(sessionId);
    if (!session) {
      throw new NotFoundError(`Session not found: ${sessionId}`);
    }

    // --- Finalized sessions are immutable ---
    if (session.status === SESSION_STATUS.FINALIZED) {
      throw new ConflictError('Cannot update a finalized session. Session data is locked.');
    }

    // --- Filter to only allowed update fields to prevent status/id tampering ---
    const sanitizedUpdate = {};
    for (const field of ALLOWED_UPDATE_FIELDS) {
      if (updateData[field] !== undefined) {
        sanitizedUpdate[field] = updateData[field];
      }
    }

    if (Object.keys(sanitizedUpdate).length === 0) {
      throw new ValidationError(
        `No valid fields to update. Allowed fields: ${ALLOWED_UPDATE_FIELDS.join(', ')}`
      );
    }

    const updatedSession = await sessionRepository.updateBySessionId(sessionId, sanitizedUpdate);

    logger.info('SessionService.updateSession: Session updated successfully', {
      session_id: sessionId,
      updatedFields: Object.keys(sanitizedUpdate),
    });

    return updatedSession;
  }

  /**
   * Soft-deletes a session by setting is_deleted = true.
   *
   * Business rules:
   * - Sessions in IN_PROGRESS status cannot be deleted — they must be paused first
   *   to ensure no data loss from active recording.
   * - This is a soft delete; the record remains in the database for audit purposes.
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @returns {Promise<Object>} Confirmation object with deleted session_id and timestamp.
   * @throws {NotFoundError} If no session exists with the given sessionId.
   * @throws {ConflictError} If the session is currently in_progress.
   *
   * @example
   * const result = await sessionService.deleteSession('sess_abc-123');
   * // { message: 'Session soft-deleted successfully', session_id: 'sess_abc-123', deleted_at: '...' }
   */
  async deleteSession(sessionId) {
    logger.info('SessionService.deleteSession: Soft-deleting session', { session_id: sessionId });

    const session = await sessionRepository.findBySessionId(sessionId);
    if (!session) {
      throw new NotFoundError(`Session not found: ${sessionId}`);
    }

    // --- Prevent deletion of active sessions to avoid data loss ---
    if (session.status === SESSION_STATUS.IN_PROGRESS) {
      throw new ConflictError(
        'Cannot delete an in-progress session. Pause the session first before deleting.'
      );
    }

    await sessionRepository.updateBySessionId(sessionId, { is_deleted: true });

    logger.info('SessionService.deleteSession: Session soft-deleted', { session_id: sessionId });

    return {
      message: 'Session soft-deleted successfully',
      session_id: sessionId,
      deleted_at: new Date().toISOString(),
    };
  }

  /**
   * Finalizes a session: reconstructs the complete transcript, compresses it if
   * needed, calculates duration, and locks the session into FINALIZED status.
   *
   * This is the terminal operation in the session lifecycle. Once finalized,
   * the session and its data become immutable.
   *
   * Business rules:
   * - Session must be in COMPLETED or PAUSED status to finalize.
   * - All partial chunks are merged before the final transcript is built.
   * - The transcript is compressed if it exceeds the size threshold.
   * - Duration is calculated as the difference between started_at and now.
   * - Status is set to FINALIZED, ended_at is recorded.
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @returns {Promise<Object>} The finalized session record including final_transcript and duration.
   * @throws {NotFoundError} If no session exists with the given sessionId.
   * @throws {ConflictError} If the session is not in a finalizable status (completed/paused).
   * @throws {AppError} If transcript reconstruction or compression fails.
   *
   * @example
   * const finalized = await sessionService.finalizeSession('sess_abc-123');
   * console.log(finalized.duration); // duration in seconds
   * console.log(finalized.status);   // 'finalized'
   */
  async finalizeSession(sessionId) {
    logger.info('SessionService.finalizeSession: Starting session finalization', {
      session_id: sessionId,
    });

    const session = await sessionRepository.findBySessionId(sessionId);
    if (!session) {
      throw new NotFoundError(`Session not found: ${sessionId}`);
    }

    // --- Only completed or paused sessions can be finalized ---
    const finalizableStatuses = [SESSION_STATUS.COMPLETED, SESSION_STATUS.PAUSED];
    if (!finalizableStatuses.includes(session.status)) {
      throw new ConflictError(
        `Cannot finalize session with status '${session.status}'. Session must be completed or paused.`
      );
    }

    // --- Step 1: Retrieve all transcript chunks ordered by sequence ---
    const chunks = await transcriptRepository.findBySessionId(sessionId, {
      orderBy: 'sequence_number',
      order: 'asc',
    });

    logger.info('SessionService.finalizeSession: Merging partial chunks', {
      session_id: sessionId,
      totalChunks: chunks.length,
    });

    // --- Step 2: Merge partial (streaming) chunks into complete entries ---
    const mergedChunks = mergePartialChunks(chunks);

    // --- Step 3: Reconstruct the full transcript text from merged chunks ---
    let finalTranscript = reconstructTranscript(mergedChunks);

    // --- Step 4: Compress the transcript if it exceeds the size threshold ---
    if (shouldCompress(finalTranscript)) {
      logger.info('SessionService.finalizeSession: Compressing large transcript', {
        session_id: sessionId,
        originalLength: finalTranscript.length,
      });
      finalTranscript = compressTranscript(finalTranscript);
    }

    // --- Step 5: Calculate interview duration from started_at to now ---
    const now = new Date();
    const startedAt = new Date(session.started_at);
    const durationSeconds = Math.round((now.getTime() - startedAt.getTime()) / 1000);

    // --- Step 6: Persist finalization data ---
    const finalizedSession = await sessionRepository.updateBySessionId(sessionId, {
      status: SESSION_STATUS.FINALIZED,
      final_transcript: finalTranscript,
      duration: durationSeconds,
      ended_at: now.toISOString(),
    });

    logger.info('SessionService.finalizeSession: Session finalized successfully', {
      session_id: sessionId,
      duration: durationSeconds,
      transcriptLength: finalTranscript.length,
    });

    return finalizedSession;
  }

  /**
   * Transitions a session to a new status after validating the transition is allowed.
   *
   * Enforces a strict state machine:
   *   initialized  → in_progress
   *   in_progress   → paused | completed
   *   paused        → in_progress | completed
   *   completed     → finalized
   *
   * Invalid transitions (e.g., initialized → finalized) are rejected.
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @param {string} newStatus - The desired target status.
   * @returns {Promise<Object>} The session record with the updated status.
   * @throws {NotFoundError} If no session exists with the given sessionId.
   * @throws {ValidationError} If the requested transition is not allowed.
   *
   * @example
   * await sessionService.updateSessionStatus('sess_abc-123', 'in_progress');
   */
  async updateSessionStatus(sessionId, newStatus) {
    logger.info('SessionService.updateSessionStatus: Status transition requested', {
      session_id: sessionId,
      newStatus,
    });

    const session = await sessionRepository.findBySessionId(sessionId);
    if (!session) {
      throw new NotFoundError(`Session not found: ${sessionId}`);
    }

    const currentStatus = session.status;
    const allowedTransitions = VALID_STATUS_TRANSITIONS[currentStatus];

    // --- Enforce state machine: reject invalid transitions ---
    if (!allowedTransitions || !allowedTransitions.includes(newStatus)) {
      throw new ValidationError(
        `Invalid status transition: '${currentStatus}' → '${newStatus}'. ` +
          `Allowed transitions from '${currentStatus}': [${(allowedTransitions || []).join(', ')}]`
      );
    }

    const updatedSession = await sessionRepository.updateBySessionId(sessionId, {
      status: newStatus,
    });

    logger.info('SessionService.updateSessionStatus: Status updated', {
      session_id: sessionId,
      previousStatus: currentStatus,
      newStatus,
    });

    return updatedSession;
  }

  /**
   * Performs crash/disconnect recovery analysis for a session.
   *
   * When a client loses connection or the system crashes mid-interview, this method
   * inspects the session's transcript chunks to:
   * 1. Validate the chunk sequence for gaps (missing sequence numbers).
   * 2. Identify partial (incomplete) chunks from interrupted streaming.
   * 3. Attempt to merge consecutive partial chunks from the same speaker.
   * 4. Generate actionable recommendations for the caller.
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @returns {Promise<Object>} Recovery report containing:
   *   - {Object} session - The session record.
   *   - {number} recoveredChunks - Count of successfully recovered (merged) chunks.
   *   - {number[]} missingSequences - Array of missing sequence numbers.
   *   - {Array<Object>} partialChunks - Chunks still marked as partial after merge.
   *   - {string[]} recommendations - Human-readable recovery guidance.
   * @throws {NotFoundError} If no session exists with the given sessionId.
   *
   * @example
   * const report = await sessionService.recoverSession('sess_abc-123');
   * if (report.missingSequences.length > 0) {
   *   console.warn('Data loss detected:', report.missingSequences);
   * }
   */
  async recoverSession(sessionId) {
    logger.info('SessionService.recoverSession: Starting recovery analysis', {
      session_id: sessionId,
    });

    const session = await sessionRepository.findBySessionId(sessionId);
    if (!session) {
      throw new NotFoundError(`Session not found: ${sessionId}`);
    }

    // --- Step 1: Retrieve all chunks ordered by sequence ---
    const chunks = await transcriptRepository.findBySessionId(sessionId, {
      orderBy: 'sequence_number',
      order: 'asc',
    });

    // --- Step 2: Validate chunk sequence continuity (detect gaps) ---
    const sequenceValidation = validateChunkSequence(chunks);
    const missingSequences = sequenceValidation.missingSequences || [];

    // --- Step 3: Identify remaining partial chunks ---
    const partialChunks = chunks.filter((c) => c.partial === true);

    // --- Step 4: Attempt to merge consecutive partials from the same speaker ---
    const mergedChunks = mergePartialChunks(chunks);
    const recoveredChunks = chunks.length - mergedChunks.length;

    // --- Step 5: Generate actionable recommendations ---
    const recommendations = [];

    if (missingSequences.length > 0) {
      recommendations.push(
        `Found ${missingSequences.length} missing sequence(s): [${missingSequences.join(', ')}]. ` +
          'Possible data loss during network interruption. Consider requesting retransmission.'
      );
    }

    if (partialChunks.length > 0) {
      recommendations.push(
        `Found ${partialChunks.length} partial chunk(s) that could not be merged. ` +
          'These may represent interrupted speech segments. Review and manually complete if possible.'
      );
    }

    if (session.status === SESSION_STATUS.IN_PROGRESS) {
      recommendations.push(
        'Session is still marked as in_progress. Consider pausing or completing the session ' +
          'if the interview cannot be resumed.'
      );
    }

    if (missingSequences.length === 0 && partialChunks.length === 0) {
      recommendations.push(
        'No data integrity issues detected. Session transcript is complete and consistent.'
      );
    }

    logger.info('SessionService.recoverSession: Recovery analysis complete', {
      session_id: sessionId,
      recoveredChunks,
      missingSequences: missingSequences.length,
      partialChunks: partialChunks.length,
      recommendations: recommendations.length,
    });

    return {
      session,
      recoveredChunks,
      missingSequences,
      partialChunks,
      recommendations,
    };
  }
}

/**
 * Singleton instance of SessionService.
 * Use this exported instance across the application to ensure consistent
 * state and avoid unnecessary object creation.
 *
 * @type {SessionService}
 */
module.exports = new SessionService();
