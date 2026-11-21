import express from 'express';
import 'dotenv/config';
import cors from 'cors';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import getvectorStore from './db/db.js';
import { Document } from '@langchain/core/documents';
import { PDFParse } from 'pdf-parse';
import mammoth from 'mammoth';
import { GoogleGenAI } from '@google/genai';
import { processRAGQuery } from './service/ragService.js';
import { checkGroundedness } from './service/guardrails.js';

const app = express();
app.use(express.json());
app.use(cors());

// Rate limiting — 20 requests per minute per IP
const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    message: { error: 'Too many requests. Please wait a moment.' },
});
app.use('/api/', apiLimiter);

const upload = multer({ storage: multer.memoryStorage() });
const PORT = process.env.PORT;
const ai = new GoogleGenAI({ apiKey: process.env.GOOGLE_API_KEY });

// ─── Middleware: userId validation ───────────────────────────────────────────
// function requireUserId(req, res, next) {
//     const userId = req.body?.userId || req.query?.userId;
//     if (!userId || typeof userId !== 'string' || userId.length < 10) {
//         return res.status(400).json({ error: 'A valid userId is required.' });
//     }
//     const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
//     if (!uuidRegex.test(userId)) {
//         return res.status(400).json({ error: 'userId must be a valid UUID.' });
//     }
//     next();
// }

// ─── Helper: format-aware text extraction ────────────────────────────────────
async function extractText(buffer, originalName) {
    const ext = originalName.split('.').pop().toLowerCase();

    switch (ext) {
        case 'pdf': {
            const parser = new PDFParse({
                data: new Uint8Array(buffer)
            });
            const { pages } = await parser.getText();
            return pages.map((page) => ({ text: page.text.trim(), page: (page.num || 1) - 1 })).filter(p => p.text.length > 0);
        }
        case 'docx': {
            const result = await mammoth.extractRawText({ buffer });
            return [{ text: result.value, page: 0 }];
        }
        case 'md':
        case 'txt': {
            const text = buffer.toString('utf-8');
            return [{ text, page: 0 }];
        }
        default:
            throw new Error(`Unsupported file format: .${ext}. Supported: .pdf, .docx, .md, .txt`);
    }
}

// ─── Start Server ────────────────────────────────────────────────────────────
async function startServer() {
    app.listen(PORT, () => {
        console.log(`Server is running at PORT ${PORT}`);
    });
}
startServer();

// ─── Upload & Ingestion (scoped to userId) ───────────────────────────────────
app.post('/api/upload', upload.single('file'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No file uploaded.' });
        }

        const userId = req.body.userId;

        // Step A: Extract text using format-aware extractor
        const pages = await extractText(req.file.buffer, req.file.originalname);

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

        res.status(200).json({
            success: true,
            message: `Successfully processed ${splitDocs.length} chunks and saved.`,
        });
    } catch (error) {
        console.error('Upload Error:', error);
        res.status(500).json({ error: error.message || 'Internal server error during document processing.' });
    }
});

// ─── Get Documents (scoped to userId with robust fallbacks) ──────────────────
app.get('/api/documents', async (req, res) => {
    try {
        const userId = req.user?.id || req.userId || req.query.userId;
        const { vectorStore } = await getvectorStore();

        // 1. Try fetching documents explicitly matching this userId
        let filenames = await vectorStore.collection.distinct('source', { userId: userId });

        // 2. Fallback: if none found, check for documents without userId (legacy/global)
        if (!filenames || filenames.length === 0) {
            filenames = await vectorStore.collection.distinct(
                'metadata.source',
                { $or: [{ "metadata.userId": { $exists: false } }, { "metadata.userId": null }, { "metadata.userId": "" }] }
            );
        }

        // 3. Final fallback: return all distinct sources in the collection
        if (!filenames || filenames.length === 0) {
            filenames = await vectorStore.collection.distinct('source');
        }

        res.status(200).json({ success: true, filenames: (filenames || []).filter(Boolean) });
    } catch (error) {
        console.error('Fetch Docs Error:', error);
        res.status(500).json({ error: 'Failed to fetch documents' });
    }
});

// ─── Delete Documents (scoped to userId + filename with fallback) ─────────────
app.delete('/api/documents/:filename', async (req, res) => {
    try {
        const { vectorStore } = await getvectorStore();
        const filename = decodeURIComponent(req.params.filename);
        const userId = req.query.userId;

        let result = await vectorStore.collection.deleteMany({
            "source": filename,
            $or: [
                { "metadata.userId": userId },
                { "metadata.userId": { $exists: false } },
                { "metadata.userId": null },
                { "metadata.userId": "" }
            ]
        });

        if (result.deletedCount === 0) {
            result = await vectorStore.collection.deleteMany({
                "source": filename,
            });
        }

        if (result.deletedCount === 0) {
            return res.status(404).json({ error: 'Document not found.' });
        }
        res.status(200).json({
            success: true,
            message: `Successfully deleted ${result.deletedCount} chunks for "${filename}".`,
        });
    } catch (error) {
        console.log(error);
        res.status(500).json({ error: 'Failed to delete document.' });
    }
});

// ─── Question Answering — Single-call streaming with SSE ─────────────────────
app.post('/api/ask', async (req, res) => {
    const { question, userId } = req.body;
    try {
        // Retrieve + re-rank (returns prompt + sources, no LLM call)
        const ragResult = await processRAGQuery(question, userId);

        // Set SSE headers
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');

        if (ragResult.noResults) {
            res.write(`data: ${JSON.stringify({ type: 'metadata', sources: [] })}\n\n`);
            res.write(`data: ${JSON.stringify({ type: 'text', text: 'No relevant documents found for your query within your uploaded files. Please upload documents first.' })}\n\n`);
            res.write('data: [DONE]\n\n');
            return res.end();
        }

        // Build source metadata with field names the frontend expects
        const sourcesForClient = ragResult.sources.map(src => ({
            citationId: src.id,
            filename: src.filename,
            pageNumber: src.page,
            text: src.snippet,
        }));

        // Send metadata FIRST (before any text tokens)
        res.write(`data: ${JSON.stringify({ type: 'metadata', sources: sourcesForClient })}\n\n`);

        // SINGLE streaming LLM call with the full RAG context prompt
        const responseStream = await ai.models.generateContentStream({
            model: "gemini-2.5-flash",
            contents: ragResult.prompt,
        });

        let fullAnswer = '';
        for await (const chunk of responseStream) {
            const textToken = chunk.text || '';
            if (textToken) {
                fullAnswer += textToken;
                res.write(`data: ${JSON.stringify({ type: 'text', text: textToken })}\n\n`);
            }
        }

        // Async groundedness verification (sent as final event before DONE)
        try {
            const groundednessResult = await checkGroundedness(fullAnswer, ragResult.sources);
            res.write(`data: ${JSON.stringify({
                type: 'groundedness',
                score: groundednessResult.score,
                grounded: groundednessResult.grounded,
                explanation: groundednessResult.explanation,
            })}\n\n`);
        } catch (gErr) {
            console.warn("Groundedness check skipped:", gErr.message);
        }

        res.write('data: [DONE]\n\n');
        res.end();
    } catch (error) {
        console.error('API Ask Error:', error);

        if (!res.headersSent) {
            if (error.status === 503) {
                return res.status(503).json({ error: 'Model is experiencing high demand. Please try again in a moment.' });
            }
            return res.status(500).json({ error: error.message || 'Internal Server Error' });
        } else {
            res.write(`data: ${JSON.stringify({ type: 'text', text: '\n\n⚠️ **Error:** Stream interrupted. Please try again.' })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
        }
    }
});
