// The artifact folders (juena-rag's REVISIONS-AND-ARTIFACTS.md, stage 2): one folder per source and
// revision under <Zotero data>/juena/documents, holding document.md. A new revision gets a new
// folder, written completely before the database points at it; once it is live, every other folder
// of that source is removed, including leftovers of crashed runs.

export interface DocumentFiles {
  /** Write a revision's document.md; returns its file URI (the source's artifact_uri). */
  write(sourceId: string, revision: string, markdown: Uint8Array): Promise<string>;
  /** Remove every revision folder of the source except `keep` (all of them when null). */
  keepOnly(sourceId: string, keep: string | null): Promise<void>;
  /** A revision's document.md, or null when it is not there (replaced since?). */
  read(sourceId: string, revision: string): Promise<string | null>;
}

/** A source id as a folder name on every system (Windows refuses ":" among others). */
export const folderOf = (sourceId: string) => sourceId.replace(/[<>:"/\\|?*]/g, "_");

/** The folders in Zotero, through Firefox's IOUtils. */
export function geckoDocumentFiles(root: string): DocumentFiles {
  const dir = (sourceId: string) => PathUtils.join(root, folderOf(sourceId));
  const file = (sourceId: string, revision: string) => PathUtils.join(dir(sourceId), revision, "document.md");
  return {
    async write(sourceId, revision, markdown) {
      const path = file(sourceId, revision);
      await IOUtils.makeDirectory(PathUtils.parent(path)!, { createAncestors: true, ignoreExisting: true });
      await IOUtils.write(path, markdown, { tmpPath: `${path}.tmp` });
      return PathUtils.toFileURI(path);
    },
    async keepOnly(sourceId, keep) {
      for (const child of await IOUtils.getChildren(dir(sourceId), { ignoreAbsent: true })) {
        if (PathUtils.filename(child) !== keep) await IOUtils.remove(child, { recursive: true, ignoreAbsent: true });
      }
      if (keep === null) await IOUtils.remove(dir(sourceId), { recursive: true, ignoreAbsent: true });
    },
    async read(sourceId, revision) {
      try {
        return await IOUtils.readUTF8(file(sourceId, revision));
      } catch (error) {
        if ((error as DOMException)?.name === "NotFoundError") return null;
        throw error;
      }
    },
  };
}
