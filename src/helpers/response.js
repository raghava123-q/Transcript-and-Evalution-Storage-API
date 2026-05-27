'use strict';

/**
 * @module helpers/response
 * @description Standardised HTTP response helpers for the AI Voice Interview System.
 *              Every public API endpoint should use these helpers so that consumers
 *              always receive a predictable JSON envelope.
 *
 * Envelope shape:
 *   { success: boolean, data?: any, message?: string, error?: string, statusCode: number }
 */

/**
 * Send a 200 OK response with a data payload.
 *
 * @param {import('express').Response} res - Express response object.
 * @param {*} data - Response payload.
 * @param {string} [message='Success'] - Human-readable success message.
 * @returns {import('express').Response}
 */
const sendSuccess = (res, data, message = 'Success') => {
  return res.status(200).json({
    success: true,
    statusCode: 200,
    message,
    data,
  });
};

/**
 * Send a 201 Created response.
 *
 * @param {import('express').Response} res
 * @param {*} data - The newly-created resource.
 * @param {string} [message='Resource created successfully']
 * @returns {import('express').Response}
 */
const sendCreated = (res, data, message = 'Resource created successfully') => {
  return res.status(201).json({
    success: true,
    statusCode: 201,
    message,
    data,
  });
};

/**
 * Send a paginated 200 response.
 *
 * @param {import('express').Response} res
 * @param {*} data        - Array of items for the current page.
 * @param {Object} pagination - Pagination metadata.
 * @param {number} pagination.page  - Current page number.
 * @param {number} pagination.limit - Items per page.
 * @param {number} pagination.total - Total item count across all pages.
 * @param {string} [message='Success']
 * @returns {import('express').Response}
 */
const sendPaginated = (res, data, pagination, message = 'Success') => {
  return res.status(200).json({
    success: true,
    statusCode: 200,
    message,
    data,
    pagination: {
      page: pagination.page,
      limit: pagination.limit,
      total: pagination.total,
      totalPages: Math.ceil(pagination.total / pagination.limit),
    },
  });
};

/**
 * Send a 204 No Content response (e.g. successful DELETE with no body).
 *
 * @param {import('express').Response} res
 * @returns {import('express').Response}
 */
const sendNoContent = (res) => {
  return res.status(204).end();
};

/**
 * Send an error response with a specified status code.
 *
 * @param {import('express').Response} res
 * @param {number} statusCode - HTTP status code (4xx / 5xx).
 * @param {string} message    - Error description for the consumer.
 * @param {*} [errors]        - Optional field-level validation errors or extra detail.
 * @returns {import('express').Response}
 */
const sendError = (res, statusCode, message, errors = null) => {
  const body = {
    success: false,
    statusCode,
    message,
  };
  if (errors) {
    body.errors = errors;
  }
  return res.status(statusCode).json(body);
};

module.exports = {
  sendSuccess,
  sendCreated,
  sendPaginated,
  sendNoContent,
  sendError,
};
