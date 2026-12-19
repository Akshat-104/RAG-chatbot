# Implementation Plan — RAG-Chatbot Improvements

Based on the code review report (2026-11-21) and verified against current code.

---

## Priority 1 — Critical Security Fixes

| # | Audit Finding | File(s) | Change | Risk | Test |
|---|---------------|---------|--------|------|------|
| 1 | CORS accepts any origin | `backend/index.js:13` | Replace `cors()` with explicit allowlist from `ALLOWED_ORIGINS` env | Low — only affects cross-origin requests | Verify frontend can still call API; test with disallowed origin |
| 2 | `requireUserId` middleware commented out | `backend/index.js:159` | Uncomment, validate UUID format, apply to all `/api/` routes | Medium — changes auth behavior; must ensure frontend sends `userId` | Verify upload/ask/delete require valid UUID; reject invalid |
| 3 | DELETE uses `req.query.userId` without validation; global fallback | `backend/index.js:272` | Require valid `userId` param; remove global fallback delete | Medium — changes delete semantics; frontend already sends `userId` | Test delete owns doc; test delete other user's doc (should 404) |
| 4 | File upload trusts extension only (no magic bytes) | `backend/index.js:76` | Add `file-type` check before parsing; reject non-matching MIME | Low — adds validation layer; legitimate files still work | Test valid PDF/DOCX/TXT/MD; test renamed exe as .pdf (should reject) |
| 5 | Groundedness prompt injects raw answer/context | `backend/service/guardrails.js:37` | Sanitize: strip control chars, limit length (8k) | Low — only affects judge input; output unchanged | Test with answer containing control chars; verify no injection |
| 6 | No startup env validation | `backend/index.js:30` | Check required vars (`PORT`, `MONGODB_ATLAS_URI`, `MONGODB_ATLAS_DB_NAME`, `MONGODB_ATLAS_COLLECTION_NAME`, `GOOGLE_API_KEY`, `COHERE_API_KEY`) at startup; exit with clear message | Low — fails fast instead of cryptic crash | Start without env vars; verify clear error message |

---

## Priority 2 — Important Fixes

| # | Audit Finding | File(s) | Change | Risk | Test |
|---|---------------|---------|--------|------|------|
| 7 | Hardcoded API URL in frontend | `frontend/src/hooks/useRagChat.js:4`, `frontend/src/App.jsx:14` | Use `import.meta.env.VITE_API_URL` with fallback; add `.env.example` | Low — only build-time config; dev default preserved | Build with `VITE_API_URL`; verify API calls work |
| 8 | MongoDB connection pool defaults (100) may exceed Atlas limits | `backend/db/db.js:8` | Add `maxPoolSize: 20`, `serverSelectionTimeoutMS: 5000` | Low — only connection config; improves reliability | Verify connection works; check pool size in logs |
| 9 | Multer memory storage buffers entire file in RAM | `backend/index.js:25` | Switch to `diskStorage` in `uploads/` with cleanup; keep 25MB limit | Medium — changes file handling; must ensure cleanup | Upload 25MB file; verify no OOM; verify cleanup |
| 10 | Reranker thresholds hardcoded | `backend/service/reranker.js:15` | Read `RERANK_TOP_N` and `RERANK_MIN_SCORE` from env with defaults | Low — only tuning params; defaults unchanged | Test with custom env values; verify behavior changes |
| 11 | No health check endpoint | New `backend/routes/health.js` | Add `GET /healthz` returning `{ status, db, version }` with DB ping | Low — new endpoint only; no existing behavior change | Call `/healthz`; verify DB connectivity reported |
| 12 | `/api/documents` uses `distinct()` with no caching | `backend/index.js:205` | Add pagination (`page`, `limit`); in-memory cache with 30s TTL | Medium — changes API response shape; frontend must adapt | Test pagination; test cache hit; verify frontend still works |
| 13 | SSE error handling writes text when headers sent | `backend/index.js:338` | Send error as SSE event with `type: 'error'` before DONE | Low — improves error UX; frontend expects JSON | Trigger error after headers sent; verify frontend parses |
| 14 | Frontend ESLint errors (unused vars) | `frontend/src/App.jsx`, `frontend/src/hooks/useRagChat.js` | Remove unused destructured vars (`setUserId`, `setMessages`, `className`, `error`) | Very low — cleanup only | Run `npm run lint` — should pass |

---

## Priority 3 — Improvements / Polish

| # | Audit Finding | File(s) | Change | Risk | Test |
|---|---------------|---------|--------|------|------|
| 15 | Monolithic `index.js` (430 lines) | `backend/index.js` | Split into: `middleware/auth.js`, `middleware/rateLimit.js`, `routes/upload.js`, `routes/documents.js`, `routes/ask.js`, `routes/health.js`, `utils/extractText.js`, `index.js` (composer) | Medium — refactoring; must preserve all routes exactly | Run full test suite; verify all endpoints work |
| 16 | No structured logging | `backend/index.js:55` + throughout | Add `pino` logger; include `reqId`, `userId`, latency | Low — additive only; console output preserved | Check logs have request IDs, levels |
| 17 | Frontend localStorage writes on every message | `frontend/src/App.jsx:370` | Debounce with 1s timeout + `beforeunload` flush | Low — only storage behavior; UX unchanged | Rapid messages; verify single write per batch |
| 18 | No `.env.example` files | New files | Create `backend/.env.example`, `frontend/.env.example` with all vars documented | None — documentation only | Verify files exist with correct vars |
| 19 | Lucide icon bundle size audit | `frontend/src/App.jsx:14` | Run `vite-bundle-analyzer`; confirm tree-shaking works | None — analysis only | Report findings |
| 20 | No test suite | Both `package.json` | Add Vitest (frontend) + Jest/Supertest (backend); minimal smoke tests | None — additive only | Run tests; verify pass |

---

## Execution Order

1. **Immediate (Critical Security)**: #1–6
2. **Core Config/Stability**: #7–13
3. **Architecture/Code Quality**: #14–20

Each group will be implemented, tested, and verified before moving to the next.