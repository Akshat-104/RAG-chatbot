# Code Review Report
**Project:** RAG-Chatbot
**Date:** 2026-11-21
**Reviewer:** AI Audit (read-only)

---

## ✅ Good Features
| # | File / Area | What's good | Why it matters |
|---|-------------|-------------|----------------|
| 1 | `backend/service/ragService.js` | Clean two-stage retrieval (vector search → Cohere re-rank) with proper fallback logic | Improves answer quality by filtering noise; fallback handles cold-start or migration scenarios |
| 2 | `backend/service/reranker.js` | Cross-encoder re-ranking with relevance threshold (0.15) | Reduces hallucination risk by only keeping semantically relevant chunks |
| 3 | `backend/service/guardrails.js` | LLM-as-judge groundedness verification with structured JSON output | Provides post-generation quality signal; enables trust scoring in UI |
| 4 | `backend/db/db.js` | Singleton MongoDB client + vector store caching | Prevents connection leaks; reuses embeddings client efficiently |
| 5 | `backend/index.js` | SSE streaming with metadata-first event ordering (sources → text → groundedness) | Frontend can render citations immediately while tokens stream |
| 6 | `frontend/hooks/useRagChat.js` | Robust SSE parser handling partial chunks, event types, and error recovery | Handles real-world streaming edge cases (buffer splitting, incomplete JSON) |
| 7 | `frontend/src/App.jsx` | Citation badges clickable → source preview panel; groundedness chip | Transparent provenance; users can verify every claim |
| 8 | `frontend/src/App.jsx` | Responsive layout with mobile drawer, right-panel collapse, scrim overlays | Works on mobile/desktop without horizontal scroll; good UX polish |
| 9 | `frontend/src/App.css` | CSS custom properties, semantic color tokens, fluid typography | Maintainable theming; consistent dark-mode design system |
| 10 | `backend/index.js` | Format-aware text extraction (PDF, DOCX, MD, TXT) with page tracking | Supports real-world document types; page numbers enable precise citations |
| 11 | `backend/index.js` | Rate limiting (20 req/min/IP) on `/api/` routes | Basic DoS protection for public endpoints |
| 12 | `backend/package.json` | Explicit `type: "module"`; modern ESM imports throughout | Future-proof; avoids CommonJS/ESM interop issues |

---

## ❌ Bad Features / Issues
| # | Severity | File / Line | Issue | Impact |
|---|----------|-------------|-------|--------|
| 1 | 🔴 High | `backend/index.js:13` | `app.use(cors())` with no origin restriction — accepts requests from any domain | CSRF, data exfiltration if cookies/auth added later; violates least privilege |
| 2 | 🔴 High | `backend/index.js:159` | User ID validation middleware **commented out** — no auth on upload/query/delete | Any caller can read/write/delete any user's documents by guessing UUID |
| 3 | 🔴 High | `backend/index.js:272` | `DELETE /api/documents/:filename` uses `req.query.userId` without validation; falls back to global delete if user-scoped fails | Privilege escalation: attacker can delete documents they don't own |
| 4 | 🔴 High | `backend/index.js:76` | `extractText()` trusts file extension only — no magic-byte validation | Malicious `.pdf` executable could bypass checks; server-side parser exploits |
| 5 | 🔴 High | `backend/service/guardrails.js:37` | Groundedness prompt injects raw `answer` and `contextChunks` without sanitization | Prompt injection could manipulate judge score or leak context |
| 6 | 🟡 Med | `backend/index.js:1` | Single 430-line `index.js` — routes, middleware, business logic all mixed | Hard to test, review, or scale; violates separation of concerns |
| 7 | 🟡 Med | `backend/index.js:30` | `PORT` and `GOOGLE_API_KEY` read from env without validation/fallback | Silent crash on missing config; confusing startup errors |
| 8 | 🟡 Med | `backend/index.js:175` | `similaritySearch` with `preFilter` on `metadata.userId` but fallback removes filter | Inconsistent isolation; user may see others' docs if their query returns 0 |
| 9 | 🟡 Med | `backend/service/ragService.js:49` | `rerankChunks` called with full `candidates` array but only `documentText` used for scoring | Wasteful: passes entire doc objects to Cohere when only text needed |
| 10 | 🟡 Med | `frontend/src/hooks/useRagChat.js:4` | Hardcoded `API = "http://localhost:4444"` | Breaks in production/staging; no env-based config |
| 11 | 🟡 Med | `frontend/src/App.jsx:14` | All Lucide icons imported individually — ~60 icons tree-shaken but bundle still large | Unnecessary KB in production build; impacts load time |
| 12 | 🟡 Med | `backend/index.js:205` | `app.get('/api/documents')` uses `distinct()` with 3 fallback queries — no caching | Repeated scans on Atlas; latency grows with collection size |
| 13 | 🟡 Med | `backend/index.js:338` | SSE error handling: if headers sent, writes error as text event — client may not parse | Inconsistent error UX; frontend expects JSON for initial errors |
| 14 | 🟢 Low | `backend/index.js:55` | `console.log(`Server is running at PORT ${PORT}`)` — no structured logging | Hard to correlate in production; no request IDs, levels |
| 15 | 🟢 Low | `backend/service/reranker.js:15` | Hardcoded `topN: 5` and `relevanceScore >= 0.15` — not configurable | Tuning requires code change; no A/B experimentation |
| 16 | 🟢 Low | `backend/package.json:8` | `"test": "echo \"Error: no test specified\" && exit 1"` — no test suite | Zero regression safety; CI cannot gate on quality |
| 17 | 🟢 Low | `frontend/package.json:9` | `"lint": "eslint ."` but no `eslint.config.js` extends for React hooks best practices | Misses exhaustive-deps, missing dependencies in `useEffect` |
| 18 | 🟢 Low | `frontend/src/App.jsx:370` | `useEffect(() => { localStorage.setItem(...) }, [messages])` — writes on every message | Potential quota/storage pressure; debounce or batch preferred |
| 19 | 🟢 Low | `backend/db/db.js:8` | `MongoClient` created without `maxPoolSize`, `serverSelectionTimeoutMS` | Default pool (100) may exhaust Atlas limits; no timeout tuning |
| 20 | 🟢 Low | `backend/index.js:119` | `multer.memoryStorage()` — entire file buffered in RAM | OOM risk on 25MB×concurrent uploads; disk storage safer |

---

## 🔧 Improvement Suggestions

### Priority 1 — Fix before interview/deployment

#### 1. Enable authentication/authorization middleware
**Where:** `backend/index.js:159` (commented block)  
**How:** Uncomment `requireUserId` middleware; apply to `/api/upload`, `/api/ask`, `/api/documents*`. Validate UUID format and optionally check against a user store.  
**Why:** Currently any caller can access/modify any user's data by supplying a `userId`. This is a critical data isolation flaw.

```javascript
// Uncomment and apply:
function requireUserId(req, res, next) {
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
app.use('/api/', requireUserId); // or per-route
```

#### 2. Restrict CORS to known origins
**Where:** `backend/index.js:13`  
**How:** Replace `app.use(cors())` with explicit origin allowlist from env.  
**Why:** Prevents malicious sites from making authenticated requests to your API.

```javascript
const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'http://localhost:5173').split(',');
app.use(cors({
    origin: (origin, cb) => cb(null, !origin || allowedOrigins.includes(origin)),
    credentials: true,
}));
```

#### 3. Validate file content (magic bytes), not just extension
**Where:** `backend/index.js:76` (`extractText`)  
**How:** Use `file-type` or `magic-bytes.js` to verify PDF/DOCX signatures before parsing.  
**Why:** Prevents parser exploits (e.g., malicious PDF with embedded JS) and mislabeled uploads.

```javascript
import { fileTypeFromBuffer } from 'file-type';
const type = await fileTypeFromBuffer(buffer);
if (!type || !['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/markdown', 'text/plain'].includes(type.mime)) {
    throw new Error('Invalid file type');
}
```

#### 4. Sanitize inputs to groundedness prompt
**Where:** `backend/service/guardrails.js:37`  
**How:** Escape/limit `answer` and `contextChunks` length; reject control characters.  
**Why:** User-controlled answer text could inject instructions to manipulate the judge score.

```javascript
function sanitize(s) {
    return String(s).replace(/[\x00-\x1F\x7F]/g, '').slice(0, 8000);
}
const safeAnswer = sanitize(answer);
const safeContext = contextChunks.map(c => sanitize(typeof c === 'string' ? c : c.snippet)).join('\n\n');
```

#### 5. Move API base URL to environment variable (frontend)
**Where:** `frontend/src/hooks/useRagChat.js:4`  
**How:** Use `import.meta.env.VITE_API_URL` with Vite env prefix; fallback to localhost for dev.  
**Why:** Enables staging/production builds without code changes.

```javascript
const API = import.meta.env.VITE_API_URL || 'http://localhost:4444';
```
Create `frontend/.env.example`:
```
VITE_API_URL=http://localhost:4444
```

#### 6. Add startup validation for required env vars
**Where:** `backend/index.js:30`  
**How:** Check `PORT`, `MONGODB_ATLAS_URI`, `GOOGLE_API_KEY`, `COHERE_API_KEY` at startup; exit with clear message if missing.  
**Why:** Fails fast with actionable error instead of cryptic crash later.

```javascript
const required = ['PORT', 'MONGODB_ATLAS_URI', 'MONGODB_ATLAS_DB_NAME', 'MONGODB_ATLAS_COLLECTION_NAME', 'GOOGLE_API_KEY', 'COHERE_API_KEY'];
for (const key of required) {
    if (!process.env[key]) {
        console.error(`Missing required env: ${key}`);
        process.exit(1);
    }
}
```

---

### Priority 2 — Nice to have

#### 7. Split `index.js` into route modules
**Where:** `backend/index.js` (entire file)  
**How:** Create `routes/upload.js`, `routes/documents.js`, `routes/ask.js`, `middleware/auth.js`, `middleware/rateLimit.js`; compose in `index.js`.  
**Why:** Improves testability, readability, and enables route-level middleware.

#### 8. Add pagination + caching to `/api/documents`
**Where:** `backend/index.js:205`  
**How:** Add `?page=&limit=` params; cache distinct filenames in Redis or in-memory with 30s TTL.  
**Why:** `distinct()` scans entire collection; latency grows linearly. Pagination protects UI from huge lists.

#### 9. Configure MongoDB connection pool
**Where:** `backend/db/db.js:8`  
**How:** Pass options to `new MongoClient(uri, { maxPoolSize: 20, serverSelectionTimeoutMS: 5000 })`.  
**Why:** Default 100 connections may exceed Atlas tier limits; timeout prevents hanging requests.

#### 10. Use disk storage for multer (large uploads)
**Where:** `backend/index.js:25`  
**How:** `multer({ storage: multer.diskStorage({ destination: 'uploads/', filename: ... }) })` with cleanup job.  
**Why:** Prevents OOM under concurrent 25MB uploads; memory storage buffers entire file in RAM.

#### 11. Add health check endpoint
**Where:** New file `backend/routes/health.js`  
**How:** `GET /healthz` returning `{ status: 'ok', db: 'connected', version: process.env.npm_package_version }` with DB ping.  
**Why:** Required for container orchestration (K8s, ECS, Fly.io) and load balancer readiness probes.

#### 12. Make reranker thresholds configurable
**Where:** `backend/service/reranker.js:15`  
**How:** Read `topN` and `minScore` from env with defaults.  
**Why:** Enables tuning without redeploy; supports A/B experiments.

#### 13. Add structured logging (pino/winston)
**Where:** `backend/index.js:55` and throughout  
**How:** Replace `console.log/error` with `pino()` logger; include `reqId`, `userId`, latency.  
**Why:** Enables log aggregation, correlation, and alerting in production.

#### 14. Debounce localStorage writes in frontend
**Where:** `frontend/src/App.jsx:370`  
**How:** Use `useRef` timeout to batch writes every 1s or on `beforeunload`.  
**Why:** Reduces storage API calls; avoids quota issues on long sessions.

---

### Priority 3 — Long-term / polish

#### 15. Add TypeScript to backend and frontend
**Where:** Both `package.json` — add `typescript`, `@types/node`, `@types/express`, `@types/react`; convert `.js` → `.ts`/`.tsx`  
**Why:** Catches entire classes of bugs at compile time; improves IDE autocomplete and refactoring safety.

#### 16. Add unit/integration tests
**Where:** New `backend/tests/`, `frontend/tests/`  
**How:** Use Vitest (frontend) + Jest/Supertest (backend); test upload, RAG pipeline, SSE parsing, citation mapping.  
**Why:** Prevents regressions; enables confident refactoring; CI gate.

#### 17. Add API versioning
**Where:** Route prefixes — `/api/v1/upload`, `/api/v1/ask`  
**How:** Mount versioned routers; deprecate policy in headers.  
**Why:** Allows breaking changes without breaking existing clients.

#### 18. Optimize Lucide icon bundle size
**Where:** `frontend/src/App.jsx:14`  
**How:** Use `lucide-react` tree-shaking (already works) but audit with `vite-bundle-analyzer`; consider `lucide-static` for SVG sprites.  
**Why:** Current import pulls ~60 icons; bundle analyzer will confirm if dead code eliminated.

#### 19. Add `.env.example` files for both projects
**Where:** `backend/.env.example`, `frontend/.env.example`  
**How:** Document all required/optional vars with descriptions.  
**Why:** Onboarding new developers; CI secret validation.

#### 20. Create Dockerfile + docker-compose for local dev
**Where:** Root `Dockerfile`, `docker-compose.yml`  
**How:** Multi-stage build (node:20-alpine); compose with MongoDB Atlas local or Testcontainers.  
**Why:** Consistent dev environment; simplifies CI; production-ready artifact.

---

## 📊 Summary Score
| Category | Score (1-10) | Notes |
|----------|:-----------:|-------|
| Architecture | 5 | Monolithic `index.js`; no route separation; singleton DB ok but no health check |
| Code Quality | 6 | Good patterns in services (ragService, reranker, guardrails); frontend hook robust; but commented-out auth, magic numbers, no tests |
| Security | 3 | **Critical gaps:** no auth, open CORS, no file content validation, prompt injection risk in guardrails |
| Performance | 6 | SSE streaming efficient; re-ranking reduces tokens; but no caching, no connection pool config, memory storage for uploads |
| Deployment | 3 | No Docker, no CI/CD, no health check, no env examples, hardcoded API URL |
| Documentation | 4 | Good inline comments in services; README is template boilerplate; no API docs, no architecture diagram |

**Overall:** 27 / 60

---

## 🎯 Top 3 Immediate Actions
1. **Uncomment and enforce `requireUserId` middleware** on all `/api/` routes — fixes data isolation.
2. **Restrict CORS** to explicit allowlist — prevents CSRF/exfiltration.
3. **Validate file magic bytes** before parsing — blocks parser exploits.

These three changes address the highest-severity risks and can be done in < 1 hour.