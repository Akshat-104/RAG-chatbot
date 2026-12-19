import express from 'express';
import 'dotenv/config';
import cors from 'cors';
import { apiLimiter } from './middleware/rateLimit.js';
import { requireUserId } from './middleware/auth.js';
import healthRoutes from './routes/health.js';
import uploadRoutes from './routes/upload.js';
import documentsRoutes from './routes/documents.js';
import askRoutes from './routes/ask.js';
import logger from './utils/logger.js';

const app = express();
app.use(express.json());

// ─── CORS: Restrict to allowed origins ───────────────────────────────────────
const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'http://localhost:5173').split(',');
app.use(cors({
    origin: (origin, cb) => cb(null, !origin || allowedOrigins.includes(origin)),
    credentials: true,
}));

// ─── Rate limiting — 20 requests per minute per IP ───────────────────────────
app.use('/api/', apiLimiter);

// ─── Health Check (no auth required) ─────────────────────────────────────────
app.use('/', healthRoutes);

// ─── Auth middleware: apply to all /api/ routes ──────────────────────────────
app.use('/api/', requireUserId);

// ─── API Routes ──────────────────────────────────────────────────────────────
app.use('/api', uploadRoutes);
app.use('/api', documentsRoutes);
app.use('/api', askRoutes);

// ─── Startup: Validate required environment variables ────────────────────────
const requiredEnvVars = [
    'PORT',
    'MONGODB_ATLAS_URI',
    'MONGODB_ATLAS_DB_NAME',
    'MONGODB_ATLAS_COLLECTION_NAME',
    'GOOGLE_API_KEY',
    'COHERE_API_KEY'
];
for (const key of requiredEnvVars) {
    if (!process.env[key]) {
        logger.error({ key }, `Missing required environment variable: ${key}`);
        process.exit(1);
    }
}

const PORT = process.env.PORT;

// ─── Start Server ────────────────────────────────────────────────────────────
app.listen(PORT, () => {
    logger.info({ port: PORT }, `Server is running at PORT ${PORT}`);
});