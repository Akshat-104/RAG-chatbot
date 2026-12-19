import 'dotenv/config';
import { rerankChunks } from "./reranker.js";
import getvectorStore from "../db/db.js";
import logger from "../utils/logger.js";

/**
 * Processes a RAG query: retrieves chunks, re-ranks, builds a citation-aware
 * prompt. Returns the prompt and source metadata — does NOT call the LLM.
 * The caller (Express route) is responsible for streaming the LLM response.
 */
export async function processRAGQuery(userQuery, userId, deps = {}) {
    const getVectorStoreFn = deps.getVectorStoreFn || getvectorStore;
    const rerankChunksFn = deps.rerankChunksFn || rerankChunks;

    try {
        const { vectorStore } = await getVectorStoreFn();

        // Stage 1: Broad vector similarity search, strictly scoped to this user.
        // @langchain/mongodb spreads Document.metadata onto top-level MongoDB fields,
        // so userId is stored at top-level `userId` (not `metadata.userId`).
        const candidateDocs = await vectorStore.similaritySearch(userQuery, 15, {
            preFilter: { userId }
        });

        if (!candidateDocs || candidateDocs.length === 0) {
            return {
                prompt: null,
                sources: [],
                noResults: true,
            };
        }

        // Stage 2: Cohere cross-encoder re-ranking
        const documentText = candidateDocs.map((doc) => doc.pageContent);
        const reRankRes = await rerankChunksFn(documentText, userQuery, candidateDocs);

        // Guard: all chunks fell below the relevance threshold
        if (!reRankRes || reRankRes.length === 0) {
            return {
                prompt: null,
                sources: [],
                noResults: true,
            };
        }

        // Build numbered context from the RE-RANKED results (not candidateDocs)
        const contextText = reRankRes
            .map((doc, idx) =>
                `[Source ${idx + 1}] (${doc.metadata?.source || 'Document'}, Page ${doc.metadata?.page ?? 'N/A'}):\n${doc.pageContent}`
            )
            .join("\n\n---\n\n");

        // Citation-aware system prompt
        const prompt = `You are an expert tutor. Answer the question accurately using ONLY the provided context below.

CRITICAL CITATION RULES:
- You MUST cite sources using bracketed reference tags like [1], [2], [3] inline in your answer wherever you use information from a source.
- Every factual claim MUST have at least one citation tag.
- If the context does not contain enough information to answer, say "I don't have enough information in the provided documents to answer this."
- Do NOT use information from outside the provided context.

Context:
${contextText}

Question: ${userQuery}

Answer (remember to cite with [1], [2], etc.):`;

        // Build sources from the RE-RANKED results — these match what Gemini sees
        const sources = reRankRes.map((d, index) => ({
            id: index + 1,
            filename: d.metadata?.source || d.metadata?.filename || 'Document.pdf',
            page: d.metadata?.page ?? d.metadata?.pageNumber ?? 'N/A',
            snippet: d.pageContent,
            relevanceScore: d.relevanceScore,
        }));

        return { prompt, sources, noResults: false };
    } catch (err) {
        logger.error({ err }, 'RAG Query Error');
        throw err;
    }
}
