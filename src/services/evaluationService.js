/**
 * @fileoverview Evaluation Service - Business logic layer for interview evaluation management.
 *
 * Handles all operations related to candidate evaluations: creating/updating
 * evaluation scores, retrieving evaluations with session context, deletion,
 * and computing weighted summary scores.
 *
 * Evaluations are scored across four dimensions (technical, communication,
 * confidence, behavioral) and include qualitative feedback (strengths,
 * weaknesses, AI-generated feedback, recommendation).
 *
 * @module services/evaluationService
 * @requires repositories/sessionRepository
 * @requires repositories/evaluationRepository
 * @requires utils/logger
 * @requires utils/errors
 */

'use strict';

const sessionRepository = require('../repositories/sessionRepository');
const evaluationRepository = require('../repositories/evaluationRepository');
const logger = require('../utils/logger');
const { AppError, NotFoundError, ValidationError, ConflictError } = require('../utils/errors');

/**
 * Valid recommendation values for interview evaluations.
 * Using an enum pattern to ensure data consistency across the system.
 *
 * @constant {string[]}
 */
const VALID_RECOMMENDATIONS = [
  'strong_hire',
  'hire',
  'lean_hire',
  'lean_no_hire',
  'no_hire',
  'strong_no_hire',
];

/**
 * Score field names that map to database columns.
 * Used for iteration during validation and summary computation.
 *
 * @constant {string[]}
 */
const SCORE_FIELDS = [
  'technical_score',
  'communication_score',
  'confidence_score',
  'behavioral_score',
];

/**
 * Weights for computing the overall weighted average score.
 * These reflect the relative importance of each dimension in the final assessment.
 * Technical ability is weighted highest as it's the primary hiring signal.
 *
 * @constant {Object<string, number>}
 */
const SCORE_WEIGHTS = {
  technical_score: 0.35,
  communication_score: 0.25,
  confidence_score: 0.20,
  behavioral_score: 0.20,
};

/**
 * Service class encapsulating all business logic for interview evaluation management.
 *
 * Responsibilities:
 * - Evaluation CRUD with upsert semantics
 * - Score validation (0-10 range enforcement)
 * - Recommendation enum validation
 * - Weighted average score computation
 * - Session context enrichment
 *
 * @class EvaluationService
 */
class EvaluationService {
  /**
   * Validates that all provided score values are within the allowed range [0, 10].
   *
   * @private
   * @param {Object} data - Object potentially containing score fields.
   * @throws {ValidationError} If any score is outside the 0-10 range.
   */
  _validateScores(data) {
    for (const field of SCORE_FIELDS) {
      if (data[field] !== undefined && data[field] !== null) {
        const score = parseFloat(data[field]);
        if (isNaN(score) || score < 0 || score > 10) {
          throw new ValidationError(
            `${field} must be a number between 0 and 10. Received: ${data[field]}`
          );
        }
      }
    }
  }

  /**
   * Validates that the recommendation value is in the allowed enum.
   *
   * @private
   * @param {string} recommendation - The recommendation to validate.
   * @throws {ValidationError} If the recommendation is not a valid enum value.
   */
  _validateRecommendation(recommendation) {
    if (recommendation !== undefined && recommendation !== null) {
      if (!VALID_RECOMMENDATIONS.includes(recommendation)) {
        throw new ValidationError(
          `Invalid recommendation: '${recommendation}'. ` +
            `Valid values: [${VALID_RECOMMENDATIONS.join(', ')}]`
        );
      }
    }
  }

  /**
   * Saves an evaluation for a session, using upsert semantics.
   *
   * If no evaluation exists for the session, a new one is created.
   * If an evaluation already exists, it is updated with the new data.
   * This idempotent behavior prevents errors from duplicate submissions.
   *
   * Business rules:
   * - Session must exist.
   * - All scores must be in the range [0, 10].
   * - Recommendation must be a valid enum value.
   * - Upsert: existing evaluations are updated rather than duplicated.
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @param {Object} evaluationData - Evaluation payload.
   * @param {number} [evaluationData.technical_score] - Technical skills score (0-10).
   * @param {number} [evaluationData.communication_score] - Communication score (0-10).
   * @param {number} [evaluationData.confidence_score] - Confidence score (0-10).
   * @param {number} [evaluationData.behavioral_score] - Behavioral score (0-10).
   * @param {string[]} [evaluationData.strengths] - List of identified strengths.
   * @param {string[]} [evaluationData.weaknesses] - List of identified weaknesses.
   * @param {string} [evaluationData.ai_feedback] - AI-generated qualitative feedback.
   * @param {string} [evaluationData.recommendation] - Hiring recommendation enum.
   * @returns {Promise<Object>} The saved or updated evaluation record.
   * @throws {NotFoundError} If no session exists with the given sessionId.
   * @throws {ValidationError} If scores are out of range or recommendation is invalid.
   *
   * @example
   * const evaluation = await evaluationService.saveEvaluation('sess_abc-123', {
   *   technical_score: 8.5,
   *   communication_score: 7,
   *   confidence_score: 6.5,
   *   behavioral_score: 8,
   *   strengths: ['Strong system design', 'Clear communication'],
   *   weaknesses: ['Needs improvement in testing'],
   *   ai_feedback: 'Candidate demonstrated solid technical foundation...',
   *   recommendation: 'hire'
   * });
   */
  async saveEvaluation(sessionId, evaluationData) {
    logger.info('EvaluationService.saveEvaluation: Saving evaluation', {
      session_id: sessionId,
    });

    // --- Validate session exists ---
    const session = await sessionRepository.findBySessionId(sessionId);
    if (!session) {
      throw new NotFoundError(`Session not found: ${sessionId}`);
    }

    // --- Validate scores and recommendation ---
    this._validateScores(evaluationData);
    this._validateRecommendation(evaluationData.recommendation);

    // --- Build evaluation record ---
    const evaluationRecord = {
      session_id: sessionId,
      technical_score: evaluationData.technical_score !== undefined
        ? evaluationData.technical_score : null,
      communication_score: evaluationData.communication_score !== undefined
        ? evaluationData.communication_score : null,
      confidence_score: evaluationData.confidence_score !== undefined
        ? evaluationData.confidence_score : null,
      behavioral_score: evaluationData.behavioral_score !== undefined
        ? evaluationData.behavioral_score : null,
      strengths: evaluationData.strengths || [],
      weaknesses: evaluationData.weaknesses || [],
      ai_feedback: evaluationData.ai_feedback || null,
      recommendation: evaluationData.recommendation || null,
      generated_at: new Date().toISOString(),
    };

    // --- Upsert: update if exists, create if not ---
    const existing = await evaluationRepository.findBySessionId(sessionId);
    let savedEvaluation;

    if (existing) {
      logger.info('EvaluationService.saveEvaluation: Existing evaluation found, updating', {
        session_id: sessionId,
      });
      savedEvaluation = await evaluationRepository.updateBySessionId(sessionId, evaluationRecord);
    } else {
      logger.info('EvaluationService.saveEvaluation: No existing evaluation, creating new', {
        session_id: sessionId,
      });
      savedEvaluation = await evaluationRepository.create(evaluationRecord);
    }

    logger.info('EvaluationService.saveEvaluation: Evaluation saved successfully', {
      session_id: sessionId,
      hasScores: SCORE_FIELDS.some((f) => evaluationRecord[f] !== null),
      recommendation: evaluationRecord.recommendation,
    });

    return savedEvaluation;
  }

  /**
   * Retrieves the evaluation for a session, enriched with session summary info.
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @returns {Promise<Object>} Evaluation object augmented with `sessionSummary`:
   *   - {string} sessionSummary.status - Current session status.
   *   - {string} sessionSummary.interview_role - Target role for the interview.
   *   - {string} sessionSummary.interviewer_type - Type of AI interviewer.
   *   - {string} sessionSummary.candidate_id - The candidate identifier.
   * @throws {NotFoundError} If no session or evaluation exists with the given sessionId.
   *
   * @example
   * const evaluation = await evaluationService.getEvaluation('sess_abc-123');
   * console.log(evaluation.technical_score);      // 8.5
   * console.log(evaluation.sessionSummary.status); // 'completed'
   */
  async getEvaluation(sessionId) {
    logger.info('EvaluationService.getEvaluation: Retrieving evaluation', {
      session_id: sessionId,
    });

    const evaluation = await evaluationRepository.findBySessionId(sessionId);
    if (!evaluation) {
      throw new NotFoundError(`Evaluation not found for session: ${sessionId}`);
    }

    // --- Enrich with session context so the caller has interview context ---
    const session = await sessionRepository.findBySessionId(sessionId);

    evaluation.sessionSummary = {
      status: session ? session.status : 'unknown',
      interview_role: session ? session.interview_role : null,
      interviewer_type: session ? session.interviewer_type : null,
      candidate_id: session ? session.candidate_id : null,
    };

    logger.info('EvaluationService.getEvaluation: Evaluation retrieved', {
      session_id: sessionId,
      recommendation: evaluation.recommendation,
    });

    return evaluation;
  }

  /**
   * Updates an existing evaluation with new data.
   *
   * Only provided fields are updated; omitted fields remain unchanged.
   * Scores are validated to be in the [0, 10] range.
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @param {Object} updateData - Key-value pairs of fields to update.
   * @param {number} [updateData.technical_score] - Updated technical score.
   * @param {number} [updateData.communication_score] - Updated communication score.
   * @param {number} [updateData.confidence_score] - Updated confidence score.
   * @param {number} [updateData.behavioral_score] - Updated behavioral score.
   * @param {string[]} [updateData.strengths] - Updated strengths list.
   * @param {string[]} [updateData.weaknesses] - Updated weaknesses list.
   * @param {string} [updateData.ai_feedback] - Updated AI feedback text.
   * @param {string} [updateData.recommendation] - Updated recommendation enum.
   * @returns {Promise<Object>} The updated evaluation record.
   * @throws {NotFoundError} If no evaluation exists for the given sessionId.
   * @throws {ValidationError} If scores are out of range or recommendation is invalid.
   *
   * @example
   * const updated = await evaluationService.updateEvaluation('sess_abc-123', {
   *   technical_score: 9,
   *   recommendation: 'strong_hire'
   * });
   */
  async updateEvaluation(sessionId, updateData) {
    logger.info('EvaluationService.updateEvaluation: Updating evaluation', {
      session_id: sessionId,
      fields: Object.keys(updateData || {}),
    });

    // --- Ensure evaluation exists before attempting update ---
    const existing = await evaluationRepository.findBySessionId(sessionId);
    if (!existing) {
      throw new NotFoundError(`Evaluation not found for session: ${sessionId}`);
    }

    // --- Validate any score fields being updated ---
    this._validateScores(updateData);
    this._validateRecommendation(updateData.recommendation);

    // --- Build sanitized update payload (only known fields) ---
    const allowedFields = [
      ...SCORE_FIELDS,
      'strengths',
      'weaknesses',
      'ai_feedback',
      'recommendation',
    ];

    const sanitizedUpdate = {};
    for (const field of allowedFields) {
      if (updateData[field] !== undefined) {
        sanitizedUpdate[field] = updateData[field];
      }
    }

    if (Object.keys(sanitizedUpdate).length === 0) {
      throw new ValidationError(
        `No valid fields to update. Allowed fields: [${allowedFields.join(', ')}]`
      );
    }

    const updatedEvaluation = await evaluationRepository.updateBySessionId(
      sessionId,
      sanitizedUpdate
    );

    logger.info('EvaluationService.updateEvaluation: Evaluation updated successfully', {
      session_id: sessionId,
      updatedFields: Object.keys(sanitizedUpdate),
    });

    return updatedEvaluation;
  }

  /**
   * Deletes the evaluation for a session.
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @returns {Promise<Object>} Confirmation object with session_id and timestamp.
   * @throws {NotFoundError} If no evaluation exists for the given sessionId.
   *
   * @example
   * const result = await evaluationService.deleteEvaluation('sess_abc-123');
   * // { message: 'Evaluation deleted successfully', session_id: 'sess_abc-123', deleted_at: '...' }
   */
  async deleteEvaluation(sessionId) {
    logger.info('EvaluationService.deleteEvaluation: Deleting evaluation', {
      session_id: sessionId,
    });

    // --- Ensure evaluation exists before attempting delete ---
    const existing = await evaluationRepository.findBySessionId(sessionId);
    if (!existing) {
      throw new NotFoundError(`Evaluation not found for session: ${sessionId}`);
    }

    await evaluationRepository.deleteBySessionId(sessionId);

    logger.info('EvaluationService.deleteEvaluation: Evaluation deleted', {
      session_id: sessionId,
    });

    return {
      message: 'Evaluation deleted successfully',
      session_id: sessionId,
      deleted_at: new Date().toISOString(),
    };
  }

  /**
   * Computes a weighted overall score and returns a summary of the evaluation.
   *
   * Weights:
   *   - technical_score:      35% (primary hiring signal)
   *   - communication_score:  25% (collaboration indicator)
   *   - confidence_score:     20% (self-assurance and clarity)
   *   - behavioral_score:     20% (culture fit and soft skills)
   *
   * Only scores that have values contribute to the weighted average.
   * If a score is null, its weight is redistributed proportionally among
   * the remaining scores.
   *
   * @async
   * @param {string} sessionId - The unique session_id.
   * @returns {Promise<Object>} Evaluation summary:
   *   - {Object} scores - Individual dimension scores.
   *     - {number|null} technical - Technical score value.
   *     - {number|null} communication - Communication score value.
   *     - {number|null} confidence - Confidence score value.
   *     - {number|null} behavioral - Behavioral score value.
   *   - {number|null} overall_score - Weighted average (rounded to 2 decimals), or null if no scores.
   *   - {string|null} recommendation - The hiring recommendation enum value.
   *   - {string} session_id - The session identifier.
   * @throws {NotFoundError} If no evaluation exists for the given sessionId.
   *
   * @example
   * const summary = await evaluationService.getEvaluationSummary('sess_abc-123');
   * console.log(summary.overall_score); // 7.85
   * console.log(summary.recommendation); // 'hire'
   */
  async getEvaluationSummary(sessionId) {
    logger.info('EvaluationService.getEvaluationSummary: Computing evaluation summary', {
      session_id: sessionId,
    });

    const evaluation = await evaluationRepository.findBySessionId(sessionId);
    if (!evaluation) {
      throw new NotFoundError(`Evaluation not found for session: ${sessionId}`);
    }

    // --- Extract individual scores (may be null) ---
    const scores = {
      technical: evaluation.technical_score !== null
        ? parseFloat(evaluation.technical_score) : null,
      communication: evaluation.communication_score !== null
        ? parseFloat(evaluation.communication_score) : null,
      confidence: evaluation.confidence_score !== null
        ? parseFloat(evaluation.confidence_score) : null,
      behavioral: evaluation.behavioral_score !== null
        ? parseFloat(evaluation.behavioral_score) : null,
    };

    // --- Compute weighted average, redistributing weight for null scores ---
    let weightedSum = 0;
    let totalWeight = 0;

    const scoreToWeightMap = {
      technical: SCORE_WEIGHTS.technical_score,
      communication: SCORE_WEIGHTS.communication_score,
      confidence: SCORE_WEIGHTS.confidence_score,
      behavioral: SCORE_WEIGHTS.behavioral_score,
    };

    for (const [key, value] of Object.entries(scores)) {
      if (value !== null) {
        weightedSum += value * scoreToWeightMap[key];
        totalWeight += scoreToWeightMap[key];
      }
    }

    // Normalize by actual weight used (handles missing scores gracefully)
    const overallScore = totalWeight > 0
      ? Math.round((weightedSum / totalWeight) * 100) / 100
      : null;

    const summary = {
      session_id: sessionId,
      scores,
      overall_score: overallScore,
      recommendation: evaluation.recommendation || null,
    };

    logger.info('EvaluationService.getEvaluationSummary: Summary computed', {
      session_id: sessionId,
      overall_score: overallScore,
      recommendation: evaluation.recommendation,
    });

    return summary;
  }
}

/**
 * Singleton instance of EvaluationService.
 * Use this exported instance across the application to ensure consistent
 * behavior and avoid unnecessary object creation.
 *
 * @type {EvaluationService}
 */
module.exports = new EvaluationService();
