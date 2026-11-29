// Images the user attaches to a message (src/juena_for_zotero/agent/attachments.py): stored uploads,
// added to that message as image blocks. The message keeps the images in history, so later
// questions can refer back to them. juena-core's transcript keys keep the bubble showing what the
// user typed, with the images listed as attachments.

import { DISPLAY_ATTACHMENTS_KEY, DISPLAY_TEXT_KEY, findModel } from "@juena-zotero/core";
import { HumanMessage } from "@langchain/core/messages";
import { createMiddleware } from "langchain";
import { contextOf, zoteroContext } from "./runContext.ts";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGES_PER_MESSAGE = 4;
export const MEDIA_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
export const UPLOAD_ID = /^[0-9a-f]{32}\.(png|jpg|webp)$/;
const EXT_MEDIA = Object.fromEntries(Object.entries(MEDIA_TYPES).map(([media, ext]) => [ext, media]));
export const mediaTypeOf = (uploadId: string) => EXT_MEDIA[uploadId.split(".").at(-1)!]!;

/** Where uploads are kept (the engine's uploads folder; a map in tests). */
export interface Uploads {
  read(uploadId: string): Promise<Uint8Array | null>;
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function textOf(message: HumanMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content.map((b) => (typeof b === "object" && "text" in b ? String(b.text) : "")).join(" ");
}

/** Before the agent runs, adds this message's uploaded images to the user's new message. */
export function imageAttachmentMiddleware(uploads: Uploads) {
  return createMiddleware({
    name: "ImageAttachment",
    contextSchema: zoteroContext,
    beforeAgent: async (state, runtime) => {
      const context = contextOf(runtime);
      const ids = (context.image_ids ?? []).filter((id) => UPLOAD_ID.test(id)).slice(0, MAX_IMAGES_PER_MESSAGE);
      if (!ids.length) return undefined;
      const message = [...(state.messages as unknown[])].reverse().find((m) => HumanMessage.isInstance(m)) as HumanMessage | undefined;
      if (!message) return undefined;
      const text = (message.additional_kwargs?.[DISPLAY_TEXT_KEY] as string | undefined) || textOf(message);
      const images: { id: string; bytes: Uint8Array }[] = [];
      for (const id of ids) {
        const bytes = await uploads.read(id);
        if (bytes) images.push({ id, bytes });
      }
      const attachments = images.map(({ id, bytes }) => ({ name: id, upload_id: id, media_type: mediaTypeOf(id), size_bytes: bytes.length }));
      const model = findModel(context.model);
      const blocks =
        model && !model.vision
          ? [{ type: "text", text: `${text}\n\n[The user attached ${images.length} image(s), but ${model.label} cannot see images. Say so, and suggest choosing a model that can.]` }]
          : [
              { type: "text", text },
              ...images.map(({ id, bytes }) => ({ type: "image_url", image_url: { url: `data:${mediaTypeOf(id)};base64,${base64(bytes)}` } })),
            ];
      const updated = new HumanMessage({
        id: message.id,
        content: blocks as never,
        additional_kwargs: { ...message.additional_kwargs, [DISPLAY_TEXT_KEY]: text, [DISPLAY_ATTACHMENTS_KEY]: attachments },
      });
      return { messages: [updated] };
    },
  });
}
