# MongoDB Atlas & Vector Search Setup — DocMind AI

DocMind AI stores document chunks, embeddings, and scoping metadata in a single MongoDB Atlas collection and queries them using **Atlas Vector Search**.

---

## 1. Configuration Values Used by the Backend

From [backend/db/db.js](../backend/db/db.js) and [backend/.env.example](../backend/.env.example):

| Setting | Source | Value / Notes |
|---|---|---|
| Connection URI | `MONGODB_ATLAS_URI` | Atlas SRV URI (`mongodb+srv://...`) |
| Database | `MONGODB_ATLAS_DB_NAME` | Example: `rag_chatbot` |
| Collection | `MONGODB_ATLAS_COLLECTION_NAME` | Example: `documents` |
| Vector Search index name | Hardcoded in `backend/db/db.js` | **`vector_index`** |
| Text field (`textKey`) | Hardcoded in `backend/db/db.js` | **`text`** |
| Embedding field (`embeddingKey`) | Hardcoded in `backend/db/db.js` | **`embedding`** |
| Embedding model | Hardcoded in `backend/db/db.js` | **`gemini-embedding-001`** |
| Output dimensionality | Default (no override in `db.js`) | **`3072`** (model default) |
| Connection pool | `MONGO_MAX_POOL_SIZE` | Default `20` |
| Server selection timeout | `MONGO_SERVER_SELECTION_TIMEOUT_MS` | Default `5000` ms |

---

## 2. Actual Document Schema in MongoDB

`@langchain/mongodb` (`1.3.1`) spreads `Document.metadata` onto the **top level** of each inserted document (it does **not** nest fields inside a `metadata` object).

```json
{
  "_id": "ObjectId(\"...\")",
  "text": "Chunk text extracted from the uploaded file...",
  "embedding": [0.0123, -0.0456, "..."],
  "source": "notes.pdf",
  "page": 0,
  "userId": "550e8400-e29b-41d4-a716-446655440000"
}
```

- `source` — original filename (sanitized via `path.basename`).
- `page` — 0-indexed page number for PDFs (`0` for DOCX, TXT, MD).
- `userId` — top-level UUID string used for `preFilter` in vector search, `distinct()` in document listing, and `deleteMany()` in document deletion.

---

## 3. Step-by-Step Atlas Setup

1. **Create an Atlas Cluster** (M0 Free Tier works for development/demos).
2. **Create a Database User** with read/write access to your target database (`MONGODB_ATLAS_DB_NAME`) and copy its SRV connection string into `backend/.env` as `MONGODB_ATLAS_URI`.
3. **Configure Network Access** — allow your local/deployment IP (avoid leaving `0.0.0.0/0` enabled in production unless paired with strong authentication and rotation policies).
4. **Create the Database and Collection** matching `MONGODB_ATLAS_DB_NAME` and `MONGODB_ATLAS_COLLECTION_NAME` (e.g., `rag_chatbot.documents`). Atlas requires the collection to exist before creating a Vector Search index (uploading a document creates it automatically, or create it manually in Data Explorer).

---

## 4. Create the Vector Search Index (`vector_index`)

In Atlas UI: **Database → Atlas Search / Vector Search → Create Search Index → Atlas Vector Search (JSON Editor)**.

Select your target database & collection, name the index **`vector_index`**, and use:

```json
{
  "fields": [
    {
      "type": "vector",
      "path": "embedding",
      "numDimensions": 3072,
      "similarity": "cosine"
    },
    {
      "type": "filter",
      "path": "userId"
    }
  ]
}
```

### Field Notes
- **`path: "embedding"`** — matches `embeddingKey: "embedding"` in `backend/db/db.js`.
- **`numDimensions: 3072`** — `gemini-embedding-001` defaults to **3072** dimensions (normalized by default), and `backend/db/db.js` does not pass `outputDimensionality`. If you ever explicitly configure a truncated `outputDimensionality` (e.g., `768` or `1536`), update `numDimensions` to match and re-index all documents.
- **`similarity: "cosine"`** — standard metric for semantic text embeddings (normalized dot product is equivalent for unit-length vectors). *Note: similarity is configured on the Atlas index itself, not in backend code.*
- **`type: "filter", path: "userId"`** — **required** for `similaritySearch(query, 15, { preFilter: { userId } })` in `backend/service/ragService.js`. Do **not** set `path` to `"metadata.userId"`.
- **`text` field** — does not need to be declared in the Vector Search index; it is returned directly alongside matched documents by the `$vectorSearch` aggregation pipeline.

---

## 5. Verify Index Readiness & Actual Vector Length

### Index Status
Wait until Atlas displays the index status as **`Active`** (initial build usually takes under a minute on small collections).

### Confirm Stored Document Shape & Actual Dimensionality
After uploading one test document, run this in **mongosh** (or inspect a document in Atlas Data Explorer):

```javascript
use rag_chatbot
db.documents.aggregate([
  { $limit: 1 },
  {
    $project: {
      source: 1,
      page: 1,
      userId: 1,
      hasNestedMetadata: { $ne: [{ $type: "$metadata" }, "missing"] },
      embeddingLength: { $size: "$embedding" }
    }
  }
])
```

Expected result:
- `userId` is a top-level UUID string.
- `hasNestedMetadata` is `false`.
- `embeddingLength` matches your `vector_index` `numDimensions` (`3072` for unmodified `gemini-embedding-001` output).

### Confirm Backend Connectivity
```bash
curl http://localhost:4444/healthz
# Expected: {"status":"ok","db":"connected","version":"1.0.0"}
```

---

## 6. Troubleshooting

| Symptom | Likely Cause | Fix |
|---|---|---|
| `$vectorSearch` error mentioning `path 'userId' needs to be indexed as filter` | Missing filter field on `vector_index` | Add `{ "type": "filter", "path": "userId" }` to `vector_index` and wait until `Active`. |
| Vector search returns 0 results even though docs exist | Older docs stored with nested `metadata.userId`, or wrong index name | Confirm `indexName` is `vector_index`, verify top-level `userId` with the aggregation above, and re-upload older docs. |
| Dimension mismatch error on query/upload | `numDimensions` in Atlas does not match `embedding` length | Check `embeddingLength` with `$size`, update `vector_index` `numDimensions` to match (3072 for default `gemini-embedding-001`), and rebuild index. |
| `GET /healthz` returns `503 degraded` | Bad `MONGODB_ATLAS_URI`, wrong DB password, or IP blocked by Atlas Network Access | Verify `.env` URI, rotate/recheck DB credentials, and check Atlas IP Access List. |
| Slow queries on first request | Cold client connection / index warming | Normal on Atlas M0 free tier; `db.js` reuses a singleton `MongoClient` afterward. |
