# Developing JüNA-Zotero

How the plugin works inside, how to build and test it, and how releases are made. For what it does
and how to use it, see the [README](README.md).

## Architecture

The plugin indexes PDFs, searches them and runs the agent inside Zotero, and stores everything in
Zotero's data folder. There is no server.

```mermaid
flowchart LR
    UI["Panel, JüNA window,<br/>Settings → JüNA"] -->|"JSON, per window"| E["Engine<br/>one per Zotero, in a hidden window"]
    E -->|"Zotero's JavaScript API"| Z["Your library and PDFs"]
    E -->|"Zotero.SDT: the PDF's structured text"| Z
    E --> DB[("juena.sqlite<br/>index, chats, state")]
    E --> MD["documents/…/document.md<br/>one per indexed paper"]
    E --> B["Blablador<br/>chat, embeddings, reranker"]
    E -.->|"related papers"| OA["OpenAlex"]
    E -.->|"web search, with a key"| T["Tavily"]
```

The Python version of JüNA-Zotero (a server on juena-core with Postgres, Docling and Docker, and a
web app) was retired when everything moved into the plugin.

## How papers are indexed

Each PDF goes through juena-rag's documented route for documents, with Zotero's text extraction in
place of Docling:

1. **Extract:** Zotero's structured document text (`Zotero.SDT`), made current first.
2. **Write `document.md`:** headings, paragraphs, lists, captions, tables (as text) and equations in
   reading order, with `<!-- page N -->` before each page. Running headers and footers and the text
   inside figures are left out. The agent's `paper_read` reads this file.
3. **Revision:** a hash of `document.md` and the chunker's settings. Re-indexing an unchanged paper
   is a quick check; a changed one is indexed again.
4. **Chunk:** at most 512 tokens of the embedding model (Qwen3), the heading in front, references and
   acknowledgments left out. Tokenizing and chunking run in a background worker, so Zotero stays
   responsive.
5. **Store:** embedded with Blablador and stored with juena-rag's two-stage search (sign bits, then
   cosine, then Blablador's reranker), each chunk with its lines in `document.md`, its pages and its
   boxes on the page.

Citations carry the index revision: if a paper was re-indexed and the passage changed, the citation
is marked as changed instead of highlighting other text. Deleting a PDF in Zotero removes its chunks,
vectors and `document.md` (a Zotero notifier, plus a sweep at start-up, which removes nothing when
more than a quarter of the index seems gone at once); a PDF in the trash is hidden from every scope.

## What the agent can do

| Tool | What it does |
| --- | --- |
| `list_collections` | Lists collections with their item counts |
| `library_search` | Searches items with Zotero's own search, in the chat's collection or the whole library |
| `library_read` | Reads one item: metadata, abstract, notes, your PDF annotations, attachments |
| `library_retrieve` | Searches the text of indexed PDFs in the chat's scope, reranked, and returns passages with citation links |
| `library_survey` | For questions across many papers: the same vector search, answered per paper (best first), each with its closest passage, so the agent knows which papers to read |
| `paper_read` | Shows an indexed paper's outline, or the text of chosen pages |
| `request_access` | Asks you to allow one paper outside the chat's scope; the agent may use it only after you click **Allow** |
| `web_search`, `web_read` | Tavily search and page reading. Offered only with a Tavily key, when the message allows web search |
| `ask_user` | Asks you a question with a few options, and waits for the answer |

Every library tool checks the chat's scope, reading by item key included. Approvals from
`request_access` are kept per chat.

**Budgets per thinking level:**

| | Quick | Balanced | Deep |
|---|---|---|---|
| Model reasoning | off | on | on, high |
| Tool calls | 4 per answer | 12 per answer | 40 per round, up to 4 rounds |

When an answer has used its tool calls, further searches are refused and the model answers from what
it found. An answer that hits the 16k-token output limit (reasoning included) says it was cut off.

**Long chats** are trimmed for the model in two steps, so the answer in progress always keeps its
evidence:

- Past about 100k tokens, the search results of *earlier* answers are blanked.
- Past about 150k tokens or 150 messages, the chat is compacted with deepagents' summarizer when the
  next question starts, never mid-answer. The compacted turns are kept in the chat's own folder.

## Stored files

Everything is in Zotero's data folder, under `juena/`:

| Where | What |
| --- | --- |
| `juena/juena.sqlite` | The index (chunks and vectors), chats and their checkpoints, index state, history lists, scope approvals |
| `juena/documents/<source>/<revision>/document.md` | The text of each indexed paper, as indexed |
| `juena/conversations/<chat>/` | The summarized part of long chats; deleted with the chat |
| `juena/uploads/` | Images attached to messages; deleted with the last chat that used them |

The keys are in Zotero's password store (encrypted with the primary password, if one is set); the
other settings are Zotero prefs under `extensions.juena-zotero.*`. The Blablador endpoint is fixed
(`https://api.blablador.fz-juelich.de/v1`) and is not a setting.

**Connect Blablador** follows Blablador's
[key request flow](https://helmholtzai-fzj.github.io/blablador-token-generator/app-integration/) at
`https://token.blablador.fz-juelich.de`. The engine waits for the approval and saves the key, so the
Settings window may be closed meanwhile; restarting Zotero ends an open request.

**Page size.** `juena.sqlite` uses 8 KiB pages. Each vector is 16 KiB, and on Firefox's default
32 KiB pages only one passage fits per page. On a 6,225-passage index, 8 KiB pages took the file from
201 to 116 MiB and the first search after opening from 63 to 34 ms, with identical search results.
An older file is rewritten once by `VACUUM` when it is opened, before WAL is turned on; the rewrite is
all or nothing and is tried again on the next open if it fails
([`packages/sqlite/src/index.ts`](frontend/packages/sqlite/src/index.ts)).

## Repository layout

The plugin is a set of npm workspaces in `frontend/`:

```
frontend/
  packages/client     the Client interface every view uses, the stream events, the shared types
  packages/chat       the chat (header, composer, messages, sources), chat list, collection tree, index panel
  packages/settings   the settings form of Settings → JüNA
  packages/core       the juena-core capabilities used here, on LangChain.js: models, ask_user, stream
                      events, the SQLite checkpointer, chats; and the shims that run LangChain in Zotero
  packages/rag        juena-rag in TypeScript, pinned to a juena-rag commit (see its JUENA_RAG.md)
  packages/sqlite     one SQLite interface: Zotero's (Firefox's Sqlite.sys.mjs), node:sqlite in tests
  packages/engine     the engine: library, parsing, indexing, the agent, the services the views call
  apps/zotero         the plugin: bootstrap, the views, the engine client, the build (esbuild → .xpi)
tools/rag-fixtures    generates packages/rag's test fixtures from juena-rag itself
```

## Build

```bash
cd frontend && npm install
```

```bash
npm run build:zotero
```

The plugin is `frontend/apps/zotero/build/juena-zotero.xpi`. The build bundles the Qwen3
tokenizer (downloaded once into `apps/zotero/.cache/`).

**Dev builds** (`npm run build:dev` in `frontend/apps/zotero`) add a test harness on Zotero's local
server (`/juena-dev/…`, behind a secret header) and probes that run inside Zotero, and read a
Blablador key from `.env` (see `.env.example`) for them. Install a dev build by pointing a proxy file
in your Zotero profile's `extensions/` folder at `frontend/apps/zotero/build/addon/`; then
`dev/reload.sh` rebuilds and reloads it, and `dev/probe.sh <name>` runs a probe. A release build
refuses to contain any of this.

## Tests

```bash
cd frontend && npm test && npm run typecheck
```

They need neither Zotero nor Blablador. They include LangGraph's checkpointer conformance suite, and
the TypeScript ports of the Python version's tests. Two parity tests also run when the local data in
`.data/parity` is present: identical chunks to the reference chunker on 223 papers, and the same
top-20 search results as juena-rag's pgvector store on 36 questions.

## Releases

Work happens on `development`; `main` holds what is released. The README on `main` is the project's
front page, so it must describe the latest release: merge into `main` only together with a release.

- **Every push to `development`, and every pull request,** is tested and built by CI
  (`.github/workflows/ci.yml`). The built plugin stays attached to the run for 14 days, to try a
  change before it is released.
- **Changes** go under **Unreleased** in [CHANGELOG.md](CHANGELOG.md) as they are made.
- **To release,** raise `version` in `frontend/apps/zotero/package.json` on `development` (say 0.1.0
  → 0.1.1) and rename **Unreleased** in the changelog to that version, then merge `development` into
  `main`. The release workflow (`.github/workflows/release.yml`) tests and builds, tags `v0.1.1`, and
  publishes a GitHub Release with `juena-zotero.xpi` and `updates.json`. A merge that keeps the
  version publishes nothing.
- **Download link** for a website, always the newest release:
  `https://github.com/neutron-simlab/juena-zotero/releases/latest/download/juena-zotero.xpi`.
  One version: `https://github.com/neutron-simlab/juena-zotero/releases/download/v0.1.1/juena-zotero.xpi`.
- **Updates:** release builds point Zotero at
  `https://github.com/neutron-simlab/juena-zotero/releases/latest/download/updates.json`, so installed
  copies update themselves. These links work without a GitHub login only while the repository is
  public.
- **Operating systems.** CI tests and builds on Linux (x64), Windows (x64) and macOS (Apple silicon),
  and the plugin ships no platform-specific code, so a release needs no check by hand on each system.
  Merge into `main` only when all three pass. CI does not open Zotero; to check the installed plugin,
  use the `.xpi` in a fresh Zotero 10 profile, on any system:
  1. Install it; Settings → JüNA shows; press **Connect Blablador**, approve in the browser, then **Test**.
  2. Restart Zotero: the key is still saved (the password store works).
  3. Index a small collection; the item list's JüNA column shows ● for the indexed papers.
  4. Chat about a paper at each level (Quick, Balanced, Deep); stop one answer midway.
  5. Click a citation: the PDF opens at the page with the passage highlighted; **Highlight in PDF**
     adds it once; **Save as note** works.
  6. Restart Zotero: chats, the index and a pending question survive.
  7. Switch Zotero to dark mode: the JüNA icons stay visible.
  8. Update from the previous release with an index in place: the chats and the index still work,
     and Zotero's debug output shows the one-time `juena.sqlite: 32768-byte pages → 8192` line.

  When a platform passes, add it to **Tested platforms** in the README.
