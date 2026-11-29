"""Fixtures for frontend/packages/rag (juena-rag in TypeScript), from the real juena-rag.

The TypeScript port must behave exactly like juena-rag at the pinned commit: the same chunk ids and
hashes, the same accepted and refused inputs (with juena-rag's own messages), the same rows, and the
same search results. This script runs juena-rag itself and writes what it does to
frontend/packages/rag/fixtures/*.json; the TypeScript tests replay them.

Run from juena-for-zotero/ (it refuses unless ../juena-rag is at the pinned commit):

    uv run --project ../juena-rag --extra store python tools/rag-fixtures/generate.py

The search fixtures need a Postgres with pgvector, given like juena-rag's own tests do:
JUENA_RAG_TEST_DSN (an account that may create databases). They are generated in a throwaway
database that is dropped afterwards; without the variable, the existing search fixtures are kept.

Moving to a newer juena-rag: change PINNED here and in frontend/packages/rag/JUENA_RAG.md, rerun,
and fix the TypeScript until its tests pass.
"""

import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
RAG = ROOT.parent / "juena-rag"
OUT = ROOT / "frontend/packages/rag/fixtures"
PINNED = "6a0f8479d26165aa666129db606765c46c1938e7"


def check_pin() -> None:
    head = subprocess.check_output(["git", "-C", str(RAG), "rev-parse", "HEAD"], text=True).strip()
    dirty = subprocess.check_output(["git", "-C", str(RAG), "status", "--porcelain", "--", "src"], text=True).strip()
    if head != PINNED or dirty:
        sys.exit(
            f"../juena-rag is at {head}{' with local changes in src/' if dirty else ''}, but the fixtures "
            f"are pinned to {PINNED}. Check that commit out, or move the pin (here and in "
            "frontend/packages/rag/JUENA_RAG.md)."
        )


check_pin()
sys.path.insert(0, str(RAG / "tests"))

from pydantic import ValidationError  # noqa: E402

import juena_rag  # noqa: E402
from juena_rag import (  # noqa: E402
    CHUNK_COLUMNS, SCHEMA_VERSION, BookChunk, Chunk, ChunkBatch, CodeChunk, Equation, PageProvenance,
    PaperChunk, SearchRequest, SourceMetadata, Table, compute_content_hash, derive_chunk_id, parse_chunk,
    registered_categories,
)
from juena_rag.schema import models as schema_models  # noqa: E402
from juena_rag.schema import registry as schema_registry  # noqa: E402
from juena_rag.schema.vocabulary import check_range  # noqa: E402
from juena_rag.store.rows import chunk_extra, chunk_rows, source_row  # noqa: E402
from fakes import FailingReranker, FakeEmbedder, FakeReranker  # noqa: E402  (juena-rag/tests/fakes.py)


def dump(path: str, data) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / path).write_text(json.dumps(data, indent=1, ensure_ascii=False, default=str) + "\n")
    print(f"  {path}")


def errors_of(exc: ValidationError) -> list[dict]:
    return [{"loc": list(e["loc"]), "type": e["type"], "msg": e["msg"]} for e in exc.errors(include_url=False)]


def case(model, data) -> dict:
    try:
        return {"input": data, "ok": True, "dump": model.model_validate(data).model_dump(mode="json")}
    except ValidationError as exc:
        return {"input": data, "ok": False, "errors": errors_of(exc)}


# ---------------------------------------------------------------------------------------- vocabulary

def vocabulary() -> dict:
    ids = [
        ("kws1-manual", "v3", 0), ("zotero:GLXEN4KX", "3f2a9c1d0b7e4a65", 17), ("ünïcödé/source", "rév", 2),
        ("a\x00b", "c", 1), ("", "", 0), ("zotero:ABCDEFGH", "r", 123456),
    ]
    hashes = ["", "hello", "Ünïcödé — “quotes”", "数学公式", "emoji 🧪", "line\nbreak\r\n", " padded "]
    ranges = [(None, None), (1, None), (None, 2), (3, 2), (2, 2), (1, 5)]

    def range_case(start, end):
        try:
            check_range(start, end, "start_line", "end_line")
            return {"start": start, "end": end, "error": None}
        except ValueError as exc:
            return {"start": start, "end": end, "error": str(exc)}

    return {
        "SCHEMA_VERSION": SCHEMA_VERSION,
        "CHUNK_COLUMNS": sorted(CHUNK_COLUMNS),
        "ChunkKind": ["text", "table", "equation", "code_block"],
        "ArtifactFormat": ["docling-json", "markdown"],
        "chunk_ids": [{"source_id": s, "revision": r, "index": i, "id": derive_chunk_id(s, r, i)} for s, r, i in ids],
        "content_hashes": [{"text": t, "hash": compute_content_hash(t)} for t in hashes],
        "check_range": [range_case(s, e) for s, e in ranges],
        "version": juena_rag.__version__,
    }


# ---------------------------------------------------------------------------------------- models

def models() -> dict:
    src = {"source_id": "zotero:GLXEN4KX", "category": "paper", "revision": "r1"}
    cases = {
        "SourceMetadata": [
            src,
            {**src, "title": "Search-R1", "authors": ["Jin, Bowen"], "artifact_uri": "file:///x/document.md",
             "artifact_format": "markdown", "artifact_hash": "ab" * 32, "parser": "zotero-sdt/pdf-14"},
            {"category": "paper", "revision": "r1"},
            {**src, "source_id": ""},
            {**src, "source_id": " "},
            {**src, "artifact_uri": "file:///x/document.md"},
            {**src, "artifact_uri": ""},
            {**src, "artifact_format": "markdown"},
            {**src, "artifact_format": "pdf"},
            {**src, "authors": "Jin"},
            {**src, "unknown": 1},
        ],
        "Table": [
            {},
            {"column_descriptors": ["a", "b"], "rows": [["1", "2"]], "row_offset": 0, "n_rows": 1},
            {"rows": [["1"]]},
            {"column_descriptors": ["a", "b"], "rows": [["1"]]},
            {"column_descriptors": ["a"], "rows": [[1]]},
        ],
        "Equation": [{}, {"latex": "E=mc^2", "label": "(1)"}, {"latex": "x", "nope": True}],
        "PageProvenance": [
            {"page_no": 3}, {"page_no": "3"}, {"page_no": 3.0}, {"page_no": 3.5}, {},
            {"page_no": 1, "bbox": [1, 2.5, 3, 4]}, {"page_no": 1, "bbox": [1, 2, 3]},
            {"page_no": 1, "charspan": ["1", "2"]}, {"page_no": 1, "bbox": ["a", 2, 3, 4]},
        ],
        "PaperChunk": [
            {"text": "hello"},
            {"text": "   "}, {"text": ""}, {"text": "  "}, {"text": "\x1c\x1d"}, {"text": "﻿"}, {"text": "​"},
            {"text": "t", "chunk_kind": "table"},
            {"text": "t", "chunk_kind": "table", "table": {"column_descriptors": ["a"], "rows": [["1"]]}},
            {"text": "t", "table": {}},
            {"text": "t", "chunk_kind": "equation", "equation": {"latex": "x"}},
            {"text": "t", "chunk_kind": "equation"},
            {"text": "t", "equation": {"latex": "x"}},
            {"text": "t", "chunk_kind": "table", "table": {}, "equation": {}},
            {"text": "t", "chunk_kind": "figure"},
            {"text": "t", "start_line": 3},
            {"text": "t", "end_line": 3},
            {"text": "t", "start_line": 5, "end_line": 3},
            {"text": "t", "start_line": "2", "end_line": 4.0},
            {"text": "t", "heading_path": ["3 Search-R1", "3.1 RL"], "pages": [4, 5],
             "provenance": [{"page_no": 4, "bbox": [108, 700, 504, 650]}], "year": "2025", "doi": "10.1/x",
             "venue": "COLM", "section": "3.1 RL", "source_uri": "zotero://select/library/items/ABCD1234",
             "doc_item_refs": ["#/texts/1"]},
            {"text": "t", "year": 2025.5},
            {"text": "t", "category": "book"},
            {"text": "t", "authors": ["Jin"]},
            {"text": "t", "language": "en", "unknown_field": 1},
        ],
        "BookChunk": [
            {"text": "t", "isbn": "9780000000000", "chapter_title": "Ch 1", "editors": ["Ed"], "publisher": "P"},
            {"text": "t", "category": "paper"},
        ],
        "CodeChunk": [
            {"text": "def f(): pass", "symbol": "f", "start_index": 0, "end_index": 12, "language": "python"},
            {"text": "x", "end_index": 3},
            {"text": "x", "is_doc": "true"},
        ],
    }
    by_name = {"SourceMetadata": SourceMetadata, "Table": Table, "Equation": Equation, "PageProvenance": PageProvenance,
               "PaperChunk": PaperChunk, "BookChunk": BookChunk, "CodeChunk": CodeChunk}
    return {name: [case(by_name[name], data) for data in inputs] for name, inputs in cases.items()}


# ---------------------------------------------------------------------------------------- registry

def registry() -> dict:
    def parse(category, data):
        try:
            return {"category": category, "input": data, "ok": True,
                    "class": type(parse_chunk(category, data)).__name__,
                    "dump": parse_chunk(category, data).model_dump(mode="json")}
        except ValidationError as exc:
            return {"category": category, "input": data, "ok": False, "errors": errors_of(exc)}
        except ValueError as exc:
            return {"category": category, "input": data, "ok": False, "error": str(exc)}

    return {
        "categories": {category: cls.__name__ for category, cls in registered_categories().items()},
        "parse_chunk": [
            parse("paper", {"text": "t", "doi": "10.1/x"}),
            parse("book", {"text": "t", "isbn": "x"}),
            parse("wiki", {"text": "t"}),
            parse("seminar", {"text": "t"}),
            parse("seminar", {"text": "t", "pages": [1]}),
            parse("paper", {"text": " "}),
        ],
    }


# ---------------------------------------------------------------------------------------- boundary

def boundary() -> dict:
    md = {"source_id": "zotero:GLXEN4KX", "category": "paper", "revision": "r1",
          "artifact_uri": "file:///juena/documents/zotero_GLXEN4KX/r1/document.md", "artifact_format": "markdown"}
    bare = {"source_id": "zotero:GLXEN4KX", "category": "paper", "revision": "r1"}
    docling = {**md, "artifact_format": "docling-json", "artifact_uri": "file:///x/document.json"}

    def batch(data):
        return case(ChunkBatch, data)

    def search(data):
        return case(SearchRequest, data)

    return {
        "ChunkBatch": [
            batch({"source": md, "chunks": [{"text": "a", "pages": [1], "start_line": 1, "end_line": 3}]}),
            batch({"source": md, "chunks": []}),
            batch({"source": md, "chunks": [], "mode": "upsert"}),
            batch({"source": bare, "chunks": [{"text": "a", "pages": [1]}]}),
            batch({"source": bare, "chunks": [{"text": "a", "doc_item_refs": ["#/texts/0"]}]}),
            batch({"source": bare, "chunks": [{"text": "a", "provenance": [{"page_no": 2, "bbox": [1, 2, 3, 4]}]}]}),
            batch({"source": md, "chunks": [{"text": "a", "doc_item_refs": ["#/texts/0"]}]}),
            batch({"source": docling, "chunks": [{"text": "a", "doc_item_refs": ["#/texts/0"], "pages": [1]}]}),
            batch({"source": {**bare, "category": "seminar"}, "chunks": [{"text": "a"}]}),
            batch({"source": bare, "chunks": [{"text": "a", "isbn": "x"}]}),
            batch({"source": {**bare, "category": "book"}, "chunks": [{"text": "a", "isbn": "x", "editors": ["E"]}]}),
            batch({"source": md, "chunks": [{"text": "a"}, {"text": " "}]}),
            batch({"source": md, "chunks": [{"text": "a"}], "mode": "merge"}),
        ],
        "SearchRequest": [
            search({"query": "q"}),
            search({"query": "q", "sources": ["a"], "categories": ["paper"], "chunk_kinds": ["text"], "k": 10, "n": 3, "rerank": True}),
            search({"query": ""}),
            search({"query": "q", "k": 0}),
            search({"query": "q", "n": -1}),
            search({"query": "q", "rerank_candidates": 5}),
        ],
    }


# ---------------------------------------------------------------------------------------- rows

def rows() -> dict:
    source = SourceMetadata(source_id="zotero:GLXEN4KX", category="paper", revision="r1", title="Search-R1",
                            authors=["Jin, Bowen", "Zeng, Hansi"], artifact_uri="file:///x/document.md",
                            artifact_format="markdown", artifact_hash="ab" * 32, parser="zotero-sdt/pdf-14")
    chunks = [
        PaperChunk(text="first", heading_path=["Abstract"], pages=[1], start_line=1, end_line=4,
                   provenance=[PageProvenance(page_no=1, bbox=(108, 700.5, 504, 650))], year=2025, section="Abstract",
                   source_uri="zotero://select/library/items/ABCD1234"),
        PaperChunk(text="table chunk", chunk_kind="table",
                   table=Table(column_descriptors=["a", "b"], rows=[["1", "2"]]), language="en"),
        PaperChunk(text="equation", chunk_kind="equation", equation=Equation(latex="x^2"), doi=None, venue="COLM"),
    ]
    batch = ChunkBatch(source=source, chunks=chunks)
    vectors = [[0.1 * (i + 1)] * 4 for i in range(len(chunks))]
    return {
        "source": source.model_dump(mode="json"),
        "chunks": [c.model_dump(mode="json") for c in chunks],
        "extras": [chunk_extra(c) for c in chunks],
        "rows": json.loads(json.dumps(chunk_rows(batch, vectors, "fake-embedder"), default=str)),
        "source_row": source_row(source),
        "vectors": vectors,
    }


# ---------------------------------------------------------------------------------------- document revision

def document_revisions() -> list[dict]:
    """juena-rag's proposed document revision (docs/execution-plan-documents/REVISIONS-AND-ARTIFACTS.md),
    computed here exactly as that document's code does; juena-rag has not built it yet."""

    def revision(markdown: bytes, chunking: dict) -> str:
        content = hashlib.sha256(markdown).hexdigest()
        settings = json.dumps(chunking, sort_keys=True, separators=(",", ":"))
        return hashlib.sha256(f"{content}\x00{settings}".encode()).hexdigest()[:16]

    chunkings = [{"max_tokens": 512, "tokenizer": "Qwen/Qwen3-Embedding-8B@1d8ad4ca9b3dd8059ad90a75d4983776a23d44af",
                  "chunker": "zotero-sdt/1"}, {"max_tokens": 256}, {"b": 1, "a": [1, "ü"], "c": {"z": None, "y": True}}]
    texts = ["", "# Title\n\nText.\n", "Ünïcödé — 数学 🧪\n"]
    return [{"markdown": t, "chunking": c, "revision": revision(t.encode("utf-8"), c)} for t in texts for c in chunkings]


# ---------------------------------------------------------------------------------------- JSON Schema

def schemas() -> dict:
    names = ["SourceMetadata", "Table", "Equation", "PageProvenance", "Chunk", "LayoutChunk", "PaperChunk", "BookChunk",
             "CodeChunk", "ManualChunk", "ReportChunk", "DatasetChunk", "PresentationChunk", "WikiChunk", "SourceRow",
             "ChunkRow", "SearchHit", "SearchResult"]
    out = {name: (getattr(schema_models, name, None) or getattr(schema_registry, name)).model_json_schema() for name in names}
    out["ChunkBatch"] = ChunkBatch.model_json_schema()
    out["SearchRequest"] = SearchRequest.model_json_schema()
    return out


# ---------------------------------------------------------------------------------------- search

def search() -> dict | None:
    dsn = os.environ.get("JUENA_RAG_TEST_DSN")
    if not dsn:
        print("  search.json kept as it is: set JUENA_RAG_TEST_DSN to regenerate it against pgvector")
        return None
    import psycopg
    from psycopg.conninfo import make_conninfo

    from juena_rag.store.pgvector import Store
    from juena_rag.store.schema import apply_ddl

    dim = 32
    # A database of its own: apply_ddl refuses when `sources`/`chunks` are visible on the search path,
    # and the database the DSN names may hold a real index.
    database = f"juena_rag_fixtures_{uuid4().hex[:8]}"
    admin = psycopg.connect(dsn, autocommit=True)
    admin.execute(f'CREATE DATABASE "{database}"')
    scoped = make_conninfo(dsn, dbname=database)
    try:
        with psycopg.connect(scoped) as conn:
            apply_ddl(conn, dimension=dim, create_extension=True)
        embedder = FakeEmbedder(dimension=dim)
        store = Store(scoped, embedder=embedder, reranker=FakeReranker("alpha"), k=100, n=5)
        words = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"]
        sources = [
            ("zotero:AAAA0001", "paper", "r1", [("text", w) for w in words]),
            ("zotero:BBBB0002", "paper", "r1", [("table", w) for w in words[:4]] + [("text", w) for w in words[4:]]),
            ("zotero:CCCC0003", "book", "r1", [("equation", w) for w in words[:3]] + [("text", w) for w in words[3:]]),
        ]
        batches = []
        for source_id, category, revision, items in sources:
            chunks = []
            for i, (kind, word) in enumerate(items):
                extra = {"table": {"column_descriptors": ["c"], "rows": [[word]]}} if kind == "table" else {}
                extra |= {"equation": {"latex": word}} if kind == "equation" else {}
                chunks.append({"text": f"{word} chunk {i} of {source_id}", "chunk_kind": kind, "pages": [i + 1], **extra})
            meta = {"source_id": source_id, "category": category, "revision": revision, "title": f"Title {source_id}",
                    "artifact_uri": f"file:///juena/{source_id}/{revision}/document.md", "artifact_format": "markdown"}
            batch = ChunkBatch.model_validate({"source": meta, "chunks": chunks})
            store.replace_source(batch)
            batches.append(json.loads(batch.model_dump_json()))

        def hits(result):
            return {
                "hits": [{"chunk_id": h.chunk_id, "source_id": h.source_id, "chunk_index": h.chunk_index,
                          "distance": h.distance, "rerank_score": h.rerank_score} for h in result.hits],
                "sources": sorted(s.source_id for s in result.sources),
                "reranked_by": result.reranked_by,
                "rerank_error": result.rerank_error,
            }

        queries = ["alpha chunk", "something about theta", "beta table", "nothing in particular", "zeta 4"]
        scenarios = []
        for q in queries:
            scenarios.append({"query": q, "args": {}, "result": hits(store.search(q))})
            scenarios.append({"query": q, "args": {"n": 3}, "result": hits(store.search(q, n=3))})
            scenarios.append({"query": q, "args": {"sources": ["zotero:BBBB0002"]}, "result": hits(store.search(q, sources=["zotero:BBBB0002"]))})
            scenarios.append({"query": q, "args": {"categories": ["book"]}, "result": hits(store.search(q, categories=["book"]))})
            scenarios.append({"query": q, "args": {"chunk_kinds": ["table", "equation"]}, "result": hits(store.search(q, chunk_kinds=["table", "equation"]))})
            scenarios.append({"query": q, "args": {"sources": []}, "result": hits(store.search(q, sources=[]))})
            scenarios.append({"query": q, "args": {"rerank": True, "n": 4}, "result": hits(store.search(q, rerank=True, n=4))})
        store.reranker = FailingReranker()
        scenarios.append({"query": "alpha chunk", "args": {"rerank": True}, "reranker": "failing", "result": hits(store.search("alpha chunk", rerank=True))})
        store.reranker = FakeReranker("alpha")
        refusals = []
        for args in ({"n": 6, "k": 5},):
            try:
                store.search("x", **args)
            except ValueError as exc:
                refusals.append({"args": args, "error": str(exc)})

        # A new revision with fewer chunks replaces the old one entirely.
        smaller = ChunkBatch.model_validate({**batches[0], "source": {**batches[0]["source"], "revision": "r2"}, "chunks": batches[0]["chunks"][:3]})
        store.replace_source(smaller)
        after_replace = {
            "list_sources": [{"source_id": s.source_id, "active_revision": s.active_revision, "chunk_count": s.chunk_count} for s in store.list_sources()],
            "structure_r1": (s.source_id if (s := store.get_structure("zotero:AAAA0001", revision="r1")) else None),
            "structure_r2": (s.source_id if (s := store.get_structure("zotero:AAAA0001", revision="r2")) else None),
            "structure_any": (s.active_revision if (s := store.get_structure("zotero:AAAA0001")) else None),
            "status": store.status().model_dump(mode="json"),
            "search_alpha": hits(store.search("alpha chunk")),
        }
        deleted = {"delete_source": store.delete_source("zotero:CCCC0003"), "again": store.delete_source("zotero:CCCC0003"),
                   "status": store.status().model_dump(mode="json")}
        store.close()
        return {
            "dimension": dim,
            "embedder": {"model": embedder.metadata.model},
            "vectors": {text: embedder.embed_query(text) for text in
                        [c["text"] for b in batches for c in b["chunks"]] + queries},
            "batches": batches,
            "scenarios": scenarios,
            "refusals": refusals,
            "after_replace": after_replace,
            "after_delete": deleted,
        }
    finally:
        admin.execute(f'DROP DATABASE IF EXISTS "{database}" WITH (FORCE)')
        admin.close()


def main() -> None:
    print(f"juena-rag {juena_rag.__version__} at {PINNED[:7]} → {OUT.relative_to(ROOT)}/")
    dump("vocabulary.json", vocabulary())
    dump("models.json", models())
    dump("registry.json", registry())
    dump("boundary.json", boundary())
    dump("rows.json", rows())
    dump("document_revision.json", document_revisions())
    dump("schemas.json", schemas())
    result = search()
    if result is not None:
        dump("search.json", result)


if __name__ == "__main__":
    main()
