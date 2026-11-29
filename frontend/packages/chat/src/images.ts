// Prepare an image for upload: scale it so its longer side is at most 1600 px. Browser only.

import { MAX_IMAGE_SIDE, scaledSize } from "./turn.ts";

const ACCEPTED = ["image/png", "image/jpeg", "image/webp"];
/** The server takes up to 5 MB; stay under it after scaling. */
const MAX_BYTES = 4_800_000;

export const ACCEPT_ATTRIBUTE = ACCEPTED.join(",");

export function isAcceptedImage(file: Blob): boolean {
  return ACCEPTED.includes(file.type);
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * The image as it will be uploaded. Small images go as they are; larger ones are scaled down
 * and re-encoded (PNG keeps plots sharp; JPEG when PNG would still be too big).
 */
export async function prepareImage(file: Blob, doc: Document = document): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const { width, height } = scaledSize(bitmap.width, bitmap.height, MAX_IMAGE_SIDE);
  if (width === bitmap.width && height === bitmap.height && file.size <= MAX_BYTES) {
    bitmap.close();
    return file;
  }
  // In Zotero's XUL windows `createElement` may not make an HTML element.
  const canvas = doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas") as HTMLCanvasElement;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Cannot draw the image");
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const png = await toBlob(canvas, "image/png");
  if (png && png.size <= MAX_BYTES) return png;
  const jpeg = await toBlob(canvas, "image/jpeg", 0.88);
  if (!jpeg) throw new Error("Cannot encode the image");
  return jpeg;
}

/** A name for a pasted image, which usually has none. */
export function imageName(file: Blob & { name?: string }, index: number): string {
  if (file.name) return file.name;
  const ext = file.type === "image/jpeg" ? "jpg" : file.type === "image/webp" ? "webp" : "png";
  return `pasted-${index + 1}.${ext}`;
}
