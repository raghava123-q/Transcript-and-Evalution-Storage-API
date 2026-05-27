'use strict';

/**
 * @module routes/index
 * @description Central route aggregator for the AI Voice Interview System.
 *
 * Mounts all domain-specific sub-routers under their respective API prefixes
 * and provides a lightweight health-check endpoint.
 *
 * Prefix mapping:
 *   /api/session     → sessionRoutes
 *   /api/transcript  → transcriptRoutes
 *   /api/evaluation  → evaluationRoutes
 *   /api/health      → inline health-check
 */

const { Router } = require('express');
const sessionRoutes = require('./sessionRoutes');
const transcriptRoutes = require('./transcriptRoutes');
const evaluationRoutes = require('./evaluationRoutes');

const router = Router();

// ─── Domain sub-routers ─────────────────────────────────────────────────────────

router.use('/api/session', sessionRoutes);
router.use('/api/transcript', transcriptRoutes);
router.use('/api/evaluation', evaluationRoutes);

// ─── Health-check endpoint ──────────────────────────────────────────────────────

/**
 * @route   GET /api/health
 * @desc    Lightweight health-check for load balancers and monitoring tools.
 * @returns {{ status: string, timestamp: string, uptime: number }}
 */
router.get('/api/health', (req, res) => {
  return res.status(200).json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

module.exports = router;
