/**
 * Regression tests for format-aware text extraction and content validation.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractText, isPlainTextBuffer } from '../utils/extractText.js';
import { buildSampleDocxBuffer, buildSamplePdfBuffer, buildZipBuffer } from './helpers/sampleFiles.js';

test('extracts plain UTF-8 TXT files including unicode', async () => {
    const content = 'Hello DocMind!\nLine 2 with café and 🚀\tindented.';
    const pages = await extractText(Buffer.from(content, 'utf-8'), 'notes.txt');
    assert.equal(pages.length, 1);
    assert.equal(pages[0].page, 0);
    assert.equal(pages[0].text, content);
});

test('extracts Markdown files', async () => {
    const content = '# Architecture\n\n- Retrieval\n- Reranking\n\n```js\nconsole.log("hi");\n```';
    const pages = await extractText(Buffer.from(content, 'utf-8'), 'README.md');
    assert.equal(pages.length, 1);
    assert.equal(pages[0].page, 0);
    assert.equal(pages[0].text, content);
});

test('extracts valid PDF files', async () => {
    const pdfBuf = buildSamplePdfBuffer('Hello PDF regression test');
    const pages = await extractText(pdfBuf, 'sample.pdf');
    assert.ok(pages.length >= 1);
    assert.equal(pages[0].page, 0);
    assert.match(pages[0].text, /Hello PDF regression test/);
});

test('extracts valid DOCX files', async () => {
    const docxBuf = buildSampleDocxBuffer('Hello DOCX regression test');
    const pages = await extractText(docxBuf, 'sample.docx');
    assert.equal(pages.length, 1);
    assert.equal(pages[0].page, 0);
    assert.match(pages[0].text, /Hello DOCX regression test/);
});

test('rejects ELF binary disguised as .txt', async () => {
    const elfBuf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0x00, 0x00]);
    await assert.rejects(
        () => extractText(elfBuf, 'fake.txt'),
        (err) => err.statusCode === 400 && /binary/i.test(err.message)
    );
});

test('rejects PE/EXE binary disguised as .md', async () => {
    const peBuf = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
    await assert.rejects(
        () => extractText(peBuf, 'fake.md'),
        (err) => err.statusCode === 400 && /binary/i.test(err.message)
    );
});

test('rejects PDF renamed to .txt', async () => {
    const pdfBuf = buildSamplePdfBuffer('Actually a PDF');
    await assert.rejects(
        () => extractText(pdfBuf, 'renamed.txt'),
        (err) => err.statusCode === 400 && /application\/pdf/i.test(err.message)
    );
});

test('rejects raw binary bytes with NUL disguised as .txt', async () => {
    const binBuf = Buffer.from([0x41, 0x42, 0x00, 0x43, 0x44]);
    assert.equal(isPlainTextBuffer(binBuf), false);
    await assert.rejects(
        () => extractText(binBuf, 'nul.txt'),
        (err) => err.statusCode === 400 && /UTF-8 plain text/i.test(err.message)
    );
});

test('rejects invalid UTF-8 sequences disguised as .md', async () => {
    const badUtf8 = Buffer.from([0xc3, 0x28, 0xa0, 0xa1]);
    assert.equal(isPlainTextBuffer(badUtf8), false);
    await assert.rejects(
        () => extractText(badUtf8, 'bad-utf8.md'),
        (err) => err.statusCode === 400 && /UTF-8 plain text/i.test(err.message)
    );
});

test('rejects plain text renamed to .pdf', async () => {
    await assert.rejects(
        () => extractText(Buffer.from('not a pdf', 'utf-8'), 'fake.pdf'),
        (err) => err.statusCode === 400 && /Invalid PDF/i.test(err.message)
    );
});

test('rejects arbitrary ZIP renamed to .docx', async () => {
    const zipBuf = buildZipBuffer([{ name: 'hello.txt', content: 'not a docx' }]);
    await assert.rejects(
        () => extractText(zipBuf, 'fake.docx'),
        (err) => err.statusCode === 400 && /Invalid DOCX/i.test(err.message)
    );
});

test('rejects unsupported extensions and files with no extension', async () => {
    await assert.rejects(
        () => extractText(Buffer.from('data'), 'archive.bin'),
        (err) => err.statusCode === 400 && /Unsupported file format/i.test(err.message)
    );
    await assert.rejects(
        () => extractText(Buffer.from('data'), 'README'),
        (err) => err.statusCode === 400 && /no extension/i.test(err.message)
    );
});
