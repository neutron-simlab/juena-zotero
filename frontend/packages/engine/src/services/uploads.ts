// Images attached to messages (src/juena_for_zotero/api/uploads.py and save_upload): checked (type,
// size, and that the image really decodes) and kept in <Zotero data>/juena/uploads. The panel shows
// them through data URLs from a cache here, so uploadUrl() can answer at once.

import { MAX_IMAGE_BYTES, MEDIA_TYPES, UPLOAD_ID, type Uploads, mediaTypeOf } from "../agent/attachments.ts";
import { invalid } from "./errors.ts";

export interface UploadFiles {
  read(id: string): Promise<Uint8Array | null>;
  write(id: string, bytes: Uint8Array): Promise<void>;
}

export interface UploadResult {
  id: string;
  mime_type: string;
  bytes: number;
}

/** Whether the bytes are an image the browser can decode (inside Zotero: createImageBitmap). */
export type ImageCheck = (bytes: Uint8Array, mediaType: string) => Promise<boolean>;

const MAGIC: Record<string, (b: Uint8Array) => boolean> = {
  "image/png": (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/webp": (b) => String.fromCharCode(...b.subarray(0, 4)) === "RIFF" && String.fromCharCode(...b.subarray(8, 12)) === "WEBP",
};

/** Decodes it for real where the browser can, else checks the file signature. */
export const decodesAsImage: ImageCheck = async (bytes, mediaType) => {
  if (!MAGIC[mediaType]?.(bytes)) return false;
  const decode = (globalThis as { createImageBitmap?: (b: Blob) => Promise<{ close(): void }> }).createImageBitmap;
  if (!decode) return true;
  try {
    (await decode(new Blob([bytes as BlobPart], { type: mediaType }))).close();
    return true;
  } catch {
    return false;
  }
};

function dataUrl(id: string, bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mediaTypeOf(id)};base64,${btoa(binary)}`;
}

export class UploadStore implements Uploads {
  private readonly files: UploadFiles;
  private readonly check: ImageCheck;
  private readonly urls = new Map<string, string>();

  constructor(files: UploadFiles, check: ImageCheck = decodesAsImage) {
    this.files = files;
    this.check = check;
  }

  async save(bytes: Uint8Array, mediaType: string): Promise<UploadResult> {
    const ext = MEDIA_TYPES[mediaType];
    if (!ext) throw invalid("Only PNG, JPEG and WebP images can be attached.");
    if (bytes.length > MAX_IMAGE_BYTES) throw invalid("Images must be 5 MB or smaller.");
    if (!(await this.check(bytes, mediaType))) throw invalid("This file is not a readable image.");
    const id = `${[...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("")}.${ext}`;
    await this.files.write(id, bytes);
    this.urls.set(id, dataUrl(id, bytes));
    return { id, mime_type: mediaType, bytes: bytes.length };
  }

  async read(id: string): Promise<Uint8Array | null> {
    return UPLOAD_ID.test(id) ? this.files.read(id) : null;
  }

  /** The upload as a data URL, or "" until it has been loaded (see preload). */
  url(id: string): string {
    return this.urls.get(id) ?? "";
  }

  /** Load these uploads' data URLs (for a chat's history, before it is shown). */
  async preload(ids: string[]): Promise<void> {
    for (const id of ids) {
      if (this.urls.has(id)) continue;
      const bytes = await this.read(id);
      if (bytes) this.urls.set(id, dataUrl(id, bytes));
    }
  }
}

/** The uploads folder in Zotero, through Firefox's IOUtils. */
export function geckoUploadFiles(root: string): UploadFiles {
  return {
    async read(id) {
      try {
        return await IOUtils.read(PathUtils.join(root, id));
      } catch (error) {
        if ((error as DOMException)?.name === "NotFoundError") return null;
        throw error;
      }
    },
    async write(id, bytes) {
      await IOUtils.makeDirectory(root, { createAncestors: true, ignoreExisting: true });
      await IOUtils.write(PathUtils.join(root, id), bytes, { tmpPath: PathUtils.join(root, `${id}.tmp`) });
    },
  };
}
