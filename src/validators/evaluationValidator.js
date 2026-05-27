'use strict';

/**
 * @module validators/evaluationValidator
 * @description Joi validation schemas and middleware factory for evaluation
 *              endpoints in the AI Voice Interview System.
 *
 * Schemas:
 *   • saveEvaluationSchema   – validates POST  /api/evaluation/save body
 *   • updateEvaluationSchema – validates PATCH /api/evaluation/:id body
 *
 * Exports a generic `validate(schema, source)` middleware factory.
 */

const Joi = require('joi');

// ─── Shared Constants ───────────────────────────────────────────────────────────

/** Valid recommendation values for an interview evaluation. */
const VALID_RECOMMENDATIONS = ['strong_hire', 'hire', 'no_hire', 'strong_no_hire'];

// ─── Score field helper ─────────────────────────────────────────────────────────

/**
 * Creates a Joi number schema constrained to the 0–10 scoring range.
 *
 * @param {boolean} isRequired - Whether the field is required.
 * @returns {Joi.NumberSchema}
 */
const scoreField = (isRequired = true) => {
  let field = Joi.number().min(0).max(10).messages({
    'number.min': 'Score must be at least 0',
    'number.max': 'Score must not exceed 10',
  });
  return isRequired ? field.required() : field.optional();
};

// ─── Schemas ────────────────────────────────────────────────────────────────────

/**
 * Schema for saving a new evaluation.
 *
 * @type {Joi.ObjectSchema}
 * @property {string}   session_id          – Session the evaluation belongs to (required).
 * @property {number}   communication_score – 0-10 (required).
 * @property {number}   technical_score     – 0-10 (required).
 * @property {number}   confidence_score    – 0-10 (required).
 * @property {number}   behavioral_score    – 0-10 (required).
 * @property {string[]} [strengths]         – List of candidate strengths.
 * @property {string[]} [weaknesses]        – List of candidate weaknesses.
 * @property {string}   [ai_feedback]       – Free-text AI-generated feedback.
 * @property {string}   recommendation      – Hiring recommendation (required).
 */
const saveEvaluationSchema = Joi.object({
  session_id: Joi.string()
    .required()
    .messages({
      'string.empty': 'session_id cannot be empty',
      'any.required': 'session_id is required',
    }),

  communication_score: scoreField(true),
  technical_score: scoreField(true),
  confidence_score: scoreField(true),
  behavioral_score: scoreField(true),

  strengths: Joi.array()
    .items(Joi.string())
    .optional()
    .messages({
      'array.base': 'strengths must be an array of strings',
    }),

  weaknesses: Joi.array()
    .items(Joi.string())
    .optional()
    .messages({
      'array.base': 'weaknesses must be an array of strings',
    }),

  ai_feedback: Joi.string()
    .optional()
    .allow('')
    .messages({
      'string.base': 'ai_feedback must be a string',
    }),

  recommendation: Joi.string()
    .valid(...VALID_RECOMMENDATIONS)
    .required()
    .messages({
      'any.only': `recommendation must be one of: ${VALID_RECOMMENDATIONS.join(', ')}`,
      'any.required': 'recommendation is required',
    }),
});

/**
 * Schema for updating an existing evaluation.
 * All score fields, strengths, weaknesses, ai_feedback, and recommendation
 * are optional, but at least one field must be provided.
 *
 * @type {Joi.ObjectSchema}
 */
const updateEvaluationSchema = Joi.object({
  communication_score: scoreField(false),
  technical_score: scoreField(false),
  confidence_score: scoreField(false),
  behavioral_score: scoreField(false),

  strengths: Joi.array()
    .items(Joi.string())
    .optional()
    .messages({
      'array.base': 'strengths must be an array of strings',
    }),

  weaknesses: Joi.array()
    .items(Joi.string())
    .optional()
    .messages({
      'array.base': 'weaknesses must be an array of strings',
    }),

  ai_feedback: Joi.string()
    .optional()
    .allow('')
    .messages({
      'string.base': 'ai_feedback must be a string',
    }),

  recommendation: Joi.string()
    .valid(...VALID_RECOMMENDATIONS)
    .optional()
    .messages({
      'any.only': `recommendation must be one of: ${VALID_RECOMMENDATIONS.join(', ')}`,
    }),
})
  .min(1) // At least one field required for a meaningful update
  .messages({
    'object.min': 'At least one field must be provided for update',
  });

// ─── Middleware Factory ─────────────────────────────────────────────────────────

/**
 * Creates Express middleware that validates a specific part of the request
 * against the given Joi schema.
 *
 * @param {Joi.ObjectSchema} schema       – Joi schema to validate against.
 * @param {'body'|'params'|'query'} [source='body'] – Which part of the request to validate.
 * @returns {import('express').RequestHandler} Express middleware function.
 *
 * @example
 *   router.post('/save',
 *     validate(saveEvaluationSchema),
 *     evaluationController.saveEvaluation
 *   );
 */
const validate = (schema, source = 'body') => {
  return (req, res, next) => {
    const dataToValidate = req[source];

    const { error, value } = schema.validate(dataToValidate, {
      abortEarly: false,
      stripUnknown: true,
    });

    if (error) {
      const details = error.details.map((detail) => ({
        field: detail.path.join('.'),
        message: detail.message,
      }));

      return res.status(400).json({
        success: false,
        statusCode: 400,
        message: 'Validation failed',
        errors: details,
      });
    }

    req[source] = value;
    return next();
  };
};

// ─── Exports ────────────────────────────────────────────────────────────────────

module.exports = {
  saveEvaluationSchema,
  updateEvaluationSchema,
  validate,
};
