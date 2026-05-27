'use strict';

/**
 * @fileoverview Transcript compression utilities using Node.js built-in zlib.
 * Large transcripts (>50 KB) are gzip-compressed before storage to reduce
 * database storage costs and network transfer times. Compression is transparent
 * to consumers — they call shouldCompress() to decide, then compress/decompress
 * as needed.
 *
 * @module utils/compression
 * @example
 *   const { compressTranscript, decompressTranscript, shouldCompress } = require('./utils/compression');
 *
 *   const transcript = buildFullTranscript(chunks);
 *   if (shouldCompress(transcript)) {
 *     const compressed = await compressTranscript(transcript);
 *     // store compressed buffer
 *   }
 */

const zlib = require('zlib');
const { promisify } = require('util');
const { COMPRESSION } = require('../config/constants');

/** Promisified zlib functions for async/await usage */
const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

/**
 * Determines whether a transcript text should be compressed.
 * Returns true when the UTF-8 byte length exceeds the configured threshold (50 KB).
 * Uses Buffer.byteLength for accurate measurement (multi-byte characters count correctly).
 *
 * @param {string} text - The transcript text to evaluate
 * @returns {boolean} True if the text exceeds the compression threshold
 *
 * @example
 *   if (shouldCompress(fullTranscript)) {
 *     const compressed = await compressTranscript(fullTranscript);
 *   }
 */
function shouldCompress(text) {
  if (!text || typeof text !== 'string') {
    return false;
  }
  return Buffer.byteLength(text, 'utf8') > COMPRESSION.THRESHOLD_BYTES;
}

/**
 * Compresses transcript text using gzip.
 * The text is encoded as UTF-8 before compression. The resulting Buffer
 * can be stored as a binary column or base64-encoded for JSON storage.
 *
 * @async
 * @param {string} text - The transcript text to compress
 * @returns {Promise<Buffer>} Gzip-compressed buffer
 * @throws {Error} If text is not a non-empty string or compression fails
 *
 * @example
 *   const compressed = await compressTranscript(largeTranscript);
 *   console.log(`Compressed from ${original.length} to ${compressed.length} bytes`);
 */
async function compressTranscript(text) {
  if (!text || typeof text !== 'string') {
    throw new Error('compressTranscript requires a non-empty string');
  }

  const inputBuffer = Buffer.from(text, 'utf8');

  // Use compression level 6 (default) — good balance between speed and ratio
  const compressed = await gzip(inputBuffer, { level: zlib.constants.Z_DEFAULT_COMPRESSION });

  return compressed;
}

/**
 * Decompresses a gzip-compressed transcript buffer back to UTF-8 text.
 * Accepts both raw Buffers and base64-encoded strings (for JSON transport).
 *
 * @async
 * @param {Buffer|string} data - Gzip-compressed data (Buffer or base64 string)
 * @returns {Promise<string>} Decompressed UTF-8 transcript text
 * @throws {Error} If data is not a valid Buffer/string or decompression fails
 *
 * @example
 *   const text = await decompressTranscript(compressedBuffer);
 *   console.log(text); // Original transcript text
 */
async function decompressTranscript(data) {
  if (!data) {
    throw new Error('decompressTranscript requires a non-empty Buffer or base64 string');
  }

  // Support base64-encoded strings (common when data passes through JSON)
  let buffer;
  if (Buffer.isBuffer(data)) {
    buffer = data;
  } else if (typeof data === 'string') {
    buffer = Buffer.from(data, 'base64');
  } else {
    throw new Error('decompressTranscript expects a Buffer or base64-encoded string');
  }

  const decompressed = await gunzip(buffer);

  return decompressed.toString('utf8');
}

/**
 * Calculates compression statistics for reporting and monitoring.
 * Useful for logging compression effectiveness or displaying in admin dashboards.
 *
 * @param {string} originalText - The original uncompressed text
 * @param {Buffer} compressedData - The compressed buffer
 * @returns {Object} Compression statistics
 * @returns {number} return.originalBytes - Original size in bytes
 * @returns {number} return.compressedBytes - Compressed size in bytes
 * @returns {number} return.savedBytes - Bytes saved by compression
 * @returns {string} return.compressionRatio - Ratio as a percentage string (e.g. '72.5%')
 * @returns {string} return.originalFormatted - Human-readable original size
 * @returns {string} return.compressedFormatted - Human-readable compressed size
 *
 * @example
 *   const stats = getCompressionStats(originalText, compressedBuffer);
 *   // { originalBytes: 102400, compressedBytes: 28160, savedBytes: 74240,
 *   //   compressionRatio: '72.50%', originalFormatted: '100.00 KB', compressedFormatted: '27.50 KB' }
 */
function getCompressionStats(originalText, compressedData) {
  const originalBytes = Buffer.byteLength(originalText, 'utf8');
  const compressedBytes = Buffer.isBuffer(compressedData)
    ? compressedData.length
    : Buffer.byteLength(compressedData, 'base64');
  const savedBytes = originalBytes - compressedBytes;
  const ratio = originalBytes > 0
    ? ((savedBytes / originalBytes) * 100).toFixed(2)
    : '0.00';

  return {
    originalBytes,
    compressedBytes,
    savedBytes,
    compressionRatio: `${ratio}%`,
    originalFormatted: `${(originalBytes / 1024).toFixed(2)} KB`,
    compressedFormatted: `${(compressedBytes / 1024).toFixed(2)} KB`
  };
}

module.exports = {
  compressTranscript,
  decompressTranscript,
  shouldCompress,
  getCompressionStats
};
