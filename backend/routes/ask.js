import express from 'express';
import { GoogleGenAI } from '@google/genai';
import { processRAGQuery } from '../service/ragService.js';
import { checkGroundedness } from '../service/guardrails.js';
import logger from '../utils/logger.js';

const router = express.Router();
const ai = new GoogleGenAI({ apiKey: process.env.GOOGLE_API_KEY });

/**
 * POST /api/ask - Question answering with SSE streaming
 */
router.post('/ask', async (req, res) => {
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
            logger.warn({ err: gErr, userId: req.userId }, 'Groundedness check skipped');
        }

        res.write('data: [DONE]\n\n');
        res.end();
    } catch (error) {
        logger.error({ err: error, userId: req.userId }, 'API Ask Error');

        if (!res.headersSent) {
            if (error.status === 503) {
                return res.status(503).json({ error: 'Model is experiencing high demand. Please try again in a moment.' });
            }
            return res.status(500).json({ error: error.message || 'Internal Server Error' });
        } else {
            // Send error as structured SSE event so frontend can parse consistently
            res.write(`data: ${JSON.stringify({ type: 'error', error: error.message || 'Stream interrupted. Please try again.' })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
        }
    }
});

export default router;