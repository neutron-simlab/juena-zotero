// The summarized part of long chats, kept on disk as the Python version kept it (deepagents'
// conversation history, under its data folder): one folder per chat,
// <Zotero data>/juena/conversations/<thread id>/, holding the file deepagents names
// (/conversation_history/<session>.md becomes <session>.md there). Deleted with the chat.

import { folderOf } from "../indexing/documents.ts";

export interface HistoryFiles {
  read(threadId: string, name: string): Promise<Uint8Array | null>;
  write(threadId: string, name: string, bytes: Uint8Array): Promise<void>;
  /** The chat's folder, with everything in it. */
  removeThread(threadId: string): Promise<void>;
}

const NOT_FOUND = "file_not_found" as const;
const INVALID = "invalid_path" as const;
const utf8 = new TextEncoder();
const text = new TextDecoder();

/** The file a deepagents path names: its last segment, if it is a plain file name. */
function fileName(path: string): string | null {
  const name = path.split("/").filter(Boolean).at(-1) ?? "";
  return /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(name) ? name : null;
}

/** A deepagents file backend for one chat: what the summarizer reads, writes and appends. */
export function historyBackend(files: HistoryFiles, threadId: string) {
  const read = async (path: string) => {
    const name = fileName(path);
    return name ? files.read(threadId, name) : null;
  };
  const write = async (path: string, bytes: Uint8Array) => {
    const name = fileName(path);
    if (!name) return INVALID;
    await files.write(threadId, name, bytes);
    return null;
  };
  return {
    async read(path: string) {
      const bytes = await read(path);
      return bytes ? text.decode(bytes) : `Error: File '${path}' not found`;
    },
    async write(path: string, content: string) {
      const error = await write(path, utf8.encode(content));
      return error ? { error } : { path };
    },
    async edit(path: string, oldString: string, newString: string) {
      const bytes = await read(path);
      if (!bytes) return { error: NOT_FOUND };
      const current = text.decode(bytes);
      if (!current.includes(oldString)) return { error: `String not found in file: ${oldString.slice(0, 40)}` };
      const error = await write(path, utf8.encode(current.replace(oldString, newString)));
      return error ? { error } : { path, occurrences: 1 };
    },
    async downloadFiles(paths: string[]) {
      return Promise.all(paths.map(async (path) => {
        if (!fileName(path)) return { path, content: null, error: INVALID };
        const content = await read(path);
        return { path, content, error: content ? null : NOT_FOUND };
      }));
    },
    async uploadFiles(entries: [string, Uint8Array][]) {
      return Promise.all(entries.map(async ([path, bytes]) => ({ path, error: await write(path, bytes) })));
    },
  };
}

/** The folders in Zotero, through Firefox's IOUtils. */
export function geckoHistoryFiles(root: string): HistoryFiles {
  const dir = (threadId: string) => PathUtils.join(root, folderOf(threadId));
  return {
    async read(threadId, name) {
      try {
        return await IOUtils.read(PathUtils.join(dir(threadId), name));
      } catch (error) {
        if ((error as DOMException)?.name === "NotFoundError") return null;
        throw error;
      }
    },
    async write(threadId, name, bytes) {
      await IOUtils.makeDirectory(dir(threadId), { createAncestors: true, ignoreExisting: true });
      const path = PathUtils.join(dir(threadId), name);
      await IOUtils.write(path, bytes, { tmpPath: `${path}.tmp` });
    },
    async removeThread(threadId) {
      await IOUtils.remove(dir(threadId), { recursive: true, ignoreAbsent: true });
    },
  };
}
