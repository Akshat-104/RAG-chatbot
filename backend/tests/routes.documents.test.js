/**
 * Regression tests for GET /api/documents and DELETE /api/documents/:filename.
 * Uses a mocked MongoDB collection shaped like @langchain/mongodb documents
 * (top-level `text`, `source`, `page`, `userId` — no nested `metadata` object).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createDocumentsRouter } from '../routes/documents.js';
import { invalidateDocsCache } from '../utils/cache.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

function createMockCollection(initialDocs) {
    const docs = [...initialDocs];
    const queries = { distinct: [], deleteMany: [] };

    return {
        docs,
        queries,
        async distinct(field, filter) {
            queries.distinct.push({ field, filter });
            const matched = docs.filter((doc) =>
                Object.entries(filter).every(([key, value]) => doc[key] === value)
            );
            return [...new Set(matched.map((doc) => doc[field]))];
        },
        async deleteMany(filter) {
            queries.deleteMany.push(filter);
            let deletedCount = 0;
            for (let i = docs.length - 1; i >= 0; i--) {
                const matches = Object.entries(filter).every(([key, value]) => docs[i][key] === value);
                if (matches) {
                    docs.splice(i, 1);
                    deletedCount++;
                }
            }
            return { deletedCount };
        },
    };
}

async function withServer(collection, fn) {
    const app = express();
    app.use(express.json());
    app.use('/api', createDocumentsRouter({
        getVectorStoreFn: async () => ({ vectorStore: { collection } }),
    }));

    const server = await new Promise((resolve) => {
        const s = app.listen(0, () => resolve(s));
    });
    const { port } = server.address();
    try {
        await fn(`http://127.0.0.1:${port}`);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

test('GET /api/documents queries top-level userId and isolates users', async () => {
    invalidateDocsCache(USER_A);
    invalidateDocsCache(USER_B);

    const collection = createMockCollection([
        { text: 'a1', source: 'alpha.pdf', page: 0, userId: USER_A },
        { text: 'a2', source: 'alpha.pdf', page: 1, userId: USER_A },
        { text: 'a3', source: 'notes.md', page: 0, userId: USER_A },
        { text: 'b1', source: 'secret.docx', page: 0, userId: USER_B },
    ]);

    await withServer(collection, async (baseUrl) => {
        const resA = await fetch(`${baseUrl}/api/documents?userId=${USER_A}`);
        const bodyA = await resA.json();
        assert.equal(resA.status, 200);
        assert.deepEqual(bodyA.filenames, ['alpha.pdf', 'notes.md']);
        assert.deepEqual(collection.queries.distinct[0].filter, { userId: USER_A });

        const resB = await fetch(`${baseUrl}/api/documents?userId=${USER_B}`);
        const bodyB = await resB.json();
        assert.equal(resB.status, 200);
        assert.deepEqual(bodyB.filenames, ['secret.docx']);
        assert.deepEqual(collection.queries.distinct[1].filter, { userId: USER_B });
    });
});

test('GET /api/documents guards against NaN pagination parameters', async () => {
    invalidateDocsCache(USER_A);
    const collection = createMockCollection([
        { text: 'a1', source: 'doc1.txt', page: 0, userId: USER_A },
    ]);

    await withServer(collection, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/documents?userId=${USER_A}&page=abc&limit=xyz`);
        const body = await res.json();
        assert.equal(res.status, 200);
        assert.deepEqual(body.filenames, ['doc1.txt']);
        assert.equal(body.pagination.page, 1);
        assert.equal(body.pagination.limit, 20);
    });
});

test('GET /api/documents rejects missing or invalid userId', async () => {
    const collection = createMockCollection([]);
    await withServer(collection, async (baseUrl) => {
        const resMissing = await fetch(`${baseUrl}/api/documents`);
        assert.equal(resMissing.status, 400);

        const resInvalid = await fetch(`${baseUrl}/api/documents?userId=not-a-uuid`);
        assert.equal(resInvalid.status, 400);
    });
});

test('DELETE /api/documents/:filename scopes deletion to top-level userId and prevents cross-user deletion', async () => {
    invalidateDocsCache(USER_A);
    invalidateDocsCache(USER_B);

    const collection = createMockCollection([
        { text: 'a1', source: 'shared.txt', page: 0, userId: USER_A },
        { text: 'b1', source: 'shared.txt', page: 0, userId: USER_B },
        { text: 'b2', source: 'b-only.txt', page: 0, userId: USER_B },
    ]);

    await withServer(collection, async (baseUrl) => {
        // User A cannot delete User B's exclusive document
        const resCross = await fetch(`${baseUrl}/api/documents/b-only.txt?userId=${USER_A}`, {
            method: 'DELETE',
        });
        assert.equal(resCross.status, 404);
        assert.deepEqual(collection.queries.deleteMany[0], { source: 'b-only.txt', userId: USER_A });
        assert.equal(collection.docs.length, 3);

        // Prime cache for User A
        const listBefore = await fetch(`${baseUrl}/api/documents?userId=${USER_A}`);
        assert.deepEqual((await listBefore.json()).filenames, ['shared.txt']);

        // User A deletes their copy of shared.txt; User B's copy must survive
        const resDel = await fetch(`${baseUrl}/api/documents/shared.txt?userId=${USER_A}`, {
            method: 'DELETE',
        });
        assert.equal(resDel.status, 200);
        assert.deepEqual(collection.queries.deleteMany[1], { source: 'shared.txt', userId: USER_A });
        assert.equal(collection.docs.filter((d) => d.userId === USER_A).length, 0);
        assert.equal(collection.docs.filter((d) => d.userId === USER_B).length, 2);

        // Cache was invalidated for User A
        const listAfter = await fetch(`${baseUrl}/api/documents?userId=${USER_A}`);
        assert.deepEqual((await listAfter.json()).filenames, []);
    });
});
