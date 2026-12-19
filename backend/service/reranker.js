import { CohereClient } from "cohere-ai";
import 'dotenv/config';

const cohere = new CohereClient({ token: process.env.COHERE_API_KEY });

// Configurable via environment variables with sensible defaults
const RERANK_TOP_N = parseInt(process.env.RERANK_TOP_N || '5', 10);
const RERANK_MIN_SCORE = parseFloat(process.env.RERANK_MIN_SCORE || '0.15');

/**
 * Two-stage re-ranking: Cohere cross-encoder narrows broad vector hits
 * to the top-N most relevant chunks, filtering out low-confidence noise.
 */
export async function rerankChunks(documentTexts, query, candidates) {
    const rerank = await cohere.v2.rerank({
        documents: documentTexts,
        query: query,
        topN: RERANK_TOP_N,
        model: 'rerank-v3.5',
    });

    const rerankedChunks = rerank.results
        .filter(result => result.relevanceScore >= RERANK_MIN_SCORE) // drop low-confidence noise
        .map((result) => {
            const originalChunk = candidates[result.index];
            return {
                ...originalChunk,
                relevanceScore: result.relevanceScore,
            };
        });

    return rerankedChunks;
}
