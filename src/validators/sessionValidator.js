'use strict';

/**
 * @module validators/sessionValidator
 * @description Joi validation schemas and middleware factory for interview session
 *              endpoints in the AI Voice Interview System.
 *
 * Schemas:
 *   • createSessionSchema  – validates the body of POST /api/session/create
 *   • updateSessionSchema  – validates the body of PATCH /api/session/:id
 *   • sessionIdParamSchema – validates the :id route parameter
 *
 * Also exports a generic `validate(schema, source)` middleware factory that can
 * be reused across any route to validate body, params, or query.
 */

const Joi = require('joi');

// ─── Schemas ────────────────────────────────────────────────────────────────────

/**
 * Schema for creating a new interview session.
 *
 * @type {Joi.ObjectSchema}
 * @property {string} candidate_id     – Unique identifier for the candidate (required, 1-255 chars).
 * @property {string} interviewer_type  – Who is conducting the interview (required, one of 'ai' | 'human' | 'hybrid').
 * @property {string} interview_role    – Target role for the interview (required, 1-255 chars).
 * @property {Object} [metadata]        – Arbitrary key-value metadata attached to the session.
 * @property {Object} [memory_context]  – Contextual memory passed to the AI interviewer.
 */
const createSessionSchema = Joi.object({
  candidate_id: Joi.string()
    .min(1)
    .max(255)
    .required()
    .messages({
      'string.empty': 'candidate_id cannot be empty',
      'string.max': 'candidate_id must not exceed 255 characters',
      'any.required': 'candidate_id is required',
    }),

  interviewer_type: Joi.string()
    .valid('ai', 'human', 'hybrid')
    .required()
    .messages({
      'any.only': 'interviewer_type must be one of: ai, human, hybrid',
      'any.required': 'interviewer_type is required',
    }),

  interview_role: Joi.string()
    .min(1)
    .max(255)
    .required()
    .messages({
      'string.empty': 'interview_role cannot be empty',
      'string.max': 'interview_role must not exceed 255 characters',
      'any.required': 'interview_role is required',
    }),

  metadata: Joi.object()
    .optional()
    .default({}),

  memory_context: Joi.object()
    .optional()
    .default({}),
});

/**
 * Schema for updating an existing session.
 * At least one field must be provided.
 *
 * @type {Joi.ObjectSchema}
 */
const updateSessionSchema = Joi.object({
  metadata: Joi.object().optional(),

  memory_context: Joi.object().optional(),

  interviewer_type: Joi.string()
    .valid('ai', 'human', 'hybrid')
    .optional()
    .messages({
      'any.only': 'interviewer_type must be one of: ai, human, hybrid',
    }),

  interview_role: Joi.string()
    .min(1)
    .max(255)
    .optional()
    .messages({
      'string.empty': 'interview_role cannot be empty',
      'string.max': 'interview_role must not exceed 255 characters',
    }),
})
  .min(1) // Require at least one key in the update payload
  .messages({
    'object.min': 'At least one field must be provided for update',
  });

/**
 * Schema for validating the :id route parameter.
 *
 * @type {Joi.ObjectSchema}
 */
const sessionIdParamSchema = Joi.object({
  id: Joi.string()
    .min(1)
    .required()
    .messages({
      'string.empty': 'Session ID parameter cannot be empty',
      'any.required': 'Session ID parameter is required',
    }),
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
 *   router.post('/create',
 *     validate(createSessionSchema),        // validates req.body
 *     sessionController.createSession
 *   );
 *
 *   router.get('/:id',
 *     validate(sessionIdParamSchema, 'params'), // validates req.params
 *     sessionController.getSession
 *   );
 */
const validate = (schema, source = 'body') => {
  return (req, res, next) => {
    const dataToValidate = req[source];

    const { error, value } = schema.validate(dataToValidate, {
      abortEarly: false,   // Collect all errors, not just the first
      stripUnknown: true,  // Remove fields that are not in the schema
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

    // Replace the source on the request with the sanitised & coerced value
    req[source] = value;
    return next();
  };
};

// ─── Exports ────────────────────────────────────────────────────────────────────

module.exports = {
  createSessionSchema,
  updateSessionSchema,
  sessionIdParamSchema,
  validate,
};
