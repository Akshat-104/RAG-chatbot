import rateLimit from 'express-rate-limit';

/**
 * API rate limiter: 20 requests per minute per IP.
 */
export const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    message: { error: 'Too many requests. Please wait a moment.' },
});