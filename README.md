# JüNA-Zotero

A research assistant for your Zotero library: ask about a paper beside its PDF, or about a collection
or your whole library, and get answers from your indexed papers with citations that open the page.

It is a Zotero 10 plugin and nothing else. There is no server, database or Docker to run: the plugin
indexes your PDFs, searches them and runs the agent inside Zotero, and stores everything in
Zotero's data folder. The only setting it needs is a **Helmholtz Blablador API key**.

It never changes your library on its own. Only two things write, and only when you click them:
**Save as note** and **Highlight in PDF**.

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

## Install

1. **Zotero 10** is required: the plugin indexes PDFs with Zotero's own text extraction, which Zotero
   7 to 9 do not have.
2. Download
   **[juena-zotero.xpi](https://github.com/neutron-simlab/juena-zotero/releases/latest/download/juena-zotero.xpi)**,
   the latest release (every version is on the
   [Releases](https://github.com/neutron-simlab/juena-zotero/releases) page). In Firefox, right-click
   the link and save it, or Firefox tries to install it as a Firefox add-on. In Zotero, choose
   Tools → Plugins → the gear menu → **Install Plugin From File**, and pick the file. Zotero updates it
   by itself when a new release comes out.
3. Open Zotero's Settings → **JüNA** (or ⚙ in the panel), paste your **Blablador API key**, press
   **Test**, then **Save**. Get a key at helmholtz-blablador.fz-juelich.de.
4. Index papers: **Index this paper** in the panel, **Index with JüNA** on a collection, or the
   window's Indexing tab.

## In Zotero

- **Panel:** the JüNA section in the item pane, beside the PDF in a reader tab. Its header has:
  - a **Paper / Library** switch;
  - **↗** to open the window;
  - **⚙** to open settings;
  - a progress pill while indexing runs;
  - **Related** papers.
- **Window** (Tools → JüNA → Paper Chat / Library Chat / Indexing…):
  - **Paper chat** follows the paper in the active reader tab; 📌 pins it to one paper.
  - **Library chat** shows collections and past chats on the left.
  - **Indexing** shows the live job, per-collection counts, the skipped list with **Index anyway**,
    and errors.
- **Collection menu:** **Chat with this collection**, **Index with JüNA**.
- **Item list column "JüNA":** ● indexed, ○ not yet, ⏭ too long. Turn it on like any other column.
- **Selected text in a PDF:** the popup offers **Ask JüNA**, **Explain**, **Define** and
  **Translate**. The translation language is set in settings.
- **Settings → JüNA:**
  - chat defaults: thinking level, web search, translation language;
  - **Language model:** the Blablador key (kept in Zotero's password store), the **Models** JüNA
    offers (the one you pick is the default), and the endpoint;
  - **Indexing:** the page limit;
  - **Web search:** a Tavily key, optional.

  Saving takes effect at once.

## Chatting

- **Scope:** one paper, several papers, a collection, or the whole library.
  - Type **@** to add papers.
  - The agent is told the scope, the paper's title and the page you are on.
- **Figures:** paste a screenshot, drop an image, or use 📎. Images are downscaled and sent with that
  message. Models that cannot see images are marked.
- **Thinking level**, per message:

  | | Quick | Balanced | Deep |
  |---|---|---|---|
  | Model reasoning | off | on | on, high |
  | How it works | one or two searches, short answer | searches and reads as needed | plans, searches widely, reads around hits, checks each claim, ends with **Evidence gaps** |
  | Tool calls | 4 per answer | 12 per answer | 40 per round, up to 4 rounds |
  | Web search | no | if 🌐 is on | if 🌐 is on (on by default) |

- **Models** (Blablador), per message: DeepSeek V4.1 Flash at HZDR (the default), Kimi K3.1 Pro,
  Qwen3.8 Flash Next, MiMo V2.6 Pro, GPT-OSS 120B (fast, no images). Each model's own reasoning
  switch is set per level.
- **Citations** read `(Smith 2020, p. 4)`.
  - Clicking one opens the PDF and highlights the passage: the index keeps where each passage is on
    its page.
  - **What the answer used** lists the cited passages under each answer, each with its section and
    opening text.
  - **Highlight in PDF** adds those passages to their PDFs as yellow highlights tagged **JüNA**. The
    same passage is never highlighted twice. To find or remove them all, filter the annotations by
    the tag.
- **Related papers:** references, citing papers and similar work from OpenAlex. A paper already in
  your library is selected there; any other opens its DOI.
- **Notes:** **Save as note** on an answer, or **Save chat as note**. In paper chat the note goes
  under the paper; in library chat it is a standalone note. Citations in the note open the page.
- **Also:** quick actions (Summarize, Key findings, Methods, Limitations, Explain this figure, Compare
  in a table, …) and **/** for the same; math rendered with KaTeX; export as Markdown; **↑** recalls
  your last question.
- **History** is kept per paper, plus one list for library chats.
- **Long chats** are trimmed for the model in two steps, so the answer in progress always keeps its
  evidence:
  - Past about 100k tokens, the search results of *earlier* answers are blanked.
  - Past about 150k tokens or 150 messages, the chat is compacted with deepagents' summarizer when
    the next question starts, never mid-answer.

  The full history stays visible; the compacted turns are kept in the chat's own folder (see
  [Your data](#your-data)).
- **Budgets:**
  - **Quick and Balanced:** when an answer has used its tool calls, further searches are refused
    and the model answers from what it found. A Balanced answer that ran out offers **Go deeper**.
  - **Deep** works in rounds. At the end of a round it writes a progress report (**Found so far**
    with citations, **Still open**, **Next round**) and asks how to continue: **Continue
    researching**, **Answer now**, or **Focus on …**. You can also type your own direction. The run
    waits for you, also across a Zotero restart, and then picks up exactly where it stopped.
- **Clarifying questions:** at any level, the agent may ask you to choose before it starts, for
  example which part of a large collection to compare.
- **Output limit:** an answer that hits the 16k-token limit (reasoning included) says it was cut off.

## What the agent can do

| Tool | What it does |
| --- | --- |
| `list_collections` | Lists collections with their item counts |
| `library_search` | Searches items with Zotero's own search, in the chat's collection or the whole library |
| `library_read` | Reads one item: metadata, abstract, notes, your PDF annotations, attachments |
| `library_retrieve` | Searches the text of indexed PDFs in the chat's scope, reranked, and returns passages with citation links |
| `library_survey` | For questions across many papers: the same vector search, answered per paper (best first), each with its closest passage, so the agent knows which papers to read |
| `paper_read` | Shows an indexed paper's outline, or the text of chosen pages |
| `web_search`, `web_read` | Tavily search and page reading. Offered only with a Tavily key, when the message allows web search |
| `ask_user` | Asks you a question with a few options, and waits for the answer |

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

**Which PDFs:** PDFs with more than **50 pages** are skipped before extraction (mostly books and long
reports, which crowd papers out of search). Use **Index anyway** for one, or change the limit in
settings (`0` = no limit). Skipped PDFs are remembered. A paper opened in Zotero while a collection
is being indexed is indexed next.

## Your data

Everything stays in Zotero's data folder, under `juena/`:

| Where | What |
| --- | --- |
| `juena/juena.sqlite` | The index (chunks and vectors), chats and their checkpoints, index state, history lists |
| `juena/documents/<source>/<revision>/document.md` | The text of each indexed paper, as indexed |
| `juena/conversations/<chat>/` | The summarized part of long chats; deleted with the chat |
| `juena/uploads/` | Images attached to messages |

The keys are in Zotero's password store (encrypted with your primary password, if you set one); the
other settings are Zotero prefs under `extensions.juena-zotero.*`.

**What leaves your computer:** your messages, the passages the agent reads and the text of the PDFs
you index go to Blablador (Forschungszentrum Jülich's model service), which answers, embeds and
reranks. Related papers ask OpenAlex about the paper's DOI or title. With a Tavily key, web searches
go to Tavily. Nothing else is sent anywhere.

## Develop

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

**Build:**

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

**Tests:**

```bash
cd frontend && npm test && npm run typecheck
```

They need neither Zotero nor Blablador. They include LangGraph's checkpointer conformance suite, and
the TypeScript ports of the Python version's tests. Two parity tests also run when the local data in
`.data/parity` is present: identical chunks to the reference chunker on 223 papers, and the same
top-20 search results as juena-rag's pgvector store on 36 questions.

## Releases

Work happens on `development`; `main` holds what is released.

- **Every push to `development`, and every pull request,** is tested and built by CI
  (`.github/workflows/ci.yml`). The built plugin stays attached to the run for 14 days, to try a
  change before it is released.
- **To release,** raise `version` in `frontend/apps/zotero/package.json` on `development` (say 0.1.0
  → 0.1.1), then merge `development` into `main`. The release workflow
  (`.github/workflows/release.yml`) tests and builds, tags `v0.1.1`, and publishes a GitHub Release
  with `juena-zotero.xpi` and `updates.json`. A merge that keeps the version publishes nothing.
- **Download link** for a website, always the newest release:
  `https://github.com/neutron-simlab/juena-zotero/releases/latest/download/juena-zotero.xpi`.
  One version: `https://github.com/neutron-simlab/juena-zotero/releases/download/v0.1.1/juena-zotero.xpi`.
- **Updates:** release builds point Zotero at
  `https://github.com/neutron-simlab/juena-zotero/releases/latest/download/updates.json`, so installed
  copies update themselves. These links work without a GitHub login only while the repository is
  public.

## Known limitations

- **Zotero 10 only**, and the **user library** only (not group libraries).
- **Writes:** only Save as note and Highlight in PDF, both when you click them. The agent cannot tag,
  import, annotate or edit.
- **The model's thinking text is not shown;** the chat shows "Thinking…" instead.
- **Tables** are chunked as text, not as juena-rag `Table` chunks; scanned PDFs without a text layer
  have no text to index.
- **Scope:** a collection means its own top-level items, not its subcollections. With several
  collections selected in Zotero, library chat covers the whole library, and the collection menu's
  JüNA items are hidden.
- **Missing files:** PDFs not on this computer are reported as failed.
- **One index job at a time;** closing Zotero stops it, and starting it again skips what is done.

The Python version of JüNA-Zotero (a server on juena-core with Postgres, Docling and Docker, and
a web app) was retired when everything moved into the plugin.

## License

[MIT](LICENSE), © 2026 JCNS Neutron SimLab, like juena-rag and juena-core.

The JüNA name and logo are not covered by the MIT license.

The plugin ships software by others, each under its own license: about 120 npm packages (MIT, ISC,
Apache-2.0) and the Qwen3 tokenizer (Apache-2.0). The build lists them, with their license texts,
in `THIRD_PARTY_NOTICES.txt` inside the `.xpi`.
