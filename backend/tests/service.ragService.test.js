/**
 * Regression tests for RAG service userId preFilter and page metadata handling.
 * Uses mocked vectorStore and reranker (no external Atlas/Gemini/Cohere calls).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { processRAGQuery } from '../service/ragService.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

test('similaritySearch filters strictly on top-level userId (not metadata.userId)', async () => {
    let capturedArgs = null;
    const storedDocs = [
        { pageContent: 'User A secret note', metadata: { source: 'a.txt', page: 0, userId: USER_A } },
        { pageContent: 'User B secret note', metadata: { source: 'b.txt', page: 0, userId: USER_B } },
    ];

    const getVectorStoreFn = async () => ({
        vectorStore: {
            async similaritySearch(query, k, filter) {
                capturedArgs = { query, k, filter };
                // Simulate MongoDB Atlas filtering on top-level `userId`
                return storedDocs.filter((doc) => doc.metadata.userId === filter?.preFilter?.userId);
            },
        },
    });

    const rerankChunksFn = async (texts, query, candidates) =>
        candidates.map((c) => ({ ...c, relevanceScore: 0.92 }));

    const result = await processRAGQuery('secret note', USER_A, {
        getVectorStoreFn,
        rerankChunksFn,
    });

    assert.equal(capturedArgs.query, 'secret note');
    assert.equal(capturedArgs.k, 15);
    assert.deepEqual(capturedArgs.filter, { preFilter: { userId: USER_A } });
    assert.equal(capturedArgs.filter.preFilter['metadata.userId'], undefined);
    assert.equal(result.noResults, false);
    assert.equal(result.sources.length, 1);
    assert.equal(result.sources[0].filename, 'a.txt');
    assert.equal(result.sources[0].page, 0, 'page 0 must not be coerced to N/A');
    assert.match(result.prompt, /User A secret note/);
    assert.doesNotMatch(result.prompt, /User B secret note/);
});

test('returns noResults when user has no matching documents', async () => {
    const getVectorStoreFn = async () => ({
        vectorStore: {
            async similaritySearch() {
                return [];
            },
        },
    });

    let rerankCalled = false;
    const result = await processRAGQuery('anything', USER_A, {
        getVectorStoreFn,
        rerankChunksFn: async () => {
            rerankCalled = true;
            return [];
        },
    });

    assert.equal(rerankCalled, false);
    assert.deepEqual(result, { prompt: null, sources: [], noResults: true });
});

test('returns noResults when reranker filters out all chunks', async () => {
    const getVectorStoreFn = async () => ({
        vectorStore: {
            async similaritySearch() {
                return [{ pageContent: 'low relevance', metadata: { source: 'x.md', page: 0, userId: USER_A } }];
            },
        },
    });

    const result = await processRAGQuery('unrelated', USER_A, {
        getVectorStoreFn,
        rerankChunksFn: async () => [],
    });

    assert.deepEqual(result, { prompt: null, sources: [], noResults: true });
});
