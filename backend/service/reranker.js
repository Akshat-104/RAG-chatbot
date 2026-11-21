import { CohereClient } from "cohere-ai";
import 'dotenv/config';

const cohere = new CohereClient({ token: process.env.COHERE_API_KEY });

/**
 * Two-stage re-ranking: Cohere cross-encoder narrows broad vector hits
 * to the top-N most relevant chunks, filtering out low-confidence noise.
 */
export async function rerankChunks(documentTexts, query, candidates) {
    const rerank = await cohere.v2.rerank({
        documents: documentTexts,
        query: query,
        topN: 5,
        model: 'rerank-v3.5',
    });

    const rerankedChunks = rerank.results
        .filter(result => result.relevanceScore >= 0.15) // drop low-confidence noise
        .map((result) => {
            const originalChunk = candidates[result.index];
            return {
                ...originalChunk,
                relevanceScore: result.relevanceScore,
            };
        });

    return rerankedChunks;
}
