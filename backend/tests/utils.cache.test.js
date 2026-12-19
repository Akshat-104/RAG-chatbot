/**
 * Unit tests for in-memory document cache (utils/cache.js)
 * Uses Node.js built-in test runner (node:test).
 *
 * Run: node --test tests/utils.cache.test.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getCachedDocuments, setCachedDocuments, invalidateDocsCache } from '../utils/cache.js';

test('returns null for cache miss', () => {
    const result = getCachedDocuments('user-no-entry');
    assert.equal(result, null);
});

test('returns cached data within TTL', () => {
    const userId = 'test-user-cache-1';
    const data = ['file1.pdf', 'file2.txt'];
    setCachedDocuments(userId, data);
    const result = getCachedDocuments(userId);
    assert.deepEqual(result, data);
});

test('invalidating cache returns null on next read', () => {
    const userId = 'test-user-cache-2';
    setCachedDocuments(userId, ['doc.pdf']);
    invalidateDocsCache(userId);
    const result = getCachedDocuments(userId);
    assert.equal(result, null);
});

test('cache is scoped per userId', () => {
    const user1 = 'user-aaa';
    const user2 = 'user-bbb';
    setCachedDocuments(user1, ['a.pdf']);
    setCachedDocuments(user2, ['b.pdf']);
    assert.deepEqual(getCachedDocuments(user1), ['a.pdf']);
    assert.deepEqual(getCachedDocuments(user2), ['b.pdf']);
    invalidateDocsCache(user1);
    assert.equal(getCachedDocuments(user1), null);
    assert.deepEqual(getCachedDocuments(user2), ['b.pdf']);
});
