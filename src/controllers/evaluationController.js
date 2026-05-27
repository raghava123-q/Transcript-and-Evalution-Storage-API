'use strict';

/**
 * @module controllers/evaluationController
 * @description Express request handlers for interview evaluation management
 *              in the AI Voice Interview System.
 *
 * Responsibilities:
 *   • Save a new evaluation for a session.
 *   • Retrieve an evaluation by session ID.
 *   • Update an existing evaluation.
 *   • Delete an evaluation.
 *   • Generate / retrieve an evaluation summary.
 *
 * All methods are async and use try-catch for robust error handling.
 */

const evaluationService = require('../services/evaluationService');
const { sendSuccess, sendCreated, sendError } = require('../helpers/response');
const logger = require('../utils/logger');

/**
 * Save a new evaluation for an interview session.
 *
 * @async
 * @param {import('express').Request}  req - Validated body contains session_id,
 *   score fields (communication, technical, confidence, behavioral),
 *   optional strengths/weaknesses/ai_feedback, and required recommendation.
 * @param {import('express').Response} res
 * @returns {Promise<void>} 201 with the created evaluation.
 */
const saveEvaluation = async (req, res) => {
  try {
    const { session_id, ...evaluationData } = req.body;

    logger.info('Saving evaluation', {
      session_id,
      recommendation: evaluationData.recommendation,
    });

    const result = await evaluationService.saveEvaluation(session_id, req.body);

    logger.info('Evaluation saved successfully', { session_id });
    return sendCreated(res, result, 'Evaluation saved successfully');
  } catch (error) {
    logger.error('Failed to save evaluation', error);
    return sendError(res, error.statusCode || 500, error.message || 'Failed to save evaluation');
  }
};

/**
 * Retrieve an evaluation by its ID.
 *
 * @async
 * @param {import('express').Request}  req - req.params.id is the evaluation identifier.
 * @param {import('express').Response} res
 * @returns {Promise<void>} 200 with the evaluation object.
 */
const getEvaluation = async (req, res) => {
  try {
    const { id } = req.params;

    logger.info('Fetching evaluation', { evaluation_id: id });

    const result = await evaluationService.getEvaluation(id);

    logger.info('Evaluation retrieved successfully', { evaluation_id: id });
    return sendSuccess(res, result, 'Evaluation retrieved successfully');
  } catch (error) {
    logger.error('Failed to retrieve evaluation', error);
    return sendError(res, error.statusCode || 500, error.message || 'Failed to retrieve evaluation');
  }
};

/**
 * Update an existing evaluation's fields.
 *
 * @async
 * @param {import('express').Request}  req - req.params.id + validated body with
 *   optional score, strengths, weaknesses, ai_feedback, recommendation fields.
 * @param {import('express').Response} res
 * @returns {Promise<void>} 200 with the updated evaluation.
 */
const updateEvaluation = async (req, res) => {
  try {
    const { id } = req.params;

    logger.info('Updating evaluation', {
      evaluation_id: id,
      fields: Object.keys(req.body),
    });

    const result = await evaluationService.updateEvaluation(id, req.body);

    logger.info('Evaluation updated successfully', { evaluation_id: id });
    return sendSuccess(res, result, 'Evaluation updated successfully');
  } catch (error) {
    logger.error('Failed to update evaluation', error);
    return sendError(res, error.statusCode || 500, error.message || 'Failed to update evaluation');
  }
};

/**
 * Delete an evaluation by its ID.
 *
 * @async
 * @param {import('express').Request}  req - req.params.id is the evaluation identifier.
 * @param {import('express').Response} res
 * @returns {Promise<void>} 200 with a confirmation message.
 */
const deleteEvaluation = async (req, res) => {
  try {
    const { id } = req.params;

    logger.info('Deleting evaluation', { evaluation_id: id });

    await evaluationService.deleteEvaluation(id);

    logger.info('Evaluation deleted successfully', { evaluation_id: id });
    return sendSuccess(res, { evaluation_id: id }, 'Evaluation deleted successfully');
  } catch (error) {
    logger.error('Failed to delete evaluation', error);
    return sendError(res, error.statusCode || 500, error.message || 'Failed to delete evaluation');
  }
};

/**
 * Retrieve a summarised view of an evaluation (e.g. averaged scores,
 * key highlights). Useful for dashboard / reporting views.
 *
 * @async
 * @param {import('express').Request}  req - req.params.id is the evaluation identifier.
 * @param {import('express').Response} res
 * @returns {Promise<void>} 200 with the evaluation summary.
 */
const getEvaluationSummary = async (req, res) => {
  try {
    const { id } = req.params;

    logger.info('Fetching evaluation summary', { evaluation_id: id });

    const result = await evaluationService.getEvaluationSummary(id);

    logger.info('Evaluation summary retrieved successfully', { evaluation_id: id });
    return sendSuccess(res, result, 'Evaluation summary retrieved successfully');
  } catch (error) {
    logger.error('Failed to retrieve evaluation summary', error);
    return sendError(res, error.statusCode || 500, error.message || 'Failed to retrieve evaluation summary');
  }
};

// ─── Exports ────────────────────────────────────────────────────────────────────

module.exports = {
  saveEvaluation,
  getEvaluation,
  updateEvaluation,
  deleteEvaluation,
  getEvaluationSummary,
};
