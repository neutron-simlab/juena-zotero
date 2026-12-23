# JüNA-Zotero

A research assistant for your Zotero library: ask about a paper beside its PDF, or about a collection
or your whole library, and get answers from your indexed papers with citations that open the page.

It is a Zotero 10 plugin and nothing else. There is no server, database or Docker to run: the plugin
indexes your PDFs, searches them and runs the assistant inside Zotero. The only thing it needs is your
**Helmholtz Blablador** account.

It never changes your library on its own. Only two things write, and only when you click them:
**Save as note** and **Highlight in PDF**.

## System requirements

- **Zotero 10 desktop.** Earlier versions cannot be used: the plugin indexes PDFs with Zotero's own
  text extraction, which Zotero 7 to 9 do not have. Zotero itself runs on macOS 10.15 or later,
  Windows 10 or later, and Linux ([Zotero's system requirements](https://www.zotero.org/support/system_requirements)).
- **Tested platforms:** the installed plugin has been checked on macOS (Apple silicon) and Debian
  Linux (ARM64). On Windows, Linux x64 and Intel Macs it is built and tested automatically, but not
  yet checked as an installed plugin.
- **Internet access and a Blablador account.** You can sign in to Blablador with your university
  account. JüNA gets its key from there once you approve it; a key is valid for at most a year. To
  create a key yourself, follow [Blablador's API key guide](https://sdlaml.pages.jsc.fz-juelich.de/ai/guides/blablador_api_access/).
- **PDFs on this computer with selectable text.** Scanned PDFs without a text layer cannot be
  indexed. The index takes disk space in Zotero's data folder, growing with the number and length of
  the papers you index.

## Install and try it

1. **Download**
   **[juena-zotero.xpi](https://github.com/neutron-simlab/juena-zotero/releases/latest/download/juena-zotero.xpi)**,
   the latest release. In Firefox, right-click the link and save it, or Firefox tries to install it
   as a Firefox add-on. Every version, and what changed in each, is on the
   [Releases](https://github.com/neutron-simlab/juena-zotero/releases) page and in the
   [changelog](CHANGELOG.md).
2. **Install it:** in Zotero, choose Tools → Plugins → the gear menu → **Install Plugin From File**,
   and pick the file. Zotero updates it by itself when a new release comes out.
3. **Connect Blablador:** open Zotero's Settings → **JüNA** and press **Connect Blablador**. Your
   browser opens Blablador's page: sign in, check that it shows the same code as Zotero, and choose
   **Approve**. If you already have a key, paste it instead, press **Test**, then **Save**.
4. **Index one paper:** open a PDF in Zotero. In the item pane beside it, the **JüNA** section shows
   **Index this paper**; click it and wait until the paper is indexed.
5. **Ask a question** in the same section, for example *What are the main findings?*
6. **Click a citation** in the answer, such as `(Smith 2020, p. 4)`. The PDF opens at that page with
   the passage highlighted: that is where the answer came from.

To index more, right-click a collection and choose **Index with JüNA**, or use the Indexing tab of
the JüNA window.

## Using JüNA

### In Zotero

- **Panel:** the JüNA section in the item pane, beside the PDF in a reader tab. In the library it
  appears when one item is selected; with a collection selected and no item, Zotero shows only its
  item count there, so right-click the collection instead. Its header has:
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
- **Right-click a collection:** **Chat with this collection** opens the JüNA window on that
  collection; **Index with JüNA** indexes its PDFs.
- **Item list column "JüNA":** ● indexed, ○ not yet, ⏭ too long. Turn it on like any other column.
- **Selected text in a PDF:** the popup offers **Ask JüNA**, **Explain**, **Define** and
  **Translate**. The translation language is set in settings.
- **Settings → JüNA:**
  - chat defaults: thinking level, web search, translation language;
  - **Language model:** the Blablador connection (its key is kept in Zotero's password store), and
    the **Models** JüNA offers (the one you pick is the default);
  - **Indexing:** the page limit;
  - **Web search:** a Tavily key, optional.

  Saving takes effect at once.

### Which PDFs are indexed

PDFs with more than **50 pages** are skipped (mostly books and long reports, which crowd papers out
of search). Use **Index anyway** for one, or change the limit in settings (`0` = no limit). Skipped
PDFs are remembered. A paper opened in Zotero while a collection is being indexed is indexed next.
Re-indexing an unchanged paper is a quick check.

### Chatting

- **Scope:** one paper, several papers, a collection, or the whole library.
  - Type **@** to add papers.
  - The assistant is told the scope, the paper's title and the page you are on.
  - It stays inside the scope. To read a paper outside it, it asks you first, and uses that paper
    only if you click **Allow**.
- **What the assistant does:** searches your library with Zotero's search; reads an item's metadata,
  abstract, notes and your PDF annotations; searches the text of your indexed PDFs and reads their
  pages; and, if you allow it, searches the web.
- **Figures:** paste a screenshot, drop an image, or use 📎. Images are downscaled and sent with that
  message. Models that cannot see images are marked. Images in answers load only when you click them.
- **Thinking level**, per message:

  | | Quick | Balanced | Deep |
  |---|---|---|---|
  | How it works | one or two searches, short answer | searches and reads as needed | plans, searches widely, reads around hits, checks each claim, ends with **Evidence gaps** |
  | Web search | no | if 🌐 is on | if 🌐 is on (on by default) |

  - A Balanced answer that ran out of searches offers **Go deeper**.
  - **Deep** works in rounds. At the end of a round it writes a progress report (**Found so far**
    with citations, **Still open**, **Next round**) and asks how to continue: **Continue
    researching**, **Answer now**, or **Focus on …**. You can also type your own direction. The run
    waits for you, also across a Zotero restart, and then picks up exactly where it stopped.
  - At any level, the assistant may ask you to choose before it starts, for example which part of a
    large collection to compare.
- **Models** (Blablador), per message: DeepSeek V4.1 Flash at HZDR (the default), Kimi K3.1 Pro,
  Qwen3.8 Flash Next, MiMo V2.6 Pro, Muse Glimmer 1.5 30B. If the one you picked is busy or down,
  DeepSeek V4.1 Flash writes the answer instead, and the answer says so.
- **Citations** read `(Smith 2020, p. 4)`.
  - Clicking one opens the PDF and highlights the passage. If the paper was re-indexed and the
    passage changed since the answer, the citation says so instead of highlighting other text.
  - **An answer without a source** has a note under it that no paper or web page was read.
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
- **History** is kept per paper, plus one list for library chats. Muse Glimmer gives each chat a short
  name after its first answer. Very long chats are shortened for
  the model automatically; the full history stays visible.
- An answer that hits the model's length limit says it was cut off.

## Privacy and your data

**What stays on your computer:**

- **Your PDFs.** They are never uploaded. Zotero extracts their text on your computer.
- **The index and your chats,** in the `juena` folder of Zotero's data directory.
- **Your keys,** in Zotero's password store, encrypted with your primary password if you set one.

**What is sent, and where:**

- **Blablador** (Forschungszentrum Jülich's model service, at its official address only):
  - while indexing, the text extracted from the PDFs you index;
  - while chatting, your questions, the passages the assistant reads, and images you attach;
  - when you press **Connect Blablador**, this computer's name, so you can tell your keys apart.
- **OpenAlex:** a paper's DOI or title, when you open **Related** papers.
- **Tavily:** your web searches, only if you add a Tavily key and allow web search for a message.

Nothing else is sent anywhere.

**Deleting:**

- Deleting a PDF in Zotero (emptying the trash) also removes its text and passages from the index.
  A PDF in the trash is only hidden, so restoring it needs no re-indexing.
- Deleting a chat removes the images attached to it that no other chat uses.
- To remove everything JüNA stored, close Zotero and delete the `juena` folder in Zotero's data
  directory.
- Your settings and keys are kept in Zotero's preferences and password store, also after you remove
  the plugin. JüNA has no button to clear them yet.

## Known limitations

- **Zotero 10 only**, and your **personal library** only (not group libraries).
- **Writes:** only Save as note and Highlight in PDF, both when you click them. The assistant cannot
  tag, import, annotate or edit.
- **The model's thinking text is not shown;** the chat shows "Thinking…" instead.
- **Tables** are indexed as text, so a citation points at a passage, not a table cell.
- **Scanned PDFs** without a text layer have no text to index, and PDFs that are not on this
  computer are reported as failed.
- **Collections** mean their own top-level items, not their subcollections. With several
  collections selected in Zotero, library chat covers the whole library, and the right-click menu's
  JüNA items are hidden.
- **One index job at a time;** closing Zotero stops it, and starting it again skips what is done.

## Development

How the plugin works, how to build and test it, and how releases are made:
[DEVELOPMENT.md](DEVELOPMENT.md).

## License

[MIT](LICENSE), © 2026 JCNS Neutron SimLab, like juena-rag and juena-core.

The JüNA name and logo are not covered by the MIT license.

The plugin ships software by others, each under its own license: about 120 npm packages (MIT, ISC,
Apache-2.0) and the Qwen3 tokenizer (Apache-2.0). The build lists them, with their license texts,
in `THIRD_PARTY_NOTICES.txt` inside the `.xpi`.
