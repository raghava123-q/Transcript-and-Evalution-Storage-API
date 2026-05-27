'use strict';

/**
 * @fileoverview Pagination helper utilities for the AI Voice Interview System.
 * Standardizes pagination logic across all list endpoints. Parses query
 * parameters, validates bounds, and builds response metadata.
 *
 * @module utils/pagination
 * @example
 *   const { parsePaginationParams, buildPaginationMeta } = require('./utils/pagination');
 *
 *   // In a controller:
 *   const { page, limit, offset } = parsePaginationParams(req.query);
 *   const { data, count } = await sessionRepo.findAll({ limit, offset });
 *   const meta = buildPaginationMeta(count, page, limit);
 */

const { PAGINATION } = require('../config/constants');

/**
 * Parses and validates pagination parameters from an HTTP query string.
 * Applies sensible defaults and enforces maximum limits to prevent
 * excessive data fetching.
 *
 * @param {Object} query - Express req.query object
 * @param {string|number} [query.page] - Requested page number (1-indexed)
 * @param {string|number} [query.limit] - Items per page
 * @returns {Object} Validated pagination parameters
 * @returns {number} return.page - Validated page number (minimum 1)
 * @returns {number} return.limit - Validated items per page (1 to MAX_LIMIT)
 * @returns {number} return.offset - Calculated offset for SQL OFFSET clause
 *
 * @example
 *   parsePaginationParams({ page: '2', limit: '25' })
 *   // => { page: 2, limit: 25, offset: 25 }
 *
 *   parsePaginationParams({})
 *   // => { page: 1, limit: 50, offset: 0 }
 *
 *   parsePaginationParams({ page: '-1', limit: '9999' })
 *   // => { page: 1, limit: 500, offset: 0 }
 */
function parsePaginationParams(query = {}) {
  // Parse page: must be a positive integer, default to 1
  let page = parseInt(query.page, 10);
  if (isNaN(page) || page < 1) {
    page = PAGINATION.DEFAULT_PAGE;
  }

  // Parse limit: must be between 1 and MAX_LIMIT, default to DEFAULT_LIMIT
  let limit = parseInt(query.limit, 10);
  if (isNaN(limit) || limit < 1) {
    limit = PAGINATION.DEFAULT_LIMIT;
  } else if (limit > PAGINATION.MAX_LIMIT) {
    limit = PAGINATION.MAX_LIMIT;
  }

  // Calculate the zero-based offset for database queries
  const offset = (page - 1) * limit;

  return { page, limit, offset };
}

/**
 * Builds pagination metadata for API responses.
 * Provides all the information a client needs to implement
 * next/previous page navigation.
 *
 * @param {number} total - Total number of matching records in the database
 * @param {number} page - Current page number (1-indexed)
 * @param {number} limit - Items per page
 * @returns {Object} Pagination metadata
 * @returns {number} return.totalRecords - Total matching records
 * @returns {number} return.totalPages - Total number of pages
 * @returns {number} return.currentPage - Current page number
 * @returns {number} return.perPage - Items per page
 * @returns {boolean} return.hasNextPage - Whether a next page exists
 * @returns {boolean} return.hasPreviousPage - Whether a previous page exists
 *
 * @example
 *   buildPaginationMeta(150, 2, 50)
 *   // => {
 *   //   totalRecords: 150, totalPages: 3, currentPage: 2,
 *   //   perPage: 50, hasNextPage: true, hasPreviousPage: true
 *   // }
 */
function buildPaginationMeta(total, page, limit) {
  // Ensure total is non-negative
  const totalRecords = Math.max(0, parseInt(total, 10) || 0);
  const totalPages = Math.ceil(totalRecords / limit) || 1;

  return {
    totalRecords,
    totalPages,
    currentPage: page,
    perPage: limit,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1
  };
}

module.exports = { parsePaginationParams, buildPaginationMeta };
