# System Architecture — DocMind AI

This document describes the **current implemented architecture** of DocMind AI based directly on the repository source code. It distinguishes active behavior from known trade-offs and unimplemented future work.

---

## 1. High-Level Architecture

DocMind AI is a two-package ESM monorepo:

- **`frontend/`** — React 19 + Vite 8 single-page application communicating over HTTP (`fetch`) and Server-Sent Events (SSE) using a `ReadableStream` reader.
- **`backend/`** — Express 5 API server handling file ingestion, MongoDB Atlas Vector Search, Cohere reranking, Gemini streaming generation, and LLM-as-Judge groundedness scoring.
- **External services** — MongoDB Atlas (vector + metadata storage), Google Gemini API (embeddings, answer generation, groundedness evaluation), and Cohere API (cross-encoder reranking).

```mermaid
flowchart TB
    subgraph Client ["Frontend (React 19 + Vite 8)"]
        UI["App.jsx (3-pane workspace)"]
        HOOK["useRagChat.js (SSE stream client)"]
        LS[("localStorage (rag_user_id, chat_history)")]
        UI <--> HOOK
        UI <--> LS
    end

    subgraph Server ["Backend (Node.js ESM + Express 5)"]
        IDX["index.js (CORS, rateLimit, env checks)"]
        HLTH["routes/health.js (GET /healthz)"]
        UP["routes/upload.js (POST /api/upload)"]
        DOC["routes/documents.js (GET/DELETE /api/documents)"]
        ASK["routes/ask.js (POST /api/ask)"]
        AUTH["middleware/auth.js (UUID validation)"]
        RL["middleware/rateLimit.js (20 req/min/IP)"]
        EXT["utils/extractText.js"]
        CACHE["utils/cache.js (30s TTL Map)"]
        RAG["service/ragService.js"]
        RR["service/reranker.js"]
        GRD["service/guardrails.js"]
        DBMOD["db/db.js (Singleton client + vectorStore)"]
    end

    subgraph External ["External Services"]
        ATLAS[("MongoDB Atlas (vector_index)")]
        GEM_EMB["Google Gemini Embeddings (gemini-embedding-001)"]
        GEM_GEN["Google Gemini Generation (gemini-3.5-flash-lite)"]
        COHERE["Cohere Rerank (rerank-v3.5)"]
    end

    UI -->|"POST /api/upload"| IDX
    UI -->|"GET/DELETE /api/documents"| IDX
    HOOK -->|"POST /api/ask (SSE)"| IDX

    IDX --> HLTH
    IDX --> RL
    RL --> UP
    RL --> DOC
    RL --> ASK

    UP --> AUTH
    UP --> EXT
    UP --> DBMOD
    UP --> CACHE

    DOC --> AUTH
    DOC --> CACHE
    DOC --> DBMOD

    ASK --> AUTH
    ASK --> RAG
    ASK --> GEM_GEN
    ASK --> GRD

    RAG --> DBMOD
    RAG --> RR
    RR --> COHERE
    GRD --> GEM_GEN

    DBMOD --> ATLAS
    DBMOD --> GEM_EMB
    HLTH --> DBMOD
```

---

## 2. Frontend Architecture (`frontend/src/`)

| File | Responsibility |
|---|---|
| `main.jsx` | Mounts `<App />` inside React `StrictMode`. |
| `App.jsx` | Implements the entire 3-pane workspace UI: left sidebar (upload dropzone, progress indicator, document library), central chat stream (welcome banner, suggestions, Markdown + KaTeX messages, clickable citation badges/chips, groundedness indicator, composer), and collapsible right panel (document search, workspace stats, source preview). |
| `hooks/useRagChat.js` | Encapsulates chat message state, `localStorage` initialization, `POST /api/ask` fetch streaming via `response.body.getReader()`, incremental SSE event parsing, and `clearChat`. |
| `App.css` | 301-line custom dark-theme design system using CSS custom properties, fluid responsive breakpoints (`1180px`, `980px`, `700px`), and `prefers-reduced-motion`. |
| `index.css` | Imports `@import "tailwindcss";` (Tailwind v4 is installed in `package.json`, though UI styling is written in `App.css`). |

### Client State & Persistence
- **Workspace identity:** On first load, `App.jsx` reads `localStorage.getItem('rag_user_id')` or generates a new UUID via `crypto.randomUUID()` and stores it. This UUID is sent with every `/api/*` request.
- **Chat history:** Messages are persisted to `localStorage` under `chat_history` with a 1-second debounce (`saveTimerRef`) and flushed immediately on `window` `beforeunload`.
- **Document list:** Fetched once per `userId` via `GET /api/documents?userId=<uuid>` (default page 1, limit 20). Upload and delete update local state optimistically after server confirmation.

### Citation Rendering Flow
1. Backend emits an SSE `metadata` event **before** any text tokens, containing `sources: [{ citationId, filename, pageNumber, text }]`.
2. `useRagChat.js` maps each source into `{ id, filename, page, snippet }` and attaches it to the active assistant message.
3. During Markdown rendering (`react-markdown` with `remark-gfm`, `remark-math`, `rehype-katex`), custom `p` and `li` components run `renderCitationBadges()` on string child nodes to turn `[N]` markers into clickable `.inline-citation-badge` buttons.
4. Source chips beneath each message set `activeSourcePreview` and switch the right panel tab to `preview` (on mobile `≤700px`, a bottom-sheet modal opens automatically).

> **Note:** Clicking an inline `[N]` badge sets `activeSourcePreview` but does not currently switch `activeTab` to `"preview"` on desktop (unlike clicking a source chip). Also, `App.jsx` checks `{src.page ? ... : ""}`, so `page: 0` is omitted on chips.

---

## 3. Backend Architecture (`backend/`)

### Composition & Middleware (`index.js`)
1. `express.json()` — parses JSON bodies (ignores `multipart/form-data`).
2. `cors()` — restricts browser origins to `ALLOWED_ORIGINS` (comma-separated, trimmed; defaults to `http://localhost:5173`). Allows requests without an `Origin` header (e.g., `curl`, health checks).
3. `apiLimiter` (`middleware/rateLimit.js`) — `express-rate-limit` enforcing 20 requests/minute/IP across all `/api/` routes (in-memory store).
4. `healthRoutes` (`GET /healthz`) — mounted at `/` with no rate limit or UUID check.
5. API routers mounted at `/api`:
   - `routes/upload.js` — parses `multipart/form-data` with Multer **first**, then runs `requireUserId` (with temp file cleanup if rejected).
   - `routes/documents.js` — applies `router.use(requireUserId)` to all routes.
   - `routes/ask.js` — applies `router.use(requireUserId)` to all routes.
6. Startup env validation — exits with code `1` if any of `PORT`, `MONGODB_ATLAS_URI`, `MONGODB_ATLAS_DB_NAME`, `MONGODB_ATLAS_COLLECTION_NAME`, `GOOGLE_API_KEY`, or `COHERE_API_KEY` is missing. *(Note: `ask.js` and `reranker.js` instantiate SDK clients at module import time before this loop runs.)*

### Testability Pattern
`createDocumentsRouter`, `createUploadRouter`, and `processRAGQuery` accept optional dependency-injection overrides (`getVectorStoreFn`, `extractTextFn`, `rerankChunksFn`, `uploadsDir`) while exporting the default production instances. This lets `node:test` run HTTP and pipeline regression tests completely offline against mocks.

### Logging & Caching
- **`utils/logger.js`:** `pino` configured via `LOG_LEVEL` (default `info`). Uses `pino-pretty` when `NODE_ENV !== 'production'`, structured JSON in production.
- **`utils/cache.js`:** Per-user in-memory `Map` caching sorted distinct filenames for 30 seconds. Invalidated on successful upload or delete for that `userId`.

---

## 4. Document Ingestion & RAG Workflow

```mermaid
sequenceDiagram
    participant Client as React SPA
    participant Upload as POST /api/upload
    participant Ext as extractText.js
    participant VS as LangChain VectorStore
    participant Emb as gemini-embedding-001
    participant Atlas as MongoDB Atlas
    participant Ask as POST /api/ask
    participant Cohere as Cohere rerank-v3.5
    participant Gen as gemini-3.5-flash-lite

    Note over Client,Atlas: Phase A — Document Ingestion
    Client->>Upload: multipart/form-data (file, userId)
    Upload->>Upload: Multer saves temp file (max 25 MB)
    Upload->>Upload: requireUserId validates UUID (unlinks file on fail)
    Upload->>Ext: Validate magic bytes / UTF-8 & parse text
    Ext-->>Upload: [{ text, page }]
    Upload->>Upload: RecursiveCharacterTextSplitter (1000 / 200)
    Upload->>VS: vectorStore.addDocuments(splitDocs)
    VS->>Emb: embedDocuments(chunk texts)
    Emb-->>VS: embedding vectors (expected default: 3072 dims)
    VS->>Atlas: insert docs with top-level text, embedding, source, page, userId
    Upload->>Upload: Invalidate 30s cache & unlink temp file
    Upload-->>Client: 200 { success, message }

    Note over Client,Gen: Phase B — Question Answering (SSE)
    Client->>Ask: POST { question, userId }
    Ask->>VS: similaritySearch(query, 15, { preFilter: { userId } })
    VS->>Emb: embedQuery(user question)
    Emb-->>VS: query vector
    VS->>Atlas: $vectorSearch (k=15, numCandidates=150, filter: { userId })
    Atlas-->>VS: Candidate chunks
    VS-->>Ask: Candidate Documents
    Ask->>Cohere: v2.rerank (model: rerank-v3.5, topN=5)
    Cohere-->>Ask: Ranked indices & relevanceScore
    Ask->>Ask: Drop chunks with score < 0.15
    Ask-->>Client: SSE event: metadata (sources[])
    Ask->>Gen: generateContentStream (citation-aware prompt)
    loop Token chunks
        Gen-->>Ask: text delta
        Ask-->>Client: SSE event: text
    end
    Ask->>Gen: generateContent (groundedness judge prompt)
    Gen-->>Ask: JSON { score, grounded, explanation }
    Ask-->>Client: SSE event: groundedness
    Ask-->>Client: SSE: data: [DONE]
```

### Stage-by-Stage Details

#### 4.1 Format-Aware Extraction (`utils/extractText.js`)
Uses `file-type` (`fileTypeFromBuffer`) together with strict extension matching (`path.extname`):

| Extension | Validation | Parser | Page Field |
|---|---|---|---|
| `.pdf` | Magic-byte MIME must be `application/pdf` | `pdf-parse` (`PDFParse.getText()`, calls `destroy()` in `finally`) | 0-indexed (`(page.num \|\| 1) - 1`) |
| `.docx` | Magic-byte MIME must be `application/vnd.openxmlformats-officedocument.wordprocessingml.document` | `mammoth.extractRawText()` | `0` |
| `.txt`, `.md` | `fileTypeFromBuffer` must return `undefined` (rejects PDF/EXE/ELF/ZIP/XML/etc.) **and** `isPlainTextBuffer()` must pass (no NUL bytes, no disallowed control chars, strict UTF-8 decoding) | `TextDecoder('utf-8', { fatal: true })` | `0` |
| Anything else | Rejected with `statusCode: 400` | — | — |

#### 4.2 Chunking (`routes/upload.js`)
Non-empty extracted pages are wrapped in LangChain `Document` objects (`metadata: { source, page, userId }`) and split via `RecursiveCharacterTextSplitter`:
- `chunkSize: 1000` characters
- `chunkOverlap: 200` characters

#### 4.3 Embeddings & Vector Store (`db/db.js`)
- Singleton `MongoClient` (`maxPoolSize: 20`, `serverSelectionTimeoutMS: 5000`, tunable via env).
- Embeddings model: **`gemini-embedding-001`** via `@langchain/google-genai` `GoogleGenerativeAIEmbeddings` (default dimensionality — no `outputDimensionality` override is configured).
- Vector store: `MongoDBAtlasVectorSearch` configured with `indexName: "vector_index"`, `textKey: "text"`, and `embeddingKey: "embedding"`.
- **Important storage detail:** `@langchain/mongodb` spreads `Document.metadata` onto **top-level MongoDB fields**, so every stored chunk has `{ _id, text, embedding, source, page, userId }`. All queries (`preFilter`, `distinct`, `deleteMany`) use top-level `userId`—not `metadata.userId`.

#### 4.4 Retrieval & Reranking (`service/ragService.js`, `service/reranker.js`)
1. Stage 1 retrieves `k = 15` nearest neighbors using `similaritySearch(userQuery, 15, { preFilter: { userId } })` (`numCandidates = 10 * k = 150` inside LangChain MongoDB).
2. Stage 2 sends candidate text strings to Cohere `v2.rerank` with `model: 'rerank-v3.5'` and `topN: RERANK_TOP_N` (default `5`).
3. Candidates with `relevanceScore < RERANK_MIN_SCORE` (default `0.15`) are discarded.
4. Surviving chunks are numbered `[Source 1]`, `[Source 2]`, … and embedded into a strict system prompt instructing the model to answer **only** from provided context and cite every factual claim inline using `[1]`, `[2]`, etc.

#### 4.5 Answer Generation (`routes/ask.js`)
- Generation model: **`gemini-3.5-flash-lite`** via `@google/genai` (`ai.models.generateContentStream`).
- Distinct from the embedding model (`gemini-embedding-001`).
- Note that `ask.js` maps `sources` to `{ citationId, filename, pageNumber, text }` before emitting `metadata`, stripping `relevanceScore` from the client payload.

#### 4.6 Groundedness Verification (`service/guardrails.js`)
- Runs **after** streaming completes and **before** emitting `data: [DONE]` (blocking stream close while the evaluation executes).
- Uses **`gemini-3.5-flash-lite`** via `ai.models.generateContent` as an LLM-as-Judge.
- Sanitizes `answer` and each context chunk with `sanitizeForPrompt()` (strips `[\x00-\x1F\x7F]` and slices to `8000` characters).
- Requests JSON-only output: `{ score, grounded, explanation }` (`grounded = score >= 0.7`), strips markdown code fences, and parses via `JSON.parse()`. On failure, returns `{ score: -1, grounded: false, explanation: "Groundedness check failed" }`, which the UI hides.

---

## 5. Key Architectural Trade-Offs

| Decision | Benefit | Trade-Off / Caveat |
|---|---|---|
| Client UUID scoping instead of auth | Zero-friction demo experience | **Not secure authentication** — see [SECURITY.md](../SECURITY.md) |
| Two-stage retrieval (Atlas + Cohere) | Higher precision & fewer irrelevant chunks in LLM context | Extra external API dependency & latency per query |
| Metadata-first SSE streaming | Client can render citation chips while answer streams | Mid-stream `error` event not yet handled in `useRagChat.js` |
| Post-stream groundedness check | Quantifies hallucination risk per answer | Doubles LLM calls per query and delays stream close until complete |
| Multer disk storage | Avoids holding multiple 25 MB multipart payloads in Multer memory | `fs.promises.readFile()` still buffers a single file during parsing; unauthenticated uploads can still write up to 25 MB before `requireUserId` runs |
| In-memory cache & rate limiter | Zero extra infrastructure (no Redis required) | Resets on restart and does not share state across multiple instances |
