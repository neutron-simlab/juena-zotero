// The Library over Zotero's own JavaScript API, in the user's library. Queries follow Zotero's
// local API (xpcom/server/server_localAPI.js), which the Python version reached through pyzotero, so
// items and their order are the same: Zotero.Search with noChildren for top-level items, the
// collection by id, quick search in "everything" mode, sorted by dateModified, newest first.

import { KNOWN_SDT_SCHEMA_MAJOR, type SdtDocument } from "../parsing/sdt.ts";
import { type Collection, ItemNotFoundError, type Library, type PdfTarget } from "./library.ts";
import { type ItemData, is_pdf } from "./metadata.ts";

const isItem = (data: ItemData) => !["attachment", "note", "annotation"].includes(data.itemType) || is_pdf(data);

export class ZoteroLibrary implements Library {
  private readonly Zotero: any;
  constructor(Zotero: any) {
    this.Zotero = Zotero;
  }

  private get libraryID(): number {
    return this.Zotero.Libraries.userLibraryID;
  }

  async collections(): Promise<Collection[]> {
    const all: any[] = this.Zotero.Collections.getByLibrary(this.libraryID, true).filter((c: any) => !c.deleted);
    return all
      .map((c) => ({
        key: c.key as string,
        name: c.name as string,
        parent_key: (c.parentKey as string | false) || null,
        num_items: c.getChildItems(true, false).length as number,
      }))
      .sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0));
  }

  async topItems({ collectionKey = null, text = null, limit = null }: { collectionKey?: string | null; text?: string | null; limit?: number | null } = {}): Promise<ItemData[]> {
    const Z = this.Zotero;
    const search = new Z.Search();
    search.libraryID = this.libraryID;
    search.addCondition("noChildren", "true");
    if (collectionKey) {
      const id = Z.Collections.getIDFromLibraryAndKey(this.libraryID, collectionKey);
      if (!id) throw new ItemNotFoundError(collectionKey);
      search.addCondition("itemType", "isNot", "annotation");
      search.addCondition("collectionID", "is", id);
    }
    if (text) {
      search.addCondition("libraryID", "is", this.libraryID);
      search.addCondition("quicksearch-everything", "contains", text);
    }
    const items: any[] = await Z.Items.getAsync([...new Set<number>(await search.search())]);
    const modified = (item: any) => String(item.getField("dateModified", true, true) ?? "");
    items.sort((a, b) => (modified(a) < modified(b) ? 1 : modified(a) > modified(b) ? -1 : 0));
    const rows = items.map((item) => item.toJSON() as ItemData).filter(isItem);
    return limit ? rows.slice(0, limit) : rows;
  }

  private async zoteroItem(key: string): Promise<any> {
    const item = await this.Zotero.Items.getByLibraryAndKeyAsync(this.libraryID, key);
    if (!item || item.deleted) throw new ItemNotFoundError(key);
    return item;
  }

  async item(key: string): Promise<ItemData> {
    return (await this.zoteroItem(key)).toJSON() as ItemData;
  }

  async children(key: string): Promise<ItemData[]> {
    const item = await this.zoteroItem(key);
    const children: any[] = item.isAttachment()
      ? (item.getAnnotations?.() ?? [])
      : await this.Zotero.Items.getAsync([...item.getNotes(false), ...item.getAttachments(false)]);
    return children.filter((child) => !child.deleted).map((child) => child.toJSON() as ItemData);
  }

  async pdfTargets(items: ItemData[]): Promise<PdfTarget[]> {
    const targets: PdfTarget[] = [];
    for (const data of items) {
      const item = await this.zoteroItem(data.key);
      const attachments: any[] = is_pdf(data) ? [item] : await this.Zotero.Items.getAsync(item.getAttachments(false));
      for (const attachment of attachments) {
        if (!attachment.isPDFAttachment()) continue;
        targets.push({ item: data, attachmentKey: attachment.key, attachmentId: attachment.id, onDisk: Boolean(await attachment.fileExists()) });
      }
    }
    return targets;
  }

  async pageCount(target: PdfTarget, { read }: { read: boolean }): Promise<number | null> {
    const pages = await this.Zotero.Fulltext.getPages(target.attachmentId);
    if (pages && pages.total > 0) return Number(pages.total);
    if (!read || !target.onDisk) return null;
    const result = await this.Zotero.PDFWorker.getFullText(target.attachmentId, 1, false);
    return result?.totalPages > 0 ? Number(result.totalPages) : null;
  }

  async pageHeights(target: PdfTarget): Promise<number[]> {
    // The cached extraction is enough for page sizes; nothing is extracted for this.
    const reader = await this.Zotero.SDT?.getReader(target.attachmentId);
    const pages: { viewRect?: number[] }[] = reader ? ((await reader.getCatalog())?.pages ?? []) : [];
    return pages.map((p) => (p.viewRect ? Math.abs(p.viewRect[3]! - p.viewRect[1]!) : 0));
  }

  async structuredText(target: PdfTarget, { priority = false }: { priority?: boolean } = {}): Promise<SdtDocument> {
    const SDT = this.Zotero.SDT;
    if (!SDT) throw new Error("This Zotero cannot extract a PDF's structured text (Zotero 10 or later is needed)");
    const failed = () => new Error("Zotero could not read the text of this PDF (password-protected, damaged, or without a text layer?)");
    // ensure() waits until the cached extraction is current; getReader() alone may hand back one
    // from an older processor and regenerate in the background.
    if (!(await SDT.ensure(target.attachmentId, { isPriority: priority }))) throw failed();
    const reader = await SDT.getReader(target.attachmentId, { isPriority: priority });
    if (!reader) throw failed();
    const schema = String(reader.header?.schemaVersion ?? "");
    if (Number(schema.split(".")[0]) !== KNOWN_SDT_SCHEMA_MAJOR) {
      throw new Error(`Zotero's structured text has schema ${schema || "(none)"}; this version of JüNA reads ${KNOWN_SDT_SCHEMA_MAJOR}.x`);
    }
    const metadata = await reader.getMetadata();
    const catalog = await reader.getCatalog();
    const count: number = reader.getTopLevelBlockCount();
    const blocks = count > 0 ? await reader.getBlocks(0, count - 1) : [];
    return { metadata, catalog, blocks };
  }
}
