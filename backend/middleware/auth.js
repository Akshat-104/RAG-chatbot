/**
 * User ID format validation middleware (NOT authentication).
 * Validates a client-supplied userId as a UUID and attaches it to req.userId.
 * Because callers supply their own UUID without cryptographic verification,
 * this only enforces format & scoping — not identity authentication.
 */
export function requireUserId(req, res, next) {
    const userId = req.body?.userId || req.query?.userId;
    if (!userId || typeof userId !== 'string') {
        return res.status(400).json({ error: 'userId is required.' });
    }
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(userId)) {
        return res.status(400).json({ error: 'userId must be a valid UUID.' });
    }
    req.userId = userId;
    next();
}