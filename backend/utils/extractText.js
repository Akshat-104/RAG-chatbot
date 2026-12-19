import path from 'path';
import { fileTypeFromBuffer } from 'file-type';
import { PDFParse } from 'pdf-parse';
import mammoth from 'mammoth';

const PDF_MIME = 'application/pdf';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function createValidationError(message) {
    const err = new Error(message);
    err.statusCode = 400;
    return err;
}

/**
 * Checks whether a buffer contains valid UTF-8 plain text (no null bytes,
 * valid UTF-8 encoding, and no binary control characters other than tab/LF/CR).
 */
export function isPlainTextBuffer(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (bytes.length === 0) {
        return false;
    }

    for (let i = 0; i < bytes.length; i++) {
        const byte = bytes[i];
        // Reject NUL and non-whitespace ASCII control chars (allow \t=0x09, \n=0x0A, \r=0x0D)
        if (
            byte === 0x00 ||
            (byte >= 0x01 && byte <= 0x08) ||
            byte === 0x0b ||
            byte === 0x0c ||
            (byte >= 0x0e && byte <= 0x1f)
        ) {
            return false;
        }
    }

    try {
        utf8Decoder.decode(bytes);
        return true;
    } catch {
        return false;
    }
}

/**
 * Format-aware text extraction with content-based validation.
 * Validates binary magic bytes for PDF/DOCX and rejects binary/non-UTF-8
 * payloads masquerading as TXT/MD.
 * Returns array of { text, page } objects.
 */
export async function extractText(buffer, originalName) {
    if (!buffer || !(buffer instanceof Uint8Array)) {
        throw createValidationError('Invalid file buffer.');
    }
    if (!originalName || typeof originalName !== 'string') {
        throw createValidationError('Invalid filename.');
    }

    const ext = path.extname(originalName).toLowerCase().slice(1);
    const detectedType = await fileTypeFromBuffer(buffer);

    switch (ext) {
        case 'pdf': {
            if (detectedType?.mime !== PDF_MIME) {
                throw createValidationError(
                    `Invalid PDF file content (detected: ${detectedType?.mime || 'unknown'}).`
                );
            }
            const parser = new PDFParse({
                data: new Uint8Array(buffer)
            });
            try {
                const { pages } = await parser.getText();
                return pages
                    .map((page) => ({ text: page.text.trim(), page: (page.num || 1) - 1 }))
                    .filter(p => p.text.length > 0);
            } finally {
                if (typeof parser.destroy === 'function') {
                    await parser.destroy();
                }
            }
        }
        case 'docx': {
            if (detectedType?.mime !== DOCX_MIME) {
                throw createValidationError(
                    `Invalid DOCX file content (detected: ${detectedType?.mime || 'unknown'}).`
                );
            }
            const result = await mammoth.extractRawText({ buffer });
            return [{ text: result.value, page: 0 }];
        }
        case 'md':
        case 'txt': {
            // Reject any file whose magic bytes match a known binary or structured format
            if (detectedType) {
                throw createValidationError(
                    `Invalid ${ext.toUpperCase()} file: detected binary/structured format (${detectedType.mime}).`
                );
            }
            if (!isPlainTextBuffer(buffer)) {
                throw createValidationError(
                    `Invalid ${ext.toUpperCase()} file: content must be valid UTF-8 plain text.`
                );
            }
            const text = utf8Decoder.decode(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));
            return [{ text, page: 0 }];
        }
        default:
            throw createValidationError(
                `Unsupported file format: ${ext ? `.${ext}` : '(no extension)'}. Supported: .pdf, .docx, .md, .txt`
            );
    }
}