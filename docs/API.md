# API Reference — DocMind AI

Base URL (local development): `http://localhost:4444` (configured via `PORT` in `backend/.env`).

## Common Behavior

### Identification (`requireUserId`)
All `/api/*` endpoints require a syntactically valid UUID passed as:
- `req.body.userId` (JSON body for `/api/ask`, or `multipart/form-data` field for `/api/upload`), **or**
- `req.query.userId` (query parameter for `GET`/`DELETE /api/documents`, also accepted on `/api/ask` and `/api/upload`).

> **Security notice:** `requireUserId` performs **UUID format validation only — not authentication**. There are no accounts, passwords, JWTs, or server-verified sessions. See [SECURITY.md](../SECURITY.md).

If `userId` is missing or invalid:
- `400 Bad Request` → `{ "error": "userId is required." }`
- `400 Bad Request` → `{ "error": "userId must be a valid UUID." }`

### Rate Limiting
All `/api/*` routes share an IP-based limiter (`express-rate-limit`): **20 requests per 60 seconds per IP**.
- `429 Too Many Requests` → `{ "error": "Too many requests. Please wait a moment." }`

### CORS
Browser requests must originate from an origin listed in `ALLOWED_ORIGINS` (defaults to `http://localhost:5173`). Requests without an `Origin` header (e.g., `curl`) are allowed.

---

## Endpoints

### `GET /healthz`

Health and MongoDB connectivity check. No `userId` and no rate limit applied.

#### Response `200 OK`
```json
{
  "status": "ok",
  "db": "connected",
  "version": "1.0.0"
}
```

#### Response `503 Service Unavailable`
```json
{
  "status": "degraded",
  "db": "disconnected",
  "version": "1.0.0"
}
```

#### `curl` Example
```bash
curl http://localhost:4444/healthz
```

---

### `POST /api/upload`

Uploads a document, validates content, extracts text, splits into chunks (1,000 chars / 200 overlap), generates `gemini-embedding-001` embeddings, stores them in MongoDB Atlas, and invalidates the user's document-list cache.

- **Content-Type:** `multipart/form-data`
- **Fields:**
  - `file` *(required)* — `.pdf`, `.docx`, `.txt`, or `.md`, max **25 MB**, max 1 file.
  - `userId` *(required)* — UUID string (in form body or `?userId=` query param).
- **Middleware ordering:** Multer parses `multipart/form-data` first so `req.body.userId` is populated before `requireUserId` executes. Temporary disk files are removed in all exit paths (success, validation error, or rejected `userId`).

#### Response `200 OK`
```json
{
  "success": true,
  "message": "Successfully processed 12 chunks and saved."
}
```

#### Error Responses
| Status | Condition | Body |
|---|---|---|
| `400` | Missing or invalid `userId` | `{ "error": "userId is required." }` / `"userId must be a valid UUID."` |
| `400` | No file attached | `{ "error": "No file uploaded." }` |
| `400` | Unsupported extension or mismatched binary / non-UTF-8 content | `{ "error": "Invalid TXT file: detected binary/structured format (application/pdf)." }` (or PDF/DOCX/extension error) |
| `400` | Empty / image-only scanned PDF with no extractable text | `{ "error": "No readable text found in the uploaded document. If this is a scanned PDF or image, please provide a text-based document." }` |
| `400` | Multer error other than file size (e.g., too many files/fields) | `{ "error": "Invalid upload request: ..." }` |
| `413` | File exceeds 25 MB | `{ "error": "File exceeds the 25 MB upload limit." }` |
| `429` | Rate limit exceeded | `{ "error": "Too many requests. Please wait a moment." }` |
| `500` | Unexpected processing / DB / embedding failure | `{ "error": "Internal server error during document processing." }` |

#### `curl` Example
```bash
curl -X POST http://localhost:4444/api/upload \
  -F "userId=550e8400-e29b-41d4-a716-446655440000" \
  -F "file=@./notes.pdf"
```

---

### `GET /api/documents`

Returns a paginated, alphabetically sorted list of distinct document filenames owned by `userId`. Results are cached in memory per `userId` for 30 seconds.

#### Query Parameters
| Param | Required | Default | Rules |
|---|---|---|---|
| `userId` | Yes | — | Valid UUID |
| `page` | No | `1` | Integer `>= 1`; non-numeric values fall back to `1` |
| `limit` | No | `20` | Integer clamped to `1..50`; non-numeric values fall back to `20` |

#### Response `200 OK`
```json
{
  "success": true,
  "filenames": ["architecture.md", "notes.pdf"],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 2,
    "totalPages": 1,
    "hasNext": false,
    "hasPrev": false
  }
}
```

#### Error Responses
| Status | Condition | Body |
|---|---|---|
| `400` | Missing or invalid `userId` | `{ "error": "userId is required." }` / `"userId must be a valid UUID."` |
| `429` | Rate limit exceeded | `{ "error": "Too many requests. Please wait a moment." }` |
| `500` | Database query failure | `{ "error": "Failed to fetch documents" }` |

#### `curl` Example
```bash
curl "http://localhost:4444/api/documents?userId=550e8400-e29b-41d4-a716-446655440000&page=1&limit=20"
```

---

### `DELETE /api/documents/:filename`

Deletes all indexed chunks matching `{ source: filename, userId }` in MongoDB Atlas and invalidates the user's document-list cache.

#### Parameters
- Path: `filename` — URL-encoded document filename (decoded with `decodeURIComponent`).
- Query/Body: `userId` *(required)* — valid UUID.

#### Response `200 OK`
```json
{
  "success": true,
  "message": "Successfully deleted 12 chunks for \"notes.pdf\"."
}
```

#### Error Responses
| Status | Condition | Body |
|---|---|---|
| `400` | Missing or invalid `userId` | `{ "error": "userId is required." }` / `"userId must be a valid UUID."` |
| `404` | No chunks matched `{ source, userId }` (including when the file belongs to another `userId`) | `{ "error": "Document not found." }` |
| `429` | Rate limit exceeded | `{ "error": "Too many requests. Please wait a moment." }` |
| `500` | Database delete failure | `{ "error": "Failed to delete document." }` |

#### `curl` Example
```bash
curl -X DELETE "http://localhost:4444/api/documents/notes.pdf?userId=550e8400-e29b-41d4-a716-446655440000"
```

---

### `POST /api/ask`

Runs two-stage retrieval (Atlas Vector Search + Cohere `rerank-v3.5`), streams a citation-aware answer from `gemini-3.5-flash-lite` over Server-Sent Events (SSE), and emits a post-generation groundedness evaluation.

- **Content-Type:** `application/json`
- **Request Body:**
```json
{
  "question": "Summarize the main architecture decisions.",
  "userId": "550e8400-e29b-41d4-a716-446655440000"
}
```

#### Pre-Stream Error Responses (JSON)
Returned only if an error occurs **before** SSE headers are sent:

| Status | Condition | Body |
|---|---|---|
| `400` | Missing or invalid `userId` | `{ "error": "userId is required." }` / `"userId must be a valid UUID."` |
| `400` | Missing, non-string, or blank `question` | `{ "error": "question is required." }` |
| `429` | Rate limit exceeded | `{ "error": "Too many requests. Please wait a moment." }` |
| `503` | Upstream model reported status `503` | `{ "error": "Model is experiencing high demand. Please try again in a moment." }` |
| `500` | Retrieval / rerank / unexpected server error | `{ "error": "Internal Server Error" }` |

#### SSE Response Headers (`200 OK`)
```http
Content-Type: text/event-stream
Cache-Control: no-cache
Connection: keep-alive
```

#### SSE Event Protocol
Each frame is formatted as `data: <payload>\n\n`.

1. **`metadata`** — Always emitted first so the client can map inline `[N]` citations immediately.
   ```text
   data: {"type":"metadata","sources":[{"citationId":1,"filename":"notes.pdf","pageNumber":0,"text":"Retrieved chunk snippet..."}]}
   ```
   When no relevant documents pass vector search or the rerank threshold, `sources` is `[]`, followed by a fallback `text` message and `[DONE]` (no `groundedness` event).

2. **`text`** — Emitted zero or more times as `gemini-3.5-flash-lite` streams tokens.
   ```text
   data: {"type":"text","text":"The system uses two-stage retrieval [1]."}
   ```

3. **`groundedness`** — Emitted once after generation finishes (skipped if the call throws). Evaluated by `gemini-3.5-flash-lite`. If JSON parsing or the API call fails inside `guardrails.js`, `score` is `-1` and `grounded` is `false`.
   ```text
   data: {"type":"groundedness","score":0.95,"grounded":true,"explanation":"All claims are directly supported by the provided chunks."}
   ```

4. **`error`** — Emitted if an error occurs **after** SSE headers have already been sent, immediately followed by `[DONE]`. *(Known frontend limitation: `useRagChat.js` does not yet render this event type.)*
   ```text
   data: {"type":"error","error":"Stream interrupted. Please try again."}
   ```

5. **`[DONE]`** — Literal sentinel string indicating end of stream.
   ```text
   data: [DONE]
   ```

#### `curl` Example (`-N` disables buffering)
```bash
curl -N -X POST http://localhost:4444/api/ask \
  -H "Content-Type: application/json" \
  -d '{
    "question": "What are the main points in my notes?",
    "userId": "550e8400-e29b-41d4-a716-446655440000"
  }'
```
