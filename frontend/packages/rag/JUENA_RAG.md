# juena-rag in TypeScript

This package is juena-rag, ported to TypeScript so it can run inside Zotero. It keeps juena-rag's
names, fields, defaults, rules and error messages. It follows one juena-rag commit:

| | |
| --- | --- |
| juena-rag commit | `6a0f8479d26165aa666129db606765c46c1938e7` |
| `SCHEMA_VERSION` | 1 |
| Fixtures | `fixtures/*.json`, written by `tools/rag-fixtures/generate.py` from juena-rag itself |

## What is ported

| juena-rag (Python) | Here |
| --- | --- |
| `schema/vocabulary.py` | `src/schema/vocabulary.ts` |
| `schema/models.py`, the chunk classes in `schema/registry.py` | `src/schema/models.ts` |
| `schema/registry.py` | `src/schema/registry.ts` |
| `schema/boundary.py` | `src/schema/boundary.ts` |
| pydantic's validation, for the field types juena-rag uses | `src/schema/pydantic.ts` |
| `store/base.py`, `store/rows.py` | `src/store/base.ts`, `src/store/rows.ts` |
| `store/pgvector.py` (`Store`) | `src/store/sqlite.ts` (`SqliteStore`) |
| `embedding/base.py`, `embedding/blablador.py` | `src/embedding/` |
| `reranking/base.py`, `reranking/blablador.py` | `src/reranking/` |

Not ported: the code parsers, the code ingestion pipeline, the HTTP service, and `HttpStore`. The
last comes with group libraries.

## Storage: same results, different engine

`SqliteStore` runs juena-rag's two-stage search on SQLite instead of pgvector:

- **Vectors** are stored as float32 BLOBs, as pgvector stores `vector(<dim>)`. The width is kept in
  `rag_meta` and checked when the store opens (`DimensionMismatch`, with juena-rag's message).
- **Stage 1** ranks candidates by Hamming distance on the sign bits, keeping `k`. A bit is set where
  the value is > 0, as in pgvector's `binary_quantize`. This is an exact scan: the result that
  juena-rag's HNSW index approximates. The bits live in `chunk_bits`, which stands in for that index,
  and are held in memory (about 24 MB for 700 papers). Ties are broken by `chunk_id`.
- **Stage 2** orders those candidates by cosine distance (1 − cos), keeping `n`. The arithmetic is
  float32, as in pgvector.
- `authors` and `extra` are JSON text. Foreign keys are on, so deleting a source cascades. The unique
  key `(source_id, source_revision, chunk_index)` is kept, and `ingested_at` is kept too.
- `updated_at` is kept strictly increasing, so `list_sources()` orders writes as they happened.

Checked on this library: the same 36 questions over the same 14,765 chunks give pgvector's top 20,
in order, apart from exact ties (`src/store/parity.test.ts`).

## Keeping in step with juena-rag

1. In `tools/rag-fixtures/generate.py` and in this file, move the pin to the new commit.
2. Regenerate the fixtures from `juena-for-zotero/`. For the search fixtures, set
   `JUENA_RAG_TEST_DSN` to a Postgres with pgvector and the right to create databases:

   ```bash
   uv run --project ../juena-rag --extra store python tools/rag-fixtures/generate.py
   ```

3. Run `npm test` here, and change the TypeScript until it passes.

A change in juena-rag's behaviour changes the fixtures, so it cannot slip through unnoticed.
