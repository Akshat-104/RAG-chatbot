/**
 * In-memory cache for document listings (30s TTL).
 * Key: userId, Value: { data, expiry }
 */
const docsCache = new Map();

export function getCachedDocuments(userId) {
    const cached = docsCache.get(userId);
    if (cached && Date.now() < cached.expiry) {
        return cached.data;
    }
    return null;
}

export function setCachedDocuments(userId, data) {
    docsCache.set(userId, { data, expiry: Date.now() + 30000 }); // 30s TTL
}

export function invalidateDocsCache(userId) {
    docsCache.delete(userId);
}