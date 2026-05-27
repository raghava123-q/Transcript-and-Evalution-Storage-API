/**
 * @fileoverview Transcript Service - Business logic layer for transcript chunk management.
 *
 * Handles all operations related to interview transcript data: saving batches of
 * chunks, appending individual chunks during live recording, pagination/filtering,
 * full transcript reconstruction, partial chunk recovery, and statistical analysis.
 *
 * Transcript chunks arrive from the real-time speech-to-text pipeline and may be
 * partial (streaming intermediate results) or complete (final recognized text).
 * This service manages the complexity of ordering, deduplication, and merging.
 *
 * @module services/transcriptService
 * @requires crypto
 * @requires repositories/sessionRepository
 * @requires repositories/transcriptRepository
 * @requires utils/logger
 * @requires utils/errors
 * @requires config/constants
 * @requires helpers/transcript
 */

'use strict';

const crypto = require('crypto');
const sessionRepository = require('../repositories/sessionRepository');
const transcriptRepository = require('../repositories/transcriptRepository');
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

/**
 * Service class encapsulating all business logic for transcript chunk management.
 *
 * Responsibilities:
 * - Batch chunk saving with duplicate detection
 * - Single chunk appending with auto-sequencing
 * - Paginated retrieval with filtering
 * - Full transcript reconstruction from ordered chunks
 * - Partial chunk recovery and merging
 * - Statistical analysis of transcript data
 *
 * @class TranscriptService
 */
class TranscriptService {
  /**
   * Saves a batch of transcript chunks for a session.
   *
   * Business rules:
   * - Session must exist and must NOT be in FINALIZED status (data is locked).
   * - Duplicate detection runs against existing chunks in the database to prevent
   *   re-saving chunks that were already persisted (e.g., from client retries).
   * - Sequence numbers are auto-assigned starting from (maxExisting + 1) for any
   *   chunks that don't already have a sequence_number.
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @param {Array<Object>} chunks - Array of chunk objects to save.
   * @param {string} chunks[].speaker - Speaker identifier ('ai' or 'candidate').
   * @param {string} chunks[].text - The transcribed text content.
   * @param {number} chunks[].timestamp - Audio timestamp (seconds) for this chunk.
   * @param {number} [chunks[].confidence] - STT confidence score (0-1).
   * @param {boolean} [chunks[].partial=false] - Whether this is a streaming partial result.
   * @returns {Promise<Object>} Result object:
   *   - {number} saved - Number of chunks successfully saved.
   *   - {number} duplicates - Number of duplicate chunks skipped.
   *   - {number} totalChunks - Total chunk count for this session after save.
   * @throws {ValidationError} If sessionId is missing or chunks array is empty/invalid.
   * @throws {NotFoundError} If no session exists with the given sessionId.
   * @throws {ConflictError} If the session is finalized.
   *
   * @example
   * const result = await transcriptService.saveTranscript('sess_abc-123', [
   *   { speaker: 'ai', text: 'Tell me about yourself.', timestamp: 0.0 },
   *   { speaker: 'candidate', text: 'I have 5 years of experience...', timestamp: 3.2 }
   * ]);
   * // result => { saved: 2, duplicates: 0, totalChunks: 2 }
   */
  async saveTranscript(sessionId, chunks) {
    logger.info('TranscriptService.saveTranscript: Saving chunk batch', {
      session_id: sessionId,
      chunkCount: chunks?.length,
    });

    // --- Input validation ---
    if (!sessionId) {
      throw new ValidationError('sessionId is required');
    }
    if (!Array.isArray(chunks) || chunks.length === 0) {
      throw new ValidationError('chunks must be a non-empty array');
    }

    // --- Validate session exists and is not locked ---
    const session = await sessionRepository.findBySessionId(sessionId);
    if (!session) {
      throw new NotFoundError(`Session not found: ${sessionId}`);
    }
    if (session.status === SESSION_STATUS.FINALIZED) {
      throw new ConflictError(
        'Cannot save transcript chunks to a finalized session. Session data is locked.'
      );
    }

    // --- Fetch existing chunks for duplicate detection and sequence numbering ---
    const existingChunks = await transcriptRepository.findBySessionId(sessionId, {
      orderBy: 'sequence_number',
      order: 'asc',
    });

    // --- Detect duplicates by comparing against existing chunks ---
    const duplicateIndices = detectDuplicateChunks(chunks, existingChunks);
    const newChunks = chunks.filter((_, index) => !duplicateIndices.includes(index));

    if (newChunks.length === 0) {
      logger.info('TranscriptService.saveTranscript: All chunks are duplicates, nothing to save', {
        session_id: sessionId,
        duplicates: chunks.length,
      });
      const totalChunks = await transcriptRepository.countBySessionId(sessionId);
      return { saved: 0, duplicates: chunks.length, totalChunks };
    }

    // --- Auto-assign sequence numbers starting after the current maximum ---
    const maxSequence = existingChunks.length > 0
      ? Math.max(...existingChunks.map((c) => c.sequence_number))
      : 0;

    const chunksToSave = newChunks.map((chunk, index) => ({
      session_id: sessionId,
      chunk_id: chunk.chunk_id || `chunk_${sessionId}_${maxSequence + index + 1}`,
      speaker: chunk.speaker,
      text: chunk.text,
      timestamp: chunk.timestamp,
      confidence: chunk.confidence !== undefined ? chunk.confidence : null,
      partial: chunk.partial || false,
      sequence_number: chunk.sequence_number !== undefined
        ? chunk.sequence_number
        : maxSequence + index + 1,
    }));

    // --- Persist the validated, non-duplicate chunks ---
    await transcriptRepository.bulkCreate(chunksToSave);

    const totalChunks = await transcriptRepository.countBySessionId(sessionId);

    logger.info('TranscriptService.saveTranscript: Batch save complete', {
      session_id: sessionId,
      saved: chunksToSave.length,
      duplicates: duplicateIndices.length,
      totalChunks,
    });

    return {
      saved: chunksToSave.length,
      duplicates: duplicateIndices.length,
      totalChunks,
    };
  }

  /**
   * Appends a single transcript chunk to a session during live recording.
   *
   * Business rules:
   * - Session must be in IN_PROGRESS status (active recording).
   * - Sequence number is auto-assigned as (current max + 1).
   * - chunk_id is auto-generated if not provided (format: 'chunk_<sessionId>_<seq>').
   * - Duplicate detection prevents saving the same chunk twice (e.g., client retry).
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @param {Object} chunkData - The chunk to append.
   * @param {string} chunkData.speaker - Speaker identifier ('ai' or 'candidate').
   * @param {string} chunkData.text - The transcribed text content.
   * @param {number} chunkData.timestamp - Audio timestamp for this chunk.
   * @param {number} [chunkData.confidence] - STT confidence score (0-1).
   * @param {boolean} [chunkData.partial=false] - Whether this is a streaming partial result.
   * @param {string} [chunkData.chunk_id] - Optional pre-assigned chunk ID.
   * @returns {Promise<Object>} The saved chunk record.
   * @throws {ValidationError} If sessionId or required chunk fields are missing.
   * @throws {NotFoundError} If no session exists with the given sessionId.
   * @throws {ConflictError} If the session is not in_progress, or if the chunk is a duplicate.
   *
   * @example
   * const chunk = await transcriptService.appendChunk('sess_abc-123', {
   *   speaker: 'candidate',
   *   text: 'I worked on microservices architecture...',
   *   timestamp: 45.7,
   *   confidence: 0.95
   * });
   */
  async appendChunk(sessionId, chunkData) {
    logger.info('TranscriptService.appendChunk: Appending chunk', {
      session_id: sessionId,
      speaker: chunkData?.speaker,
    });

    // --- Input validation ---
    if (!sessionId) {
      throw new ValidationError('sessionId is required');
    }
    if (!chunkData || !chunkData.speaker || !chunkData.text || chunkData.timestamp === undefined) {
      throw new ValidationError('Chunk must include speaker, text, and timestamp');
    }

    // --- Validate session is actively recording ---
    const session = await sessionRepository.findBySessionId(sessionId);
    if (!session) {
      throw new NotFoundError(`Session not found: ${sessionId}`);
    }
    if (session.status !== SESSION_STATUS.IN_PROGRESS) {
      throw new ConflictError(
        `Cannot append chunks to session with status '${session.status}'. ` +
          'Session must be in_progress.'
      );
    }

    // --- Auto-assign sequence number ---
    const maxSequence = await transcriptRepository.getMaxSequenceNumber(sessionId);
    const sequenceNumber = (maxSequence || 0) + 1;

    // --- Generate chunk_id if not provided ---
    const chunkId = chunkData.chunk_id || `chunk_${sessionId}_${sequenceNumber}`;

    // --- Duplicate detection: check if this chunk_id already exists ---
    const existingChunk = await transcriptRepository.findByChunkId(chunkId);
    if (existingChunk) {
      throw new ConflictError(`Duplicate chunk detected: chunk_id '${chunkId}' already exists`);
    }

    // --- Build and persist the chunk ---
    const chunkToSave = {
      session_id: sessionId,
      chunk_id: chunkId,
      speaker: chunkData.speaker,
      text: chunkData.text,
      timestamp: chunkData.timestamp,
      confidence: chunkData.confidence !== undefined ? chunkData.confidence : null,
      partial: chunkData.partial || false,
      sequence_number: sequenceNumber,
    };

    const savedChunk = await transcriptRepository.create(chunkToSave);

    logger.info('TranscriptService.appendChunk: Chunk appended successfully', {
      session_id: sessionId,
      chunk_id: savedChunk.chunk_id,
      sequence_number: sequenceNumber,
    });

    return savedChunk;
  }

  /**
   * Retrieves transcript chunks for a session with pagination and filtering support.
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @param {Object} [options={}] - Query options.
   * @param {number} [options.page=1] - Page number (1-indexed).
   * @param {number} [options.limit=50] - Maximum chunks per page.
   * @param {boolean} [options.partialOnly=false] - If true, return only partial chunks.
   * @returns {Promise<Object>} Result object:
   *   - {Array<Object>} chunks - The transcript chunks for the requested page.
   *   - {Object} pagination - Pagination metadata (page, limit, totalChunks, totalPages).
   *   - {Object} stats - Summary stats (totalChunks, partialChunks, speakers).
   * @throws {NotFoundError} If no session exists with the given sessionId.
   *
   * @example
   * const result = await transcriptService.getTranscript('sess_abc-123', {
   *   page: 1,
   *   limit: 20,
   *   partialOnly: false
   * });
   */
  async getTranscript(sessionId, options = {}) {
    logger.info('TranscriptService.getTranscript: Retrieving transcript', {
      session_id: sessionId,
      options,
    });

    // --- Validate session exists ---
    const session = await sessionRepository.findBySessionId(sessionId);
    if (!session) {
      throw new NotFoundError(`Session not found: ${sessionId}`);
    }

    // --- Parse pagination parameters with safe defaults ---
    const page = Math.max(1, parseInt(options.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(options.limit, 10) || 50));
    const offset = (page - 1) * limit;
    const partialOnly = options.partialOnly === true;

    // --- Build query options ---
    const queryOptions = {
      orderBy: 'sequence_number',
      order: 'asc',
      limit,
      offset,
    };

    // --- Apply partial filter if requested ---
    if (partialOnly) {
      queryOptions.filter = { partial: true };
    }

    // --- Fetch chunks and total count in parallel ---
    const [chunks, totalChunks] = await Promise.all([
      transcriptRepository.findBySessionId(sessionId, queryOptions),
      transcriptRepository.countBySessionId(sessionId, partialOnly ? { partial: true } : {}),
    ]);

    // --- Compute stats from the full dataset (not just current page) ---
    const allChunks = await transcriptRepository.findBySessionId(sessionId, {
      orderBy: 'sequence_number',
      order: 'asc',
    });
    const partialChunks = allChunks.filter((c) => c.partial === true);
    const speakerSet = new Set(allChunks.map((c) => c.speaker));

    const totalPages = Math.ceil(totalChunks / limit);

    logger.info('TranscriptService.getTranscript: Transcript retrieved', {
      session_id: sessionId,
      returnedChunks: chunks.length,
      totalChunks,
      page,
    });

    return {
      chunks,
      pagination: {
        page,
        limit,
        totalChunks,
        totalPages,
      },
      stats: {
        totalChunks: allChunks.length,
        partialChunks: partialChunks.length,
        speakers: Array.from(speakerSet),
      },
    };
  }

  /**
   * Retrieves and reconstructs the full transcript as readable text.
   *
   * Performs chunk sequence validation, merges partial chunks, and formats
   * the output as a human-readable conversation transcript.
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @returns {Promise<Object>} Reconstructed transcript:
   *   - {string} fullText - The complete transcript as formatted text.
   *   - {Array<Object>} chunks - All chunks after merging, ordered by sequence.
   *   - {Object} stats - Statistics about the reconstruction:
   *     - {number} totalChunks - Total chunk count after merging.
   *     - {number} mergedPartials - Number of partial chunks that were merged.
   *     - {boolean} hasSequenceGaps - Whether any sequence gaps were detected.
   *     - {number[]} missingSequences - List of missing sequence numbers.
   * @throws {NotFoundError} If no session exists with the given sessionId.
   *
   * @example
   * const transcript = await transcriptService.getReconstructedTranscript('sess_abc-123');
   * console.log(transcript.fullText);
   * // AI: Tell me about yourself.
   * // Candidate: I have 5 years of experience...
   */
  async getReconstructedTranscript(sessionId) {
    logger.info('TranscriptService.getReconstructedTranscript: Reconstructing transcript', {
      session_id: sessionId,
    });

    // --- Validate session exists ---
    const session = await sessionRepository.findBySessionId(sessionId);
    if (!session) {
      throw new NotFoundError(`Session not found: ${sessionId}`);
    }

    // --- Retrieve all chunks in order ---
    const chunks = await transcriptRepository.findBySessionId(sessionId, {
      orderBy: 'sequence_number',
      order: 'asc',
    });

    // --- Validate the chunk sequence for gaps ---
    const sequenceValidation = validateChunkSequence(chunks);

    // --- Merge consecutive partial chunks from the same speaker ---
    const originalCount = chunks.length;
    const mergedChunks = mergePartialChunks(chunks);
    const mergedPartials = originalCount - mergedChunks.length;

    // --- Format as readable transcript text ---
    const fullText = formatTranscriptText(mergedChunks);

    logger.info('TranscriptService.getReconstructedTranscript: Reconstruction complete', {
      session_id: sessionId,
      totalChunks: mergedChunks.length,
      mergedPartials,
      hasGaps: (sequenceValidation.missingSequences || []).length > 0,
    });

    return {
      fullText,
      chunks: mergedChunks,
      stats: {
        totalChunks: mergedChunks.length,
        mergedPartials,
        hasSequenceGaps: (sequenceValidation.missingSequences || []).length > 0,
        missingSequences: sequenceValidation.missingSequences || [],
      },
    };
  }

  /**
   * Recovers partial transcript chunks by merging consecutive partials from
   * the same speaker into complete chunks.
   *
   * Partial chunks are produced by streaming speech-to-text engines that send
   * intermediate results before finalizing. When a session is interrupted,
   * these partials may remain unmerged. This method attempts to clean them up.
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @returns {Promise<Object>} Recovery report:
   *   - {number} totalPartials - Count of partial chunks found before recovery.
   *   - {number} mergedCount - Number of partial chunks successfully merged.
   *   - {number} remainingPartials - Partials still remaining after merge.
   *   - {Array<Object>} mergedChunks - The resulting merged chunk records.
   * @throws {NotFoundError} If no session exists with the given sessionId.
   *
   * @example
   * const report = await transcriptService.recoverPartialChunks('sess_abc-123');
   * console.log(`Merged ${report.mergedCount} partial chunks`);
   */
  async recoverPartialChunks(sessionId) {
    logger.info('TranscriptService.recoverPartialChunks: Starting partial chunk recovery', {
      session_id: sessionId,
    });

    // --- Validate session exists ---
    const session = await sessionRepository.findBySessionId(sessionId);
    if (!session) {
      throw new NotFoundError(`Session not found: ${sessionId}`);
    }

    // --- Retrieve all chunks in sequence order ---
    const allChunks = await transcriptRepository.findBySessionId(sessionId, {
      orderBy: 'sequence_number',
      order: 'asc',
    });

    // --- Identify partial chunks before recovery ---
    const partialsBefore = allChunks.filter((c) => c.partial === true);
    const totalPartials = partialsBefore.length;

    if (totalPartials === 0) {
      logger.info('TranscriptService.recoverPartialChunks: No partial chunks found', {
        session_id: sessionId,
      });
      return {
        totalPartials: 0,
        mergedCount: 0,
        remainingPartials: 0,
        mergedChunks: [],
      };
    }

    // --- Merge consecutive partials from the same speaker ---
    const mergedChunks = mergePartialChunks(allChunks);

    // --- Identify which partials remain after merging ---
    const partialsAfter = mergedChunks.filter((c) => c.partial === true);
    const mergedCount = totalPartials - partialsAfter.length;

    logger.info('TranscriptService.recoverPartialChunks: Recovery complete', {
      session_id: sessionId,
      totalPartials,
      mergedCount,
      remainingPartials: partialsAfter.length,
    });

    return {
      totalPartials,
      mergedCount,
      remainingPartials: partialsAfter.length,
      mergedChunks,
    };
  }

  /**
   * Computes comprehensive statistics for a session's transcript.
   *
   * Provides insights into the transcript composition: chunk counts, speaker
   * breakdown, sequence integrity, time range, and average STT confidence.
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @returns {Promise<Object>} Statistics object:
   *   - {number} totalChunks - Total number of transcript chunks.
   *   - {number} partialCount - Number of chunks still marked as partial.
   *   - {Array<string>} speakers - List of unique speakers in the transcript.
   *   - {number[]} sequenceGaps - Missing sequence numbers (empty if contiguous).
   *   - {Object} timeRange - Time boundaries:
   *     - {number|null} start - Earliest chunk timestamp.
   *     - {number|null} end - Latest chunk timestamp.
   *     - {number} durationSeconds - Difference between end and start.
   *   - {number|null} averageConfidence - Mean confidence across all chunks with confidence data.
   * @throws {NotFoundError} If no session exists with the given sessionId.
   *
   * @example
   * const stats = await transcriptService.getTranscriptStats('sess_abc-123');
   * console.log(`Total chunks: ${stats.totalChunks}`);
   * console.log(`Average confidence: ${stats.averageConfidence}`);
   */
  async getTranscriptStats(sessionId) {
    logger.info('TranscriptService.getTranscriptStats: Computing transcript statistics', {
      session_id: sessionId,
    });

    // --- Validate session exists ---
    const session = await sessionRepository.findBySessionId(sessionId);
    if (!session) {
      throw new NotFoundError(`Session not found: ${sessionId}`);
    }

    // --- Retrieve all chunks ---
    const chunks = await transcriptRepository.findBySessionId(sessionId, {
      orderBy: 'sequence_number',
      order: 'asc',
    });

    // --- Edge case: no chunks exist yet ---
    if (chunks.length === 0) {
      return {
        totalChunks: 0,
        partialCount: 0,
        speakers: [],
        sequenceGaps: [],
        timeRange: { start: null, end: null, durationSeconds: 0 },
        averageConfidence: null,
      };
    }

    // --- Partial chunk count ---
    const partialCount = chunks.filter((c) => c.partial === true).length;

    // --- Unique speakers ---
    const speakers = [...new Set(chunks.map((c) => c.speaker))];

    // --- Sequence gap analysis ---
    const sequenceValidation = validateChunkSequence(chunks);
    const sequenceGaps = sequenceValidation.missingSequences || [];

    // --- Time range from timestamps ---
    const timestamps = chunks.map((c) => parseFloat(c.timestamp)).filter((t) => !isNaN(t));
    const startTimestamp = timestamps.length > 0 ? Math.min(...timestamps) : null;
    const endTimestamp = timestamps.length > 0 ? Math.max(...timestamps) : null;
    const durationSeconds =
      startTimestamp !== null && endTimestamp !== null ? endTimestamp - startTimestamp : 0;

    // --- Average confidence (only chunks that have confidence data) ---
    const confidenceValues = chunks
      .map((c) => parseFloat(c.confidence))
      .filter((v) => !isNaN(v));
    const averageConfidence =
      confidenceValues.length > 0
        ? Math.round(
            (confidenceValues.reduce((sum, val) => sum + val, 0) / confidenceValues.length) * 1000
          ) / 1000
        : null;

    const stats = {
      totalChunks: chunks.length,
      partialCount,
      speakers,
      sequenceGaps,
      timeRange: {
        start: startTimestamp,
        end: endTimestamp,
        durationSeconds: Math.round(durationSeconds * 100) / 100,
      },
      averageConfidence,
    };

    logger.info('TranscriptService.getTranscriptStats: Statistics computed', {
      session_id: sessionId,
      ...stats,
    });

    return stats;
  }
}

/**
 * Singleton instance of TranscriptService.
 * Use this exported instance across the application to ensure consistent
 * behavior and avoid unnecessary object creation.
 *
 * @type {TranscriptService}
 */
module.exports = new TranscriptService();
