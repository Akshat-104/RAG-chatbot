import { fileTypeFromBuffer } from 'file-type';
import { PDFParse } from 'pdf-parse';
import mammoth from 'mammoth';

/**
 * Format-aware text extraction with magic-byte validation.
 * Returns array of { text, page } objects.
 */
export async function extractText(buffer, originalName) {
    // Validate file type by magic bytes, not just extension
    const type = await fileTypeFromBuffer(buffer);
    const allowedMimes = [
        'application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'text/markdown',
        'text/plain'
    ];
    if (!type || !allowedMimes.includes(type.mime)) {
        throw new Error(`Invalid file type: ${type?.mime || 'unknown'}. Supported: PDF, DOCX, Markdown, Text.`);
    }

    // Use extension as secondary check for parser selection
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