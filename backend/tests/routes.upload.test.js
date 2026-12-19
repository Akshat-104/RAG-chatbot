/**
 * Regression tests for POST /api/upload multipart middleware ordering,
 * UUID validation, PDF/DOCX/TXT/MD ingestion, binary rejection, and temp file cleanup.
 * Uses a mocked vectorStore (no external MongoDB/Gemini calls).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createUploadRouter } from '../routes/upload.js';
import { getCachedDocuments, setCachedDocuments } from '../utils/cache.js';
import { buildSampleDocxBuffer, buildSamplePdfBuffer } from './helpers/sampleFiles.js';

const USER_A = '33333333-3333-4333-8333-333333333333';

async function withUploadServer(fn) {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docmind-upload-test-'));
    const addedDocs = [];

    const app = express();
    app.use(express.json());
    app.use('/api', createUploadRouter({
        uploadsDir: tempDir,
        getVectorStoreFn: async () => ({
            vectorStore: {
                async addDocuments(docs) {
                    addedDocs.push(...docs);
                },
            },
        }),
    }));

    const server = await new Promise((resolve) => {
        const s = app.listen(0, () => resolve(s));
    });
    const { port } = server.address();

    try {
        await fn({ baseUrl: `http://127.0.0.1:${port}`, tempDir, addedDocs });
    } finally {
        await new Promise((resolve) => server.close(resolve));
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
}

async function postUpload(baseUrl, buffer, filename, mimeType, userId) {
    const formData = new FormData();
    formData.append('file', new Blob([buffer], { type: mimeType }), filename);
    if (userId !== undefined) {
        formData.append('userId', userId);
    }
    return fetch(`${baseUrl}/api/upload`, {
        method: 'POST',
        body: formData,
    });
}

test('accepts multipart upload with userId in FormData and invalidates cache', async () => {
    await withUploadServer(async ({ baseUrl, tempDir, addedDocs }) => {
        setCachedDocuments(USER_A, ['old.txt']);

        const res = await postUpload(
            baseUrl,
            Buffer.from('Multipart upload regression test content.', 'utf-8'),
            'notes.txt',
            'text/plain',
            USER_A
        );
        const body = await res.json();

        assert.equal(res.status, 200);
        assert.equal(body.success, true);
        assert.equal(addedDocs.length, 1);
        assert.equal(addedDocs[0].metadata.source, 'notes.txt');
        assert.equal(addedDocs[0].metadata.userId, USER_A);
        assert.equal(addedDocs[0].metadata.page, 0);
        assert.equal(getCachedDocuments(USER_A), null, 'cache must be invalidated on upload');
        assert.deepEqual(fs.readdirSync(tempDir), [], 'temp file must be cleaned up');
    });
});

test('rejects multipart upload with missing or invalid userId and cleans up temp file', async () => {
    await withUploadServer(async ({ baseUrl, tempDir, addedDocs }) => {
        const resMissing = await postUpload(baseUrl, Buffer.from('hello'), 'a.txt', 'text/plain', undefined);
        assert.equal(resMissing.status, 400);
        assert.match((await resMissing.json()).error, /required/i);

        const resInvalid = await postUpload(baseUrl, Buffer.from('hello'), 'b.txt', 'text/plain', 'bad-id');
        assert.equal(resInvalid.status, 400);
        assert.match((await resInvalid.json()).error, /uuid/i);

        assert.equal(addedDocs.length, 0);
        assert.deepEqual(fs.readdirSync(tempDir), [], 'temp files must be cleaned up after rejection');
    });
});

test('uploads valid PDF, DOCX, TXT, and MD files successfully', async () => {
    await withUploadServer(async ({ baseUrl, tempDir, addedDocs }) => {
        const cases = [
            { buf: buildSamplePdfBuffer('PDF upload test'), name: 'doc.pdf', mime: 'application/pdf', expect: /PDF upload test/ },
            { buf: buildSampleDocxBuffer('DOCX upload test'), name: 'doc.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', expect: /DOCX upload test/ },
            { buf: Buffer.from('TXT upload test', 'utf-8'), name: 'doc.txt', mime: 'text/plain', expect: /TXT upload test/ },
            { buf: Buffer.from('# Markdown upload test', 'utf-8'), name: 'doc.md', mime: 'text/markdown', expect: /Markdown upload test/ },
        ];

        for (const c of cases) {
            addedDocs.length = 0;
            const res = await postUpload(baseUrl, c.buf, c.name, c.mime, USER_A);
            const body = await res.json();
            assert.equal(res.status, 200, `${c.name} should succeed: ${JSON.stringify(body)}`);
            assert.equal(body.success, true);
            assert.ok(addedDocs.length >= 1, `${c.name} should produce chunks`);
            assert.equal(addedDocs[0].metadata.source, c.name);
            assert.equal(addedDocs[0].metadata.userId, USER_A);
            assert.match(addedDocs[0].pageContent, c.expect);
        }

        assert.deepEqual(fs.readdirSync(tempDir), [], 'no temp files should remain');
    });
});

test('rejects invalid binary files disguised as .txt and .pdf and cleans up temp file', async () => {
    await withUploadServer(async ({ baseUrl, tempDir, addedDocs }) => {
        const elfBuf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);
        const resElf = await postUpload(baseUrl, elfBuf, 'malware.txt', 'text/plain', USER_A);
        assert.equal(resElf.status, 400);

        const fakePdf = Buffer.from('plain text pretending to be pdf', 'utf-8');
        const resFakePdf = await postUpload(baseUrl, fakePdf, 'fake.pdf', 'application/pdf', USER_A);
        assert.equal(resFakePdf.status, 400);

        const pdfAsTxt = buildSamplePdfBuffer('pdf bytes');
        const resRenamed = await postUpload(baseUrl, pdfAsTxt, 'renamed.txt', 'text/plain', USER_A);
        assert.equal(resRenamed.status, 400);

        assert.equal(addedDocs.length, 0);
        assert.deepEqual(fs.readdirSync(tempDir), [], 'temp files must be cleaned up after validation error');
    });
});
