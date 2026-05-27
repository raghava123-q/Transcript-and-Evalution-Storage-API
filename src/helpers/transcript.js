'use strict';

/**
 * @modulepers/transcript
 * @description Helper functions for manipulating and formatting transcript chunks.
 */

/**
 * Detects duplicate chunks by comparing new chunks against existing ones.
 * @param {Array<Object>} newChunks - The incoming chunks to save.
 * @param {Array<Object>} existingChunks - The chunks already in the database.
 * @returns {Array<number>} An array of indices from newChunks that are duplicates.
 */
const detectDuplicateChunks = (newChunks, existingChunks) => {
  const duplicateIndices = [];
  const existingSet = new Set(
    existingChunks.map(c => c.chunk_id).filter(Boolean)
  );
  
  // also track by content to avoid saving same text at same timestamp
  const existingContentSet = new Set(
    existingChunks.map(c => `${c.speaker}_${c.timestamp}_${c.text}`)
  );

  newChunks.forEach((chunk, index) => {
    if (chunk.chunk_id && existingSet.has(chunk.chunk_id)) {
      duplicateIndices.push(index);
    } else if (existingContentSet.has(`${chunk.speaker}_${chunk.timestamp}_${chunk.text}`)) {
      duplicateIndices.push(index);
    }
  });

  return duplicateIndices;
};

/**
 * Validates the sequence of chunks to find any missing sequence numbers.
 * @param {Array<Object>} chunks - The chunks sorted by sequence_number.
 * @returns {Object} Object containing an array of missing sequence numbers.
 */
const validateChunkSequence = (chunks) => {
  if (!chunks || chunks.length === 0) return { missingSequences: [] };
  
  const missingSequences = [];
  // Assuming chunks are already sorted by sequence_number
  const minSeq = chunks[0].sequence_number;
  const maxSeq = chunks[chunks.length - 1].sequence_number;
  
  const sequenceSet = new Set(chunks.map(c => c.sequence_number));
  
  for (let i = minSeq; i <= maxSeq; i++) {
    if (!sequenceSet.has(i)) {
      missingSequences.push(i);
    }
  }
  
  return { missingSequences };
};

/**
 * Merges consecutive partial chunks from the same speaker.
 * @param {Array<Object>} chunks - Array of chunk objects ordered by sequence.
 * @returns {Array<Object>} Array of merged chunk objects.
 */
const mergePartialChunks = (chunks) => {
  if (!chunks || chunks.length === 0) return [];

  const merged = [];
  let currentMergedChunk = null;

  for (const chunk of chunks) {
    if (!currentMergedChunk) {
      currentMergedChunk = { ...chunk };
      continue;
    }

    // If same speaker and previous was partial, we merge them
    if (currentMergedChunk.speaker === chunk.speaker && currentMergedChunk.partial) {
      currentMergedChunk.text = `${currentMergedChunk.text} ${chunk.text}`.trim();
      currentMergedChunk.partial = chunk.partial;
      // update timestamp or confidence if needed, keep the original start timestamp
      if (chunk.confidence !== null && chunk.confidence !== undefined) {
          // Average confidence or just take latest, we take latest for simplicity
          currentMergedChunk.confidence = chunk.confidence;
      }
    } else {
      merged.push(currentMergedChunk);
      currentMergedChunk = { ...chunk };
    }
  }

  if (currentMergedChunk) {
    merged.push(currentMergedChunk);
  }

  return merged;
};

/**
 * Formats an array of chunks into a human-readable transcript.
 * @param {Array<Object>} chunks - Array of merged chunk objects.
 * @returns {string} Formatted transcript string.
 */
const formatTranscriptText = (chunks) => {
  return chunks.map(chunk => {
    const speakerLabel = chunk.speaker.toUpperCase();
    return `${speakerLabel}: ${chunk.text}`;
  }).join('\n\n');
};

/**
 * Reconstructs the full transcript text from an array of chunks.
 * In this implementation, it's an alias to formatTranscriptText.
 * @param {Array<Object>} chunks - Array of merged chunk objects.
 * @returns {string} Formatted transcript string.
 */
const reconstructTranscript = (chunks) => {
  return formatTranscriptText(chunks);
};

module.exports = {
  detectDuplicateChunks,
  validateChunkSequence,
  mergePartialChunks,
  formatTranscriptText,
  reconstructTranscript,
};
