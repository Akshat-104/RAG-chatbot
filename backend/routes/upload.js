import express from 'express';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { Document } from '@langchain/core/documents';
import getvectorStore from '../db/db.js';
import { requireUserId } from '../middleware/auth.js';
import { extractText } from '../utils/extractText.js';
import { invalidateDocsCache } from '../utils/cache.js';
import logger from '../utils/logger.js';

// Multer: Disk storage for large uploads (prevents OOM)
const DEFAULT_UPLOADS_DIR = path.join(process.cwd(), 'uploads');
const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25MB

async function safeUnlink(filePath) {
    if (!filePath) return;
    try {
        await fs.promises.unlink(filePath);
    } catch (err) {
        if (err.code !== 'ENOENT') {
            logger.warn({ err, filePath }, 'Failed to clean up temporary upload file');
        }
    }
}

/**
 * Creates the upload router. Accepts optional DI overrides for testing.
 */
export function createUploadRouter({
    getVectorStoreFn = getvectorStore,
    extractTextFn = extractText,
    uploadsDir = DEFAULT_UPLOADS_DIR,
} = {}) {
    const router = express.Router();

    const ensureUploadsDir = (cb) => {
        fs.promises.mkdir(uploadsDir, { recursive: true })
            .then(() => cb(null, uploadsDir))
            .catch((err) => cb(err));
    };

    const upload = multer({
        storage: multer.diskStorage({
            destination: (req, file, cb) => ensureUploadsDir(cb),
            filename: (req, file, cb) => {
                const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
                const safeName = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
                cb(null, `${uniqueSuffix}-${safeName}`);
            }
        }),
        limits: {
            fileSize: MAX_FILE_SIZE_BYTES,
            files: 1,
            fields: 5,
        }
    });

    // Parse multipart/form-data first so req.body.userId is populated before requireUserId runs
    const parseSingleFile = (req, res, next) => {
        upload.single('file')(req, res, (err) => {
            if (!err) return next();
            if (err instanceof multer.MulterError) {
                const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
                const message = err.code === 'LIMIT_FILE_SIZE'
                    ? 'File exceeds the 25 MB upload limit.'
                    : `Invalid upload request: ${err.message}`;
                return res.status(status).json({ error: message });
            }
            logger.error({ err }, 'Multer upload error');
            return res.status(500).json({ error: 'Failed to process uploaded file.' });
        });
    };

    // Enforce UUID validation after multipart parsing, cleaning up the temp file on rejection
    const requireUploadUserId = (req, res, next) => {
        requireUserId(req, res, async (err) => {
            if (err) {
                await safeUnlink(req.file?.path);
                return next(err);
            }
            return next();
        });
        if (!req.userId && req.file?.path) {
            void safeUnlink(req.file.path);
        }
    };

    /**
     * POST /api/upload - Upload and ingest a document (scoped to userId)
     */
    router.post('/upload', parseSingleFile, requireUploadUserId, async (req, res) => {
        const uploadedFilePath = req.file?.path;
        try {
            if (!req.file) {
                return res.status(400).json({ error: 'No file uploaded.' });
            }

            const userId = req.userId; // validated by requireUploadUserId
            const originalName = path.basename(req.file.originalname);

            // Step A: Extract text using format-aware extractor (reads from disk)
            const fileBuffer = await fs.promises.readFile(uploadedFilePath);
            const pages = await extractTextFn(fileBuffer, originalName);

            if (!pages || pages.length === 0 || pages.every(p => !p.text || p.text.trim().length === 0)) {
                return res.status(400).json({ error: 'No readable text found in the uploaded document. If this is a scanned PDF or image, please provide a text-based document.' });
            }

            const docs = pages
                .filter(page => page.text && page.text.trim().length > 0)
                .map((page) => {
                    return new Document({
                        pageContent: page.text.trim(),
                        metadata: { source: originalName, page: page.page, userId },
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
            const { vectorStore } = await getVectorStoreFn();
            await vectorStore.addDocuments(splitDocs);

            // Invalidate cache for this user
            invalidateDocsCache(userId);

            res.status(200).json({
                success: true,
                message: `Successfully processed ${splitDocs.length} chunks and saved.`,
            });
        } catch (error) {
            if (error.statusCode === 400) {
                return res.status(400).json({ error: error.message });
            }
            logger.error({ err: error, userId: req.userId, file: req.file?.originalname }, 'Upload Error');
            res.status(500).json({ error: 'Internal server error during document processing.' });
        } finally {
            // Clean up uploaded file from disk
            await safeUnlink(uploadedFilePath);
        }
    });

    return router;
}

export default createUploadRouter();