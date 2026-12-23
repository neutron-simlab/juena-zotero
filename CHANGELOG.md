# Changelog

What changed in each release of JüNA-Zotero. The newest release is always at
[Releases](https://github.com/neutron-simlab/juena-zotero/releases/latest).

## 0.1.4 (unreleased)

- **Connect Blablador without copying a key.** Settings → JüNA has a **Connect Blablador** button:
  approve the request in your browser, and JüNA saves the key in Zotero's password store. Pasting a
  key still works.
- **Muse Glimmer 1.5 30B replaces GPT-OSS 120B** in the model list. It also accepts images, and
  whoever had chosen GPT-OSS now gets Glimmer.
- **A backup model answers when the chosen one cannot,** because it is at its limit, down or too slow.
  The answer says so. The same goes for the summary JüNA makes when a chat gets very long.
- **Questions JüNA asked you stay in the chat,** with what you chose: also after you reopen it, and
  also when an answer asked more than one.
- **Chats get a short name** from what was said, some seconds after the first answer, instead of the
  first words of the question. Older chats get theirs with their next answer.
- **An answer that used no source says so.** When no paper, item, web page or attached image was read
  for it, a note under the answer asks you to check its facts.
- **A search that hangs stops after 10 seconds** instead of up to four minutes, and the assistant
  carries on without it.
- **A failed request is shown as an error again,** in plain words, not as an answer with a
  technical message. A rejected key was one such case.
- **Qwen3.8 Flash Next has its full 940k context.** Its previous name at Blablador now leads to a
  version with 262k.
- **The model remembers its own thinking between searches.** It no longer starts a long thought over
  after each search, which makes answers that need one faster.
- **An answer cut off at the length limit says so,** and a reopened chat shows which model wrote each
  answer. Neither appeared in the plugin before.

## 0.1.3 (2026-12-02)

- Chat messages can be selected with the mouse and copied; Zotero turns text selection off for its
  windows, and the chat inherited that.
- **A paused question keeps its message's options.** Answering a question the assistant asked (a
  Deep checkpoint or a clarification) continues with the scope, thinking level, model and web search
  of the message that asked it, after Zotero restarts too, whatever the message box shows now.
- **Answering a clarification no longer resets the search budget** of Quick and Balanced.
- **Deep counts its rounds however the model words its checkpoint question,** so it answers after
  the fourth round instead of offering more.
- **A reply that fails,** for example without a Blablador key, leaves the question's buttons working,
  so it can be answered again.
- **Images are removed from disk** when taken off the message box before sending, and when a chat is
  deleted whose message failed before it was saved.

## 0.1.2 (2026-11-30)

**Security**

- **Scope holds for every tool,** reading by item key included. In a paper or collection chat the
  assistant reads another paper only after asking you, and only if you click **Allow**; the approval
  lasts for that chat. Papers in the trash are left out of every scope.
- **Blablador only, at its official address.** The editable endpoint is gone and an address saved by
  0.1.1 is ignored: the connection test, the model list, chat, embeddings and reranking all go to
  `https://api.blablador.fz-juelich.de/v1`, and redirects to other hosts are refused.
- **Images in answers load only when you click them.**
- **KaTeX updated** to 0.19.1, with its matching stylesheet.

**Correctness and your data**

- **Citations are tied to the indexed text:** if a paper was re-indexed and the passage changed
  since the answer, the citation says so instead of highlighting other text.
- **Deleting a PDF in Zotero** removes its text and passages from the index. A PDF in the trash is
  only hidden, so restoring it needs no re-indexing.
- **Deleting a chat** removes the images attached to it that no other chat uses. Images kept in
  memory are capped.
- **A paper's chat history** lists all of that paper's chats, however many newer chats there are
  elsewhere.

**Performance**

- **A smaller index.** The first start after updating rewrites `juena.sqlite` once with smaller
  pages, which makes it about 40% smaller and halves the time of the first search after Zotero
  starts. Search results do not change. The rewrite takes about half a second for a 200 MB file; if
  it cannot finish, the file stays as it was and the next start tries again.

**Distribution**

- The plugin is built and tested on Linux, Windows and macOS.
- Settings → JüNA says where to create a Blablador key: as a personal access token on Helmholtz
  Codebase.

## 0.1.1 (2026-11-29)

- Licensed under MIT. The plugin ships `THIRD_PARTY_NOTICES.txt` with the licenses of the software
  it includes.

## 0.1.0 (2026-11-29)

- First release: the Zotero 10 plugin with the item-pane panel, the JüNA window and Settings → JüNA;
  indexing with Zotero's own text extraction; paper, collection and library chat with Blablador,
  citations that open the page, Highlight in PDF and Save as note; automatic updates from GitHub
  Releases.
