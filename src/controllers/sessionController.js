'use strict';

/**
 * @module controllers/sessionController
 * @description Express request handlers for interview session management.
 *
 * Every handler follows a consistent pattern:
 *   1. Extract validated input from req.body / req.params.
 *   2. Delegate business logic to the session service layer.
 *   3. Return a standardised JSON response via the response helpers.
 *   4. Catch and forward any unexpected errors to the global error handler.
 *
 * All methods are async and use try-catch for robust error handling.
 */

const sessionService = require('../services/sessionService');
const { sendSuccess, sendCreated, sendError } = require('../helpers/response');
const logger = require('../utils/logger');

/**
 * Create a new interview session.
 *
 * @async
 * @param {import('express').Request}  req - Validated body contains candidate_id,
 *   interviewer_type, interview_role, and optional metadata / memory_context.
 * @param {import('express').Response} res
 * @returns {Promise<void>} 201 with the created session object.
 */
const createSession = async (req, res) => {
  try {
    logger.info('Creating new interview session', {
      candidate_id: req.body.candidate_id,
      interviewer_type: req.body.interviewer_type,
      interview_role: req.body.interview_role,
    });

    const session = await sessionService.createSession(req.body);

    logger.info('Session created successfully', { session_id: session.session_id });
    return sendCreated(res, session, 'Interview session created successfully');
  } catch (error) {
    logger.error('Failed to create session', error);
    return sendError(res, error.statusCode || 500, error.message || 'Failed to create session');
  }
};

/**
 * Retrieve a full session (including transcript & evaluation) by ID.
 *
 * @async
 * @param {import('express').Request}  req - req.params.id is the session identifier.
 * @param {import('express').Response} res
 * @returns {Promise<void>} 200 with the full session object.
 */
const getSession = async (req, res) => {
  try {
    const { id } = req.params;

    logger.info('Fetching full session', { session_id: id });

    const session = await sessionService.getFullSession(id);

    logger.info('Session retrieved successfully', { session_id: id });
    return sendSuccess(res, session, 'Session retrieved successfully');
  } catch (error) {
    logger.error('Failed to retrieve session', error);
    return sendError(res, error.statusCode || 500, error.message || 'Failed to retrieve session');
  }
};

/**
 * Update an existing session's mutable fields.
 *
 * @async
 * @param {import('express').Request}  req - req.params.id + validated body fields.
 * @param {import('express').Response} res
 * @returns {Promise<void>} 200 with the updated session object.
 */
const updateSession = async (req, res) => {
  try {
    const { id } = req.params;

    logger.info('Updating session', { session_id: id, fields: Object.keys(req.body) });

    const updatedSession = await sessionService.updateSession(id, req.body);

    logger.info('Session updated successfully', { session_id: id });
    return sendSuccess(res, updatedSession, 'Session updated successfully');
  } catch (error) {
    logger.error('Failed to update session', error);
    return sendError(res, error.statusCode || 500, error.message || 'Failed to update session');
  }
};

/**
 * Soft-delete an interview session.
 *
 * @async
 * @param {import('express').Request}  req - req.params.id is the session identifier.
 * @param {import('express').Response} res
 * @returns {Promise<void>} 200 with a confirmation message.
 */
const deleteSession = async (req, res) => {
  try {
    const { id } = req.params;

    logger.info('Deleting session', { session_id: id });

    await sessionService.deleteSession(id);

    logger.info('Session deleted successfully', { session_id: id });
    return sendSuccess(res, { session_id: id }, 'Session deleted successfully');
  } catch (error) {
    logger.error('Failed to delete session', error);
    return sendError(res, error.statusCode || 500, error.message || 'Failed to delete session');
  }
};

/**
 * Finalise an interview session – marks it as complete, locks further edits,
 * and triggers any post-interview processing (e.g. transcript assembly).
 *
 * @async
 * @param {import('express').Request}  req - req.body.session_id is the session to finalise.
 * @param {import('express').Response} res
 * @returns {Promise<void>} 200 with the finalised session object.
 */
const finalizeSession = async (req, res) => {
  try {
    const { session_id } = req.body;

    logger.info('Finalizing session', { session_id });

    const finalizedSession = await sessionService.finalizeSession(session_id);

    logger.info('Session finalized successfully', { session_id });
    return sendSuccess(res, finalizedSession, 'Session finalized successfully');
  } catch (error) {
    logger.error('Failed to finalize session', error);
    return sendError(res, error.statusCode || 500, error.message || 'Failed to finalize session');
  }
};

/**
 * Attempt to recover a session that was interrupted (e.g. due to network
 * failure). Returns a recovery report with any partial data recovered.
 *
 * @async
 * @param {import('express').Request}  req - req.params.id is the session identifier.
 * @param {import('express').Response} res
 * @returns {Promise<void>} 200 with a recovery report.
 */
const recoverSession = async (req, res) => {
  try {
    const { id } = req.params;

    logger.info('Recovering session', { session_id: id });

    const recoveryReport = await sessionService.recoverSession(id);

    logger.info('Session recovery completed', { session_id: id });
    return sendSuccess(res, recoveryReport, 'Session recovery completed');
  } catch (error) {
    logger.error('Failed to recover session', error);
    return sendError(res, error.statusCode || 500, error.message || 'Failed to recover session');
  }
};

// ─── Exports ────────────────────────────────────────────────────────────────────

module.exports = {
  createSession,
  getSession,
  updateSession,
  deleteSession,
  finalizeSession,
  recoverSession,
};
