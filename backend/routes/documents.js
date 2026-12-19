import express from 'express';
import getvectorStore from '../db/db.js';
import { getCachedDocuments, setCachedDocuments, invalidateDocsCache } from '../utils/cache.js';
import logger from '../utils/logger.js';

const router = express.Router();

/**
 * GET /api/documents - List user's documents (with pagination + caching)
 * Query params: page (default 1), limit (default 20, max 50)
 */
router.get('/documents', async (req, res) => {
    try {
        const userId = req.userId; // validated by middleware
        const { vectorStore } = await getvectorStore();

        // Pagination params (defaults: page=1, limit=20)
        const page = Math.max(1, parseInt(req.query.page || '1', 10));
        const limit = Math.min(50, Math.max(1, parseInt(req.query.limit || '20', 10)));
        const skip = (page - 1) * limit;

        // Check cache first
        const cached = getCachedDocuments(userId);
        let filenames = cached;

        if (!filenames) {
            // Fetch all distinct filenames for this user
            filenames = await vectorStore.collection.distinct('source', { 'metadata.userId': userId });
            filenames = (filenames || []).filter(Boolean).sort();
            setCachedDocuments(userId, filenames);
        }

        const total = filenames.length;
        const paginated = filenames.slice(skip, skip + limit);
        const totalPages = Math.ceil(total / limit);

        res.status(200).json({
            success: true,
            filenames: paginated,
            pagination: {
                page,
                limit,
                total,
                totalPages,
                hasNext: page < totalPages,
                hasPrev: page > 1
            }
        });
    } catch (error) {
        logger.error({ err: error, userId: req.userId }, 'Fetch Docs Error');
        res.status(500).json({ error: 'Failed to fetch documents' });
    }
});

/**
 * DELETE /api/documents/:filename - Delete a document (scoped to userId)
 */
router.delete('/documents/:filename', async (req, res) => {
    try {
        const { vectorStore } = await getvectorStore();
        const filename = decodeURIComponent(req.params.filename);
        const userId = req.userId; // validated by middleware

        const result = await vectorStore.collection.deleteMany({
            "source": filename,
            "metadata.userId": userId
        });

        if (result.deletedCount === 0) {
            return res.status(404).json({ error: 'Document not found.' });
        }

        // Invalidate cache for this user
        invalidateDocsCache(userId);

        res.status(200).json({
            success: true,
            message: `Successfully deleted ${result.deletedCount} chunks for "${filename}".`,
        });
    } catch (error) {
        logger.error({ err: error, userId: req.userId, filename: req.params.filename }, 'Delete Error');
        res.status(500).json({ error: 'Failed to delete document.' });
    }
});

export default router;