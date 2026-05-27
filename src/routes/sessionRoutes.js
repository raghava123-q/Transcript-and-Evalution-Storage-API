'use strict';

/**
 * @module routes/sessionRoutes
 * @description Express router for interview session endpoints.
 *
 * Route table:
 *   POST   /create      – Create a new session
 *   GET    /:id         – Get a full session by ID
 *   PATCH  /:id         – Update a session's mutable fields
 *   DELETE /:id         – Soft-delete a session
 *   POST   /finalize    – Finalise a session (lock for editing)
 *   POST   /:id/recover – Recover an interrupted session
 */

const { Router } = require('express');
const Joi = require('joi');
const sessionController = require('../controllers/sessionController');
const {
  createSessionSchema,
  updateSessionSchema,
  sessionIdParamSchema,
  validate,
} = require('../validators/sessionValidator');

const router = Router();

// ─── Inline schema for the finalize endpoint ────────────────────────────────────

/**
 * Minimal validation schema for the finalize request body.
 * Only requires a non-empty session_id string.
 * @type {Joi.ObjectSchema}
 */
const finalizeBodySchema = Joi.object({
  session_id: Joi.string()
    .required()
    .messages({
      'string.empty': 'session_id cannot be empty',
      'any.required': 'session_id is required',
    }),
});

// ─── Routes ─────────────────────────────────────────────────────────────────────

/**
 * @route   POST /api/session/create
 * @desc    Create a new interview session.
 * @access  Public (add auth middleware in production)
 */
router.post(
  '/create',
  validate(createSessionSchema, 'body'),
  sessionController.createSession
);

/**
 * @route   GET /api/session/:id
 * @desc    Retrieve a full session (with transcript & evaluation).
 */
router.get(
  '/:id',
  validate(sessionIdParamSchema, 'params'),
  sessionController.getSession
);

/**
 * @route   PATCH /api/session/:id
 * @desc    Update mutable session fields.
 */
router.patch(
  '/:id',
  validate(sessionIdParamSchema, 'params'),
  validate(updateSessionSchema, 'body'),
  sessionController.updateSession
);

/**
 * @route   DELETE /api/session/:id
 * @desc    Soft-delete a session.
 */
router.delete(
  '/:id',
  validate(sessionIdParamSchema, 'params'),
  sessionController.deleteSession
);

/**
 * @route   POST /api/session/finalize
 * @desc    Finalise a session – marks it as complete and locks edits.
 */
router.post(
  '/finalize',
  validate(finalizeBodySchema, 'body'),
  sessionController.finalizeSession
);

/**
 * @route   POST /api/session/:id/recover
 * @desc    Recover a session that was interrupted.
 */
router.post(
  '/:id/recover',
  sessionController.recoverSession
);

module.exports = router;
