import pino from 'pino';

/**
 * Structured logger using pino.
 * In production, outputs JSON for log aggregation.
 * In development, pretty-prints with pino-pretty.
 */
const logger = pino({
    level: process.env.LOG_LEVEL || 'info',
    ...(process.env.NODE_ENV !== 'production' && {
        transport: {
            target: 'pino-pretty',
            options: {
                colorize: true,
                translateTime: 'SYS:standard',
                ignore: 'pid,hostname',
            },
        },
    }),
});

export default logger;
