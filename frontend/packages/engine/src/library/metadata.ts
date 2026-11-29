// Pure helpers over Zotero item data (src/juena_for_zotero/library/metadata.py, and the item fields
// of indexing/chunks.py): names, years, labels, categories, source ids, and what a chunk records
// about its item. Item data is Zotero's JSON form of an item (item.toJSON(), as the web API gives).

export interface Creator {
  firstName?: string;
  lastName?: string;
  name?: string;
  creatorType?: string;
}

export interface ItemData {
  key: string;
  itemType: string;
  title?: string;
  creators?: Creator[];
  date?: string;
  parentItem?: string | false;
  contentType?: string;
  [field: string]: unknown;
}

const BOOK_TYPES = new Set(["book", "bookSection"]);
/** Zotero item keys: eight characters from its own alphabet, upper case and digits. */
export const ITEM_KEY = /^[A-Z0-9]{8}$/;
// Python: re.compile(r"\b(\d{4})\b"), whose \b is Unicode-aware.
const YEAR = /(?<![\p{L}\p{N}_])(\d{4})(?![\p{L}\p{N}_])/u;

/** The juena-rag source id of one PDF attachment. */
export const source_id = (attachmentKey: string) => `zotero:${attachmentKey}`;

/** juena-rag's chunk category for a Zotero item type. */
export const category = (itemType: string) => (BOOK_TYPES.has(itemType) ? "book" : "paper");

export function year(data: ItemData): number | null {
  const match = YEAR.exec(typeof data.date === "string" ? data.date : "");
  return match ? Number(match[1]) : null;
}

/** Creators as "Last, First", or the single-field name. */
export function authors(data: ItemData): string[] {
  const names: string[] = [];
  for (const creator of data.creators ?? []) {
    if (creator.lastName) names.push(`${creator.lastName}, ${creator.firstName ?? ""}`.replace(/[, ]+$/, ""));
    else if (creator.name) names.push(creator.name);
  }
  return names;
}

/** "Smith 2020", "Smith and Jones 2020" or "Smith et al. 2020". */
export function label_from(names: string[], year_: number | null): string {
  const lasts = names.map((name) => name.split(",")[0]!);
  const who = !lasts.length ? "Unknown" : lasts.length === 1 ? lasts[0] : lasts.length === 2 ? `${lasts[0]} and ${lasts[1]}` : `${lasts[0]} et al.`;
  return `${who} ${year_ || "n.d."}`;
}

export const label = (data: ItemData) => label_from(authors(data), year(data));

export const is_pdf = (data: ItemData) => data.itemType === "attachment" && data.contentType === "application/pdf";

const field = (data: ItemData, name: string) => (typeof data[name] === "string" && data[name] ? (data[name] as string) : null);

/** The category-specific chunk fields Zotero can fill, and the citation link every chunk carries. */
export function chunk_fields(data: ItemData): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    source_uri: `zotero://select/library/items/${data.key}`,
    year: year(data),
    publisher: field(data, "publisher"),
  };
  if (category(data.itemType) === "book") {
    const isbn = (field(data, "ISBN") ?? "").split(" ")[0]!.replace(/\D/g, "");
    fields.isbn = isbn.length === 13 ? isbn : null;
    if (data.itemType === "bookSection") fields.chapter_title = field(data, "title");
  } else {
    fields.doi = field(data, "DOI");
    fields.venue = field(data, "publicationTitle") ?? field(data, "proceedingsTitle");
  }
  return fields;
}

/** The source's title: a book chunk's is always the book's. */
export const source_title = (data: ItemData) => (data.itemType === "bookSection" ? field(data, "bookTitle") : field(data, "title"));
