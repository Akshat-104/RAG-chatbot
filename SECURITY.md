# Security Policy & Limitations — DocMind AI

This document accurately describes the current security posture, known limitations, and required remediation steps for **DocMind AI**. It is intentionally candid: do **not** treat this project as production-hardened multi-tenant software without addressing the items listed below.

---

## 1. Environment Variable & API Key Protection

- Never commit `.env` files or embed API keys in frontend code.
- Both `backend/.gitignore` and `frontend/.gitignore` ignore `.env`; `backend/.gitignore` also ignores `uploads/` for temporary uploaded files.
- Only variables prefixed with `VITE_` are exposed to the browser by Vite (`VITE_API_URL` only). `MONGODB_ATLAS_URI`, `GOOGLE_API_KEY`, and `COHERE_API_KEY` remain strictly on the backend.
- Template files without secrets are committed at `backend/.env.example` and `frontend/.env.example`.
- The backend checks required environment variables at startup (`backend/index.js`) and exits if any are missing.

---

## 2. Historical Credential Exposure & Remediation

During the repository audit, Git history confirmed that `backend/.env` was previously committed in commit `ad8d8bce` and deleted in commit `df9a36ec`. Even though the file is no longer in `HEAD` or tracked in current branches, **any values in that commit remain recoverable from Git history** (and from any forks/clones).

Variable names identified in that historical commit (no values read or printed):
- `PORT`
- `MONGODB_ATLAS_URI` *(contains database credentials)*
- `MONGODB_ATLAS_DB_NAME`
- `MONGODB_ATLAS_COLLECTION_NAME`
- `GOOGLE_API_KEY`

### Required Remediation
1. **Rotate credentials immediately:**
   - Rotate the **MongoDB Atlas database user password** referenced in `MONGODB_ATLAS_URI` and review Atlas Network Access IP rules.
   - Revoke and regenerate **`GOOGLE_API_KEY`** in Google AI Studio / Google Cloud Console.
   - *(Preventive)* Rotate `COHERE_API_KEY` if it was ever shared or committed elsewhere (it was not in commit `ad8d8bce`).
2. **Scrub Git history (if the repository is public or shared):**
   - Use `git filter-repo --path backend/.env --invert-paths` (or BFG Repo-Cleaner) on a fresh mirror clone, coordinate with any collaborators, and force-push. Note: rewriting history alone does **not** replace credential rotation.

---

## 3. UUID Validation Is **Not** Authentication

DocMind AI does **not** implement user accounts, login, passwords, OAuth, JWTs, or server-verified sessions.

- The frontend generates a random UUID in `localStorage` (`rag_user_id`).
- `backend/middleware/auth.js` (`requireUserId`) only verifies that `req.body.userId` or `req.query.userId` matches the UUID regex pattern.
- **Implication:** Anyone who knows, intercepts, or guesses another user's UUID can upload documents under that workspace, list filenames, run RAG queries against those chunks, or delete them. Treat UUID scoping purely as **convenient workspace separation for a demo**, not access control.

To make DocMind AI safe for multi-user production use, replace `requireUserId` with real server-side authentication (e.g., signed JWTs or `httpOnly` session cookies backed by a `users` collection and password hashing via `argon2`/`bcrypt`).

---

## 4. Database Isolation Limitations

- All users share a single MongoDB collection, separated only by the top-level `userId` field.
- Queries explicitly scope to `userId` (`preFilter: { userId }` in `ragService.js`, `{ userId }` in `distinct()`, and `{ source, userId }` in `deleteMany()`), with no un-scoped fallback queries.
- Because `userId` is client-supplied rather than derived from an authenticated session, isolation relies on callers not knowing another user's UUID.

---

## 5. Implemented Safeguards

- **CORS allowlist:** Restricted to `ALLOWED_ORIGINS` (defaults to `http://localhost:5173`).
- **Rate limiting:** 20 requests/minute/IP on `/api/*` via `express-rate-limit` *(in-memory store; resets on restart)*.
- **File upload validation:** 25 MB limit, max 1 file / 5 fields, magic-byte validation for PDF/DOCX, strict UTF-8 / binary rejection for TXT/MD, sanitized disk filenames via `path.basename()`, and automatic temp-file cleanup on accept, error, or rejected `userId`.
- **Groundedness prompt sanitization:** `backend/service/guardrails.js` strips control characters (`[\x00-\x1F\x7F]`) and truncates inputs to 8,000 characters before passing text to the judge prompt.
- **Sanitized 500 error responses:** `routes/upload.js` and `routes/ask.js` avoid returning raw internal `error.message` strings on unexpected server/stream failures.

---

## 6. Known Hardening Gaps

- **Unauthenticated upload buffering:** Because `userId` arrives inside `multipart/form-data`, Multer must parse and write up to 25 MB to disk before `requireUserId` checks `req.body.userId`.
- **Prompt injection on RAG query:** `backend/service/ragService.js` interpolates `userQuery` directly into the LLM prompt without sanitization or max-length limits.
- **Groundedness output parsing:** `guardrails.js` relies on stripping code fences + `JSON.parse()` instead of Gemini structured JSON output schema validation.
- **CORS `credentials: true`:** Enabled in `backend/index.js` despite no cookies or credentialed browser auth being used.
- **Reverse-proxy rate limiting:** `app.set('trust proxy', ...)` is not configured; behind a reverse proxy all clients may share one IP bucket.
- **Cache growth:** `utils/cache.js` has a 30s TTL but no periodic sweep or max-entry cap.
- **No `helmet` security headers** and **no automated dependency scanning / CI** configured.

---

## 7. Reporting a Vulnerability

If you discover a security issue in this repository, please avoid opening a public issue containing exploit details or credentials. Contact the repository maintainer directly via GitHub (`Akshat-104`).
