# DocMind AI — RAG Knowledge Hub

> Full-stack Retrieval-Augmented Generation (RAG) workspace for uploading documents, retrieving context with MongoDB Atlas Vector Search and Cohere reranking, and streaming citation-backed answers with Google Gemini.

![Node.js](https://img.shields.io/badge/Node.js-ESM%20%7C%2020%2B-339933?logo=node.js&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![MongoDB Atlas](https://img.shields.io/badge/MongoDB%20Atlas-Vector%20Search-47A248?logo=mongodb&logoColor=white)

---

## Overview

DocMind AI lets users build a browser-scoped document library and ask natural-language questions grounded in their uploaded files. Answers stream token-by-token over Server-Sent Events (SSE), include clickable inline citations (`[1]`, `[2]`, …) linked to the exact retrieved text chunks, and finish with an LLM-as-Judge groundedness score indicating how well the response is supported by the source context.

### Problem & Solution

- **Problem:** General-purpose LLMs hallucinate facts when answering questions about private notes, PDFs, or technical docs—and naive vector similarity search alone frequently returns noisy chunks that degrade answer quality.
- **Solution:** DocMind AI combines **two-stage retrieval** (MongoDB Atlas Vector Search narrowed by Cohere `rerank-v3.5` with a relevance threshold), **citation-enforced prompting** via `gemini-3.5-flash-lite`, **post-generation groundedness verification**, and **content-validated document ingestion** (PDF, DOCX, TXT, and Markdown).

---

## Implemented Features

- **Multi-format document ingestion** (`.pdf`, `.docx`, `.txt`, `.md`, up to 25 MB) with magic-byte validation for PDF/DOCX and strict UTF-8 / binary rejection for plain text and Markdown.
- **Recursive text chunking & embedding** using LangChain `RecursiveCharacterTextSplitter` (`chunkSize: 1000`, `chunkOverlap: 200`) and Google `gemini-embedding-001`.
- **Two-stage retrieval** with MongoDB Atlas `$vectorSearch` (top 15 candidates scoped by top-level `userId`) followed by Cohere `rerank-v3.5` cross-encoder reranking (configurable `RERANK_TOP_N` and `RERANK_MIN_SCORE`).
- **Real-time SSE streaming** (`metadata` → `text` → `groundedness` → `[DONE]`) over `POST /api/ask`.
- **Inline clickable citations & source preview** — renders `[N]` badges and source chips linked to retrieved snippets and page numbers.
- **Post-generation groundedness check** — evaluates answer faithfulness using `gemini-3.5-flash-lite` as an LLM-as-Judge (`score`, `grounded`, `explanation`) rendered in the chat UI.
- **Document management** — paginated listing in the backend API (`GET /api/documents`, default `page=1`, `limit=20`) with a 30-second per-user in-memory cache, client-side search filter, and scoped deletion (`DELETE /api/documents/:filename`). *(Note: the frontend currently fetches and displays only the first page—up to 20 documents—without pagination controls.)*
- **Rich chat rendering** — Markdown, GitHub Flavored Markdown (tables, code blocks), and LaTeX math via KaTeX.
- **Responsive 3-pane workspace** — desktop sidebar + chat + collapsible right panel, mobile drawer, bottom-sheet source preview, and `localStorage` chat history persistence (debounced 1s + `beforeunload` flush).
- **Operational basics** — `GET /healthz` MongoDB ping endpoint, `express-rate-limit` (20 req/min/IP on `/api/`), startup env var validation, CORS allowlist, and `pino` structured logging.
- **Automated unit & HTTP regression tests** — 40 backend tests using Node's built-in `node:test` runner (mocked external services).

> **Note:** This project uses **client-generated UUID scoping**, **not** user authentication or accounts. See [Known Limitations](#known-limitations) and [SECURITY.md](./SECURITY.md) before deploying publicly.

---

## Screenshots

### Desktop Workspace

![DocMind AI desktop workspace showing document upload sidebar, indexed source list, citation-backed answer, and groundedness score](docs/screenshots/desktop-workspace.png)

*Main workspace with the document upload sidebar, indexed source library, inline clickable citations (`[1]`), retrieved source chips, and post-generation groundedness verification (`Grounded · 100%`).*

### Source Preview & Citation Panel

![DocMind AI source preview panel displaying the matched PDF page and retrieved text snippet alongside the chat](docs/screenshots/source-preview.png)

*Expanded three-pane view showing the Source Preview panel with the exact document filename, matched page (`Page 9`), and retrieved chunk snippet backing the generated answer.*

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, Vite 8, Framer Motion, Lucide React, `react-markdown` (`remark-gfm`, `remark-math`, `rehype-katex`, KaTeX), custom CSS design system (`App.css`; Tailwind CSS v4 is installed and imported but unused in JSX) |
| **Backend** | Node.js (ESM), Express 5, Multer 2 (disk storage), CORS, `express-rate-limit`, `dotenv`, `pino` / `pino-pretty`, `pdf-parse` v2, `mammoth`, `file-type` |
| **Database** | MongoDB Atlas & Atlas Vector Search (`mongodb` driver v7, `@langchain/mongodb`) |
| **AI & Retrieval** | Google Gemini (`gemini-3.5-flash-lite` via `@google/genai` for generation & groundedness; `gemini-embedding-001` via `@langchain/google-genai` for embeddings), Cohere (`rerank-v3.5` via `cohere-ai`), LangChain (`@langchain/core`, `@langchain/textsplitters`) |
| **Testing & Lint** | Node.js built-in test runner (`node:test`, `node:assert/strict`), ESLint 10 (frontend) |

---

## Architecture

```mermaid
flowchart LR
    U["React 19 SPA (Vite)"] -->|"POST /api/upload (multipart)"| API["Express 5 API"]
    U -->|"GET/DELETE /api/documents"| API
    U -->|"POST /api/ask (JSON)"| API
    API -.->|"GET /healthz (not called by UI)"| DB[("MongoDB Atlas Vector Search")]

    subgraph Backend ["Backend Middleware & Routers"]
        RL["rateLimit (20 req/min/IP)"]
        UP["routes/upload.js + requireUserId"]
        DOC["routes/documents.js + requireUserId"]
        ASK["routes/ask.js + requireUserId"]
    end

    API --> RL
    RL --> UP
    RL --> DOC
    RL --> ASK

    UP --> EXT["utils/extractText.js (PDF/DOCX/TXT/MD)"]
    EXT --> SPL["RecursiveCharacterTextSplitter (1000/200)"]
    SPL --> EMB["gemini-embedding-001"]
    EMB --> DB

    DOC --> CACHE["utils/cache.js (30s TTL Map)"]
    DOC --> DB

    ASK --> RAG["service/ragService.js"]
    RAG -->|"Top 15 (preFilter: userId)"| DB
    RAG --> CO["Cohere rerank-v3.5"]
    CO --> PROMPT["Citation-Aware Prompt"]
    PROMPT --> GEM["gemini-3.5-flash-lite (stream)"]
    GEM -->|"SSE tokens"| U
    GEM --> GRD["service/guardrails.js (LLM-as-Judge)"]
    GRD -->|"SSE groundedness event"| U
```

For a detailed walkthrough of every stage, design trade-off, and frontend rendering flow, see [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md).

---

## RAG Pipeline Summary

1. **Ingestion (`POST /api/upload`):** Multer writes the file to disk (25 MB limit) → `requireUserId` validates the UUID from `req.body.userId` (temp file is deleted immediately on rejection) → `extractText()` validates file signatures / UTF-8 plain text and extracts `{ text, page }` → `RecursiveCharacterTextSplitter` splits into 1,000-character chunks with 200-character overlap → `gemini-embedding-001` generates embeddings → chunks are stored in MongoDB Atlas with top-level `text`, `embedding`, `source`, `page`, and `userId` → the user's document cache is invalidated and the temp file is deleted.
2. **Retrieval & Reranking (`service/ragService.js`, `service/reranker.js`):** Queries Atlas Vector Search for the top 15 chunks matching `preFilter: { userId }` → sends candidate texts to Cohere `rerank-v3.5` → keeps up to `RERANK_TOP_N` (default `5`) chunks scoring `>= RERANK_MIN_SCORE` (default `0.15`).
3. **Generation & Groundedness (`routes/ask.js`, `service/guardrails.js`):** Emits source `metadata` over SSE first → streams the response from `gemini-3.5-flash-lite` as `text` events → runs a post-generation `gemini-3.5-flash-lite` groundedness judge returning `{ score, grounded, explanation }` → emits `groundedness` and closes with `data: [DONE]`.

---

## Project Structure

```text
RAG-Chatbot/
├── README.md
├── SECURITY.md
├── docs/
│   ├── API.md                      # Endpoint specs, curl examples & SSE protocol
│   ├── ARCHITECTURE.md             # System & RAG pipeline deep dive
│   ├── MONGODB_SETUP.md            # Atlas cluster & vector_index setup guide
│   └── screenshots/                # Application screenshots for README
├── backend/
│   ├── .env.example                # Backend environment variable template
│   ├── .gitignore
│   ├── index.js                    # Express app composer & env validation
│   ├── package.json
│   ├── db/
│   │   └── db.js                   # Singleton MongoClient & vector store wrapper
│   ├── middleware/
│   │   ├── auth.js                 # UUID format validator (NOT authentication)
│   │   └── rateLimit.js            # 20 req/min/IP rate limiter
│   ├── routes/
│   │   ├── ask.js                  # POST /api/ask (SSE + groundedness)
│   │   ├── documents.js            # GET /api/documents, DELETE /api/documents/:filename
│   │   ├── health.js               # GET /healthz
│   │   └── upload.js               # POST /api/upload (Multer disk + ingestion)
│   ├── service/
│   │   ├── guardrails.js           # LLM-as-Judge groundedness check
│   │   ├── ragService.js           # Vector search + rerank + prompt builder
│   │   └── reranker.js             # Cohere rerank-v3.5 integration
│   ├── tests/                      # node:test unit & HTTP regression tests
│   └── utils/
│       ├── cache.js                # 30s TTL in-memory document list cache
│       ├── extractText.js          # Content validation + PDF/DOCX/TXT/MD parsers
│       └── logger.js               # Pino structured logger
└── frontend/
    ├── .env.example                # Frontend environment variable template
    ├── .gitignore
    ├── eslint.config.js
    ├── index.html
    ├── package.json
    ├── vite.config.js
    └── src/
        ├── App.css                 # Custom dark-theme design system
        ├── App.jsx                 # 3-pane workspace UI & citation renderer
        ├── index.css
        ├── main.jsx
        └── hooks/
            └── useRagChat.js       # SSE stream parser & chat state hook
```

---

## Getting Started

### Prerequisites

- **Node.js 20+** (uses ESM, `node:test`, `FormData`, and `crypto.randomUUID`)
- **MongoDB Atlas** cluster with a Vector Search index named `vector_index` (see [docs/MONGODB_SETUP.md](./docs/MONGODB_SETUP.md))
- **Google Gemini API key** with access to `gemini-3.5-flash-lite` and `gemini-embedding-001`
- **Cohere API key** with access to `rerank-v3.5`

### 1. Clone the repository

```bash
git clone https://github.com/Akshat-104/RAG-chatbot.git
cd RAG-chatbot
```

### 2. Configure & start the backend

```bash
cd backend
npm install
cp .env.example .env
# Edit .env with your MongoDB Atlas URI, Google API key, and Cohere API key
npm run dev
```

For production mode: `npm start`. The server validates required environment variables at startup and listens on `PORT` (default in `.env.example`: `4444`).

### 3. Configure & start the frontend

In a second terminal:

```bash
cd frontend
npm install
cp .env.example .env
# Set VITE_API_URL to your backend URL (default: http://localhost:4444)
npm run dev
```

Open the URL printed by Vite (typically `http://localhost:5173`).

### 4. Set up MongoDB Atlas Vector Search

Follow [docs/MONGODB_SETUP.md](./docs/MONGODB_SETUP.md) to create the `vector_index` index with `embedding`, `text`, and `userId` as a filter field. The expected default embedding dimension for `gemini-embedding-001` (with no `outputDimensionality` override) is **3072**—verify your actual stored embedding dimensions before creating the index (see the verification snippet in `docs/MONGODB_SETUP.md`).

---

## Environment Variables

### Backend (`backend/.env`)

Defined in [backend/.env.example](./backend/.env.example):

| Variable | Required | Default | Description |
|---|---|---|---|
| `PORT` | Yes | `4444` *(example)* | HTTP server port. |
| `MONGODB_ATLAS_URI` | Yes | — | MongoDB Atlas connection string (`mongodb+srv://...`). |
| `MONGODB_ATLAS_DB_NAME` | Yes | `rag_chatbot` *(example)* | Target database name. |
| `MONGODB_ATLAS_COLLECTION_NAME` | Yes | `documents` *(example)* | Target collection storing document chunks & embeddings. |
| `GOOGLE_API_KEY` | Yes | — | Google Gemini API key (`gemini-3.5-flash-lite` & `gemini-embedding-001`). |
| `COHERE_API_KEY` | Yes | — | Cohere API key (`rerank-v3.5`). |
| `ALLOWED_ORIGINS` | No | `http://localhost:5173` | Comma-separated CORS allowlist (whitespace trimmed). |
| `MONGO_MAX_POOL_SIZE` | No | `20` | MongoClient maximum connection pool size. |
| `MONGO_SERVER_SELECTION_TIMEOUT_MS` | No | `5000` | MongoClient server selection timeout (ms). |
| `RERANK_TOP_N` | No | `5` | Maximum chunks kept after Cohere reranking. |
| `RERANK_MIN_SCORE` | No | `0.15` | Minimum Cohere relevance score threshold. |
| `LOG_LEVEL` | No | `info` | Pino log level (`trace`, `debug`, `info`, `warn`, `error`, `fatal`). |
| `NODE_ENV` | No | `development` | Set to `production` to disable `pino-pretty` and emit JSON logs. |

### Frontend (`frontend/.env`)

Defined in [frontend/.env.example](./frontend/.env.example):

| Variable | Required | Default | Description |
|---|---|---|---|
| `VITE_API_URL` | Prod | `http://localhost:4444` | Backend API base URL exposed to Vite at build time. |

---

## API Overview

Full request/response contracts, error codes, `curl` examples, and the SSE protocol are documented in [docs/API.md](./docs/API.md).

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/healthz` | Server & MongoDB connectivity check (no UUID required) |
| `POST` | `/api/upload` | Upload & index a PDF, DOCX, TXT, or MD file (`multipart/form-data`) |
| `GET` | `/api/documents` | Paginated list of distinct uploaded filenames for a `userId` |
| `DELETE` | `/api/documents/:filename` | Delete all indexed chunks for a document scoped to `userId` |
| `POST` | `/api/ask` | Retrieve, rerank, stream answer + groundedness score via SSE |

---

## Testing & Verification

```bash
# Backend unit & HTTP regression tests (uses mocked Atlas/Gemini/Cohere — 40 tests)
npm --prefix backend test

# Frontend ESLint check
npm --prefix frontend run lint

# Frontend production build
npm --prefix frontend run build
```

> Backend tests run completely offline using mocked vector store and reranker dependencies. Verify end-to-end behavior manually against live MongoDB Atlas, Gemini, and Cohere credentials after configuring `.env`.

---

## Known Limitations

- **No real authentication:** `userId` is generated in `localStorage` and validated only for UUID syntax. Anyone with another user's UUID can access or delete their documents. See [SECURITY.md](./SECURITY.md).
- **Client-only chat history:** Conversations persist in `localStorage` only and do not sync across devices or browsers.
- **No OCR for scanned PDFs:** Image-only PDFs return a `400` error stating no readable text was found.
- **Frontend gaps:** UI status pills ("Ready" / "Sources connected") are static rather than polling `/healthz`; the library view fetches only the first page (20 documents) without pagination controls; mid-stream SSE `error` events are emitted by the backend but not yet rendered by `useRagChat.js`; `page: 0` is hidden on citation chips due to a truthiness check in `App.jsx`; `⌘ 1` in the sidebar has no keyboard shortcut listener.
- **Upload DoS trade-off:** Because `userId` is sent in `multipart/form-data`, Multer writes the uploaded body (up to 25 MB) to disk before `requireUserId` inspects `req.body.userId`.
- **Single-process rate limiting & caching:** Both `express-rate-limit` and the 30s document cache use in-memory storage and reset on restart.

---

## Future Improvements *(Planned — Not Yet Implemented)*

- **Authentication & authorization:** User accounts with password hashing / OAuth and signed JWTs or `httpOnly` session cookies (replacing client-supplied UUIDs).
- **Server-side conversation history:** Persist multi-turn chat threads in MongoDB for cross-device sync and follow-up context awareness.
- **Frontend polish:** Wire `/healthz` into status indicators, add pagination UI for >20 documents, handle SSE `type: "error"` events, fix `page: 0` rendering and `react-markdown` v10 code styling, and switch inline badge clicks to open the preview tab.
- **Production hardening:** Move auth/userId validation ahead of multipart parsing, configure `trust proxy`, add Redis-backed rate limiting/caching, enable graceful MongoDB shutdown, validate groundedness JSON with Gemini structured outputs, and add Dockerfile + GitHub Actions CI.
- **Document ingestion upgrades:** Optional OCR pipeline for scanned PDFs and per-document chunk-count/size metadata returned by `/api/documents`.

---

## Security

See [SECURITY.md](./SECURITY.md) for environment variable hygiene, UUID scoping limitations, and remediation steps for historical credential exposure.
