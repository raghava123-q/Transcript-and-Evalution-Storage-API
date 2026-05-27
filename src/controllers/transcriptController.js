'use strict';

/**
 * @module controllers/transcriptController
 * @description Express request handlers for transcript management in the
 *              AI Voice Interview System.
 *
 * Responsibilities:
 *   • Save a batch of transcript chunks.
 *   • Append a single chunk in real-time.
 *   • Retrieve paginated / filtered transcripts.
 *   • Reconstruct a full transcript from individual chunks.
 *   • Recover partial (incomplete) chunks.
 *
 * All methods are async and use try-catch for robust error handling.
 */

const transcriptService = require('../services/transcriptService');
const { sendSuccess, sendCreated, sendPaginated, sendError } = require('../helpers/response');
const logger = require('../utils/logger');

/**
 * Save a batch of transcript chunks for a given session.
 *
 * @async
 * @param {import('express').Request}  req - Validated body: { session_id, chunks[] }.
 * @param {import('express').Response} res
 * @returns {Promise<void>} 201 with the saved transcript data.
 */
const saveTranscript = async (req, res) => {
  try {
    const { session_id, chunks } = req.body;

    logger.info('Saving transcript chunks', {
      session_id,
      chunkCount: chunks.length,
    });

    const result = await transcriptService.saveTranscript(session_id, chunks);

    logger.info('Transcript saved successfully', { session_id });
    return sendCreated(res, result, 'Transcript saved successfully');
  } catch (error) {
    logger.error('Failed to save transcript', error);
    return sendError(res, error.statusCode || 500, error.message || 'Failed to save transcript');
  }
};

/**
 * Append a single transcript chunk to an existing session.
 * Designed for real-time streaming ingestion.
 *
 * @async
 * @param {import('express').Request}  req - Validated body with session_id, speaker,
 *   timestamp, text, and optional confidence / partial / chunk_id / sequence_number.
 * @param {import('express').Response} res
 * @returns {Promise<void>} 201 with the appended chunk.
 */
const appendChunk = async (req, res) => {
  try {
    const { session_id, ...chunkData } = req.body;

    logger.info('Appending transcript chunk', {
      session_id,
      speaker: chunkData.speaker,
      partial: chunkData.partial || false,
    });

    const result = await transcriptService.appendChunk(session_id, chunkData);

    logger.info('Chunk appended successfully', { session_id });
    return sendCreated(res, result, 'Transcript chunk appended successfully');
  } catch (error) {
    logger.error('Failed to append transcript chunk', error);
    return sendError(res, error.statusCode || 500, error.message || 'Failed to append transcript chunk');
  }
};

/**
 * Retrieve transcript chunks for a session with pagination and optional
 * partial-status filtering.
 *
 * @async
 * @param {import('express').Request}  req - req.params.id = session_id;
 *   req.query may include page, limit, partial.
 * @param {import('express').Response} res
 * @returns {Promise<void>} 200 with paginated chunks array.
 */
const getTranscript = async (req, res) => {
  try {
    const { id } = req.params;

    logger.info('Fetching transcript', { session_id: id, query: req.query });

    const result = await transcriptService.getTranscript(id, req.query);

    // If the service returns pagination metadata, use sendPaginated
    if (result && result.pagination) {
      return sendPaginated(
        res,
        result.data,
        result.pagination,
        'Transcript retrieved successfully'
      );
    }

    return sendSuccess(res, result, 'Transcript retrieved successfully');
  } catch (error) {
    logger.error('Failed to retrieve transcript', error);
    return sendError(res, error.statusCode || 500, error.message || 'Failed to retrieve transcript');
  }
};

/**
 * Get a fully reconstructed transcript string for a session.
 * Assembles all non-partial chunks in sequence order into a readable dialogue.
 *
 * @async
 * @param {import('express').Request}  req - req.params.id = session_id.
 * @param {import('express').Response} res
 * @returns {Promise<void>} 200 with the reconstructed transcript.
 */
const getReconstructedTranscript = async (req, res) => {
  try {
    const { id } = req.params;

    logger.info('Reconstructing transcript', { session_id: id });

    const result = await transcriptService.getReconstructedTranscript(id);

    logger.info('Transcript reconstructed successfully', { session_id: id });
    return sendSuccess(res, result, 'Transcript reconstructed successfully');
  } catch (error) {
    logger.error('Failed to reconstruct transcript', error);
    return sendError(res, error.statusCode || 500, error.message || 'Failed to reconstruct transcript');
  }
};

/**
 * Recover partial (incomplete) chunks for a session. Useful when a session
 * was interrupted and partial speech-to-text fragments need to be rescued.
 *
 * @async
 * @param {import('express').Request}  req - req.params.id = session_id.
 * @param {import('express').Response} res
 * @returns {Promise<void>} 200 with recovery results.
 */
const recoverPartialChunks = async (req, res) => {
  try {
    const { id } = req.params;

    logger.info('Recovering partial transcript chunks', { session_id: id });

    const result = await transcriptService.recoverPartialChunks(id);

    logger.info('Partial chunks recovered successfully', { session_id: id });
    return sendSuccess(res, result, 'Partial chunks recovered successfully');
  } catch (error) {
    logger.error('Failed to recover partial chunks', error);
    return sendError(res, error.statusCode || 500, error.message || 'Failed to recover partial chunks');
  }
};

// ─── Exports ────────────────────────────────────────────────────────────────────

module.exports = {
  saveTranscript,
  appendChunk,
  getTranscript,
  getReconstructedTranscript,
  recoverPartialChunks,
};
