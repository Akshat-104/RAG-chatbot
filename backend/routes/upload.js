import express from 'express';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { Document } from '@langchain/core/documents';
import getvectorStore from '../db/db.js';
import { extractText } from '../utils/extractText.js';
import { invalidateDocsCache } from '../utils/cache.js';
import logger from '../utils/logger.js';

const router = express.Router();

// Multer: Disk storage for large uploads (prevents OOM)
const uploadsDir = path.join(process.cwd(), 'uploads');
if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
}
const upload = multer({
    storage: multer.diskStorage({
        destination: uploadsDir,
        filename: (req, file, cb) => {
            const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
            cb(null, uniqueSuffix + '-' + file.originalname);
        }
    }),
    limits: { fileSize: 25 * 1024 * 1024 } // 25MB
});

/**
 * POST /api/upload - Upload and ingest a document (scoped to userId)
 */
router.post('/upload', upload.single('file'), async (req, res) => {
    const uploadedFilePath = req.file?.path;
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No file uploaded.' });
        }

        const userId = req.userId; // validated by middleware

        // Step A: Extract text using format-aware extractor (reads from disk)
        const fileBuffer = fs.readFileSync(uploadedFilePath);
        const pages = await extractText(fileBuffer, req.file.originalname);

        if (!pages || pages.length === 0 || pages.every(p => !p.text || p.text.trim().length === 0)) {
            return res.status(400).json({ error: 'No readable text found in the uploaded document. If this is a scanned PDF or image, please provide a text-based document.' });
        }

        const docs = pages
            .filter(page => page.text && page.text.trim().length > 0)
            .map((page) => {
                return new Document({
                    pageContent: page.text.trim(),
                    metadata: { source: req.file.originalname, page: page.page, userId },
                });
            });

        if (docs.length === 0) {
            return res.status(400).json({ error: 'No valid text content found in document.' });
        }

        // Step B: Chunking text
        const splitter = new RecursiveCharacterTextSplitter({
            chunkSize: 1000,
            chunkOverlap: 200,
        });
        const splitDocs = await splitter.splitDocuments(docs);

        if (!splitDocs || splitDocs.length === 0) {
            return res.status(400).json({ error: 'Could not generate document chunks from the uploaded file.' });
        }

        // Step C: Save to MongoDB
        const { vectorStore } = await getvectorStore();
        await vectorStore.addDocuments(splitDocs);

        // Invalidate cache for this user
        invalidateDocsCache(userId);

        res.status(200).json({
            success: true,
            message: `Successfully processed ${splitDocs.length} chunks and saved.`,
        });
    } catch (error) {
        logger.error({ err: error, userId: req.userId, file: req.file?.originalname }, 'Upload Error');
        res.status(500).json({ error: error.message || 'Internal server error during document processing.' });
    } finally {
        // Clean up uploaded file from disk
        if (uploadedFilePath && fs.existsSync(uploadedFilePath)) {
            fs.unlinkSync(uploadedFilePath);
        }
    }
});

export default router;