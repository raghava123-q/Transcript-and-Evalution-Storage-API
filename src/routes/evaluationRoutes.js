'use strict';

/**
 * @module routes/evaluationRoutes
 * @description Express router for interview evaluation endpoints.
 *
 * Route table:
 *   POST   /save        – Save a new evaluation
 *   GET    /:id         – Get an evaluation by ID
 *   PATCH  /:id         – Update an evaluation
 *   DELETE /:id         – Delete an evaluation
 *   GET    /:id/summary – Get a summarised evaluation view
 */

const { Router } = require('express');
const evaluationController = require('../controllers/evaluationController');
const {
  saveEvaluationSchema,
  updateEvaluationSchema,
  validate,
} = require('../validators/evaluationValidator');

const router = Router();

// ─── Routes ─────────────────────────────────────────────────────────────────────

/**
 * @route   POST /api/evaluation/save
 * @desc    Save a new evaluation for an interview session.
 * @access  Public (add auth middleware in production)
 */
router.post(
  '/save',
  validate(saveEvaluationSchema, 'body'),
  evaluationController.saveEvaluation
);

/**
 * @route   GET /api/evaluation/:id
 * @desc    Retrieve an evaluation by its ID.
 */
router.get(
  '/:id',
  evaluationController.getEvaluation
);

/**
 * @route   PATCH /api/evaluation/:id
 * @desc    Update an existing evaluation's fields.
 */
router.patch(
  '/:id',
  validate(updateEvaluationSchema, 'body'),
  evaluationController.updateEvaluation
);

/**
 * @route   DELETE /api/evaluation/:id
 * @desc    Delete an evaluation.
 */
router.delete(
  '/:id',
  evaluationController.deleteEvaluation
);

/**
 * @route   GET /api/evaluation/:id/summary
 * @desc    Get a summarised view of an evaluation.
 */
router.get(
  '/:id/summary',
  evaluationController.getEvaluationSummary
);

module.exports = router;
