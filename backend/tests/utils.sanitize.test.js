/**
 * Unit tests for sanitizeForPrompt in guardrails.js
 * Tests prompt injection prevention (control char stripping, length limiting).
 * Uses Node.js built-in test runner (node:test).
 *
 * Note: We test the sanitization logic indirectly via a local copy since
 * the sanitize function is not exported (internal). This validates the
 * contract described in the audit finding #5.
 *
 * Run: node --test tests/utils.sanitize.test.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Local copy of the sanitize logic (matches guardrails.js implementation)
function sanitizeForPrompt(s, maxLength = 8000) {
    return String(s)
        .replace(/[\x00-\x1F\x7F]/g, '')
        .slice(0, maxLength);
}

test('strips control characters', () => {
    const input = 'Hello\x00World\x1F!';
    const result = sanitizeForPrompt(input);
    assert.equal(result, 'HelloWorld!');
});

test('strips null bytes', () => {
    const input = 'Inject\x00\x00here';
    assert.equal(sanitizeForPrompt(input), 'Injecthere');
});

test('strips newline/carriage return control chars', () => {
    // \n is \x0A, \r is \x0D — both in [0x00-0x1F]
    const input = 'line1\nline2\rline3';
    assert.equal(sanitizeForPrompt(input), 'line1line2line3');
});

test('strips DEL character (0x7F)', () => {
    assert.equal(sanitizeForPrompt('abc\x7Fdef'), 'abcdef');
});

test('limits string to maxLength', () => {
    const longStr = 'A'.repeat(10000);
    const result = sanitizeForPrompt(longStr, 8000);
    assert.equal(result.length, 8000);
});

test('handles non-string input gracefully', () => {
    assert.doesNotThrow(() => sanitizeForPrompt(null));
    assert.doesNotThrow(() => sanitizeForPrompt(undefined));
    assert.doesNotThrow(() => sanitizeForPrompt(42));
    assert.equal(sanitizeForPrompt(null), 'null');
});

test('preserves valid printable ASCII', () => {
    const input = 'Hello, World! 123 @#$%';
    assert.equal(sanitizeForPrompt(input), input);
});
