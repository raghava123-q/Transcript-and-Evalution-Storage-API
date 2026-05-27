'use strict';

/**
 * @module routes/transcriptRoutes
 * @description Express router for transcript management endpoints.
 *
 * Route table:
 *   POST  /save            – Save a batch of transcript chunks
 *   POST  /append          – Append a single chunk (real-time streaming)
 *   GET   /:id             – Retrieve paginated transcript chunks
 *   GET   /:id/reconstruct – Get a fully reconstructed transcript
 *   POST  /:id/recover     – Recover partial (incomplete) chunks
 */

const { Router } = require('express');
const transcriptController = require('../controllers/transcriptController');
const {
  saveTranscriptSchema,
  appendChunkSchema,
  transcriptQuerySchema,
  validate,
} = require('../validators/transcriptValidator');

const router = Router();

// ─── Routes ─────────────────────────────────────────────────────────────────────

/**
 * @route   POST /api/transcript/save
 * @desc    Save a batch of transcript chunks for a session.
 * @access  Public (add auth middleware in production)
 */
router.post(
  '/save',
  validate(saveTranscriptSchema, 'body'),
  transcriptController.saveTranscript
);

/**
 * @route   POST /api/transcript/append
 * @desc    Append a single transcript chunk in real-time.
 */
router.post(
  '/append',
  validate(appendChunkSchema, 'body'),
  transcriptController.appendChunk
);

/**
 * @route   GET /api/transcript/:id
 * @desc    Retrieve transcript chunks with pagination and optional partial filter.
 */
router.get(
  '/:id',
  validate(transcriptQuerySchema, 'query'),
  transcriptController.getTranscript
);

/**
 * @route   GET /api/transcript/:id/reconstruct
 * @desc    Get the fully reconstructed transcript as a readable dialogue.
 */
router.get(
  '/:id/reconstruct',
  transcriptController.getReconstructedTranscript
);

/**
 * @route   POST /api/transcript/:id/recover
 * @desc    Recover partial (incomplete) transcript chunks.
 */
router.post(
  '/:id/recover',
  transcriptController.recoverPartialChunks
);

module.exports = router;
