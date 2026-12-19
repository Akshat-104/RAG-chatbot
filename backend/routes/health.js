import express from 'express';
import getvectorStore from '../db/db.js';
import logger from '../utils/logger.js';

const router = express.Router();

/**
 * Health check endpoint - no auth required.
 * Returns server status, DB connectivity, and version.
 */
router.get('/healthz', async (req, res) => {
    try {
        const { client } = await getvectorStore();
        await client.db().admin().ping();
        res.status(200).json({
            status: 'ok',
            db: 'connected',
            version: process.env.npm_package_version || '1.0.0'
        });
    } catch (error) {
        logger.error({ err: error }, 'Health check failed');
        res.status(503).json({
            status: 'degraded',
            db: 'disconnected',
            version: process.env.npm_package_version || '1.0.0'
        });
    }
});

export default router;