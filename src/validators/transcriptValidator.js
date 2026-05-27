'use strict';

/**
 * @module validators/transcriptValidator
 * @description Joi validation schemas and middleware factory for transcript
 *              endpoints in the AI Voice Interview System.
 *
 * Schemas:
 *   • saveTranscriptSchema   – validates POST /api/transcript/save body
 *   • appendChunkSchema      – validates POST /api/transcript/append body
 *   • transcriptQuerySchema  – validates GET  /api/transcript/:id query string
 *
 * Exports a generic `validate(schema, source)` middleware factory.
 */

const Joi = require('joi');

// ─── Reusable chunk item schema ─────────────────────────────────────────────────

/**
 * Schema for a single transcript chunk object used inside the `chunks` array.
 *
 * @type {Joi.ObjectSchema}
 */
const chunkItemSchema = Joi.object({
  chunk_id: Joi.string()
    .optional()
    .messages({
      'string.base': 'chunk_id must be a string',
    }),

  speaker: Joi.string()
    .valid('ai', 'candidate')
    .required()
    .messages({
      'any.only': 'speaker must be one of: ai, candidate',
      'any.required': 'speaker is required',
    }),

  timestamp: Joi.number()
    .min(0)
    .required()
    .messages({
      'number.min': 'timestamp must be a non-negative number',
      'any.required': 'timestamp is required',
    }),

  text: Joi.string()
    .min(1)
    .required()
    .messages({
      'string.empty': 'text cannot be empty',
      'any.required': 'text is required',
    }),

  confidence: Joi.number()
    .min(0)
    .max(1)
    .optional()
    .messages({
      'number.min': 'confidence must be at least 0',
      'number.max': 'confidence must be at most 1',
    }),

  partial: Joi.boolean()
    .optional()
    .default(false),

  sequence_number: Joi.number()
    .integer()
    .min(0)
    .optional()
    .messages({
      'number.integer': 'sequence_number must be an integer',
      'number.min': 'sequence_number must be a non-negative integer',
    }),
});

// ─── Schemas ────────────────────────────────────────────────────────────────────

/**
 * Schema for saving a full batch of transcript chunks.
 *
 * @type {Joi.ObjectSchema}
 * @property {string} session_id – The session to which the transcript belongs (required).
 * @property {Array}  chunks     – Non-empty array of chunk items.
 */
const saveTranscriptSchema = Joi.object({
  session_id: Joi.string()
    .required()
    .messages({
      'string.empty': 'session_id cannot be empty',
      'any.required': 'session_id is required',
    }),

  chunks: Joi.array()
    .items(chunkItemSchema)
    .min(1)
    .required()
    .messages({
      'array.min': 'chunks must contain at least one item',
      'any.required': 'chunks array is required',
    }),
});

/**
 * Schema for appending a single transcript chunk to an existing session.
 *
 * @type {Joi.ObjectSchema}
 */
const appendChunkSchema = Joi.object({
  session_id: Joi.string()
    .required()
    .messages({
      'string.empty': 'session_id cannot be empty',
      'any.required': 'session_id is required',
    }),

  speaker: Joi.string()
    .valid('ai', 'candidate')
    .required()
    .messages({
      'any.only': 'speaker must be one of: ai, candidate',
      'any.required': 'speaker is required',
    }),

  timestamp: Joi.number()
    .min(0)
    .required()
    .messages({
      'number.min': 'timestamp must be a non-negative number',
      'any.required': 'timestamp is required',
    }),

  text: Joi.string()
    .min(1)
    .required()
    .messages({
      'string.empty': 'text cannot be empty',
      'any.required': 'text is required',
    }),

  confidence: Joi.number()
    .min(0)
    .max(1)
    .optional()
    .messages({
      'number.min': 'confidence must be at least 0',
      'number.max': 'confidence must be at most 1',
    }),

  partial: Joi.boolean()
    .optional()
    .default(false),

  chunk_id: Joi.string()
    .optional(),

  sequence_number: Joi.number()
    .integer()
    .min(0)
    .optional()
    .messages({
      'number.integer': 'sequence_number must be an integer',
      'number.min': 'sequence_number must be a non-negative integer',
    }),
});

/**
 * Schema for query parameters when fetching a transcript (pagination & partial filter).
 *
 * @type {Joi.ObjectSchema}
 * @property {number} [page=1]       – Page number (min 1).
 * @property {number} [limit=50]     – Items per page (1-500).
 * @property {string} [partial='all'] – Filter by partial status.
 */
const transcriptQuerySchema = Joi.object({
  page: Joi.number()
    .integer()
    .min(1)
    .optional()
    .messages({
      'number.integer': 'page must be an integer',
      'number.min': 'page must be at least 1',
    }),

  limit: Joi.number()
    .integer()
    .min(1)
    .max(500)
    .optional()
    .messages({
      'number.integer': 'limit must be an integer',
      'number.min': 'limit must be at least 1',
      'number.max': 'limit must not exceed 500',
    }),

  partial: Joi.string()
    .valid('true', 'false', 'all')
    .optional()
    .messages({
      'any.only': 'partial must be one of: true, false, all',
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
 *   router.post('/save',
 *     validate(saveTranscriptSchema),
 *     transcriptController.saveTranscript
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
  saveTranscriptSchema,
  appendChunkSchema,
  transcriptQuerySchema,
  validate,
};
