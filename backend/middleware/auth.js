/**
 * Authentication middleware: validates userId as UUID.
 * Attaches validated userId to req.userId for downstream handlers.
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