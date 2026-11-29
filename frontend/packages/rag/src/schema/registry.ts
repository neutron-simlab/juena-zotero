// juena_rag/schema/registry.py: which chunk class each category uses.

import {
  BookChunk, Chunk, CodeChunk, DatasetChunk, ManualChunk, PaperChunk, PresentationChunk, ReportChunk, WikiChunk,
} from "./models.ts";
import { type ModelDef, ModelValueError, ValidationError, pyRepr, validate } from "./pydantic.ts";

const REGISTRY = new Map<string, ModelDef<Chunk>>();

/** The category a chunk class pins (its `category` field's default). */
function pinnedCategory(cls: ModelDef<Chunk>): string | null {
  const value = cls.fields.category?.default?.();
  return typeof value === "string" && value ? value : null;
}

/** Register a chunk class under the category it pins. Re-registering the same class is a no-op. */
export function register_chunk_class(cls: ModelDef<Chunk>): ModelDef<Chunk> {
  const category = pinnedCategory(cls);
  if (!category) {
    throw new TypeError(
      `${cls.name} pins no category, so there is nothing to register it under. Add a pinned field, e.g. \`category: Literal["seminar"] = "seminar"\``,
    );
  }
  const existing = REGISTRY.get(category);
  if (existing && existing !== cls) {
    throw new TypeError(
      `category ${pyRepr(category)} is already registered to ${existing.name}; ${cls.name} cannot claim it too. Two classes claiming one category means which one wins depends on import order.`,
    );
  }
  REGISTRY.set(category, cls);
  return cls;
}

for (const cls of [CodeChunk, PaperChunk, ManualChunk, ReportChunk, DatasetChunk, PresentationChunk, WikiChunk, BookChunk]) {
  register_chunk_class(cls);
}

/** Every registered category and its class, in registration order. */
export function registered_categories(): Map<string, ModelDef<Chunk>> {
  return new Map(REGISTRY);
}

/** The class for a category: the registered one, or plain Chunk. */
export function chunk_class(category: string): ModelDef<Chunk> {
  return REGISTRY.get(category) ?? Chunk;
}

/**
 * Validate one chunk's fields as its category's class. An unregistered category is validated as a
 * plain Chunk; if that fails, the error (a ModelValueError) names the registered categories. Its
 * first line is juena-rag's sentence; juena-rag appends pydantic's own report after a newline.
 */
export function parse_chunk(category: string, data: unknown): Chunk {
  const target = chunk_class(category);
  try {
    return validate(target, data);
  } catch (error) {
    if (error instanceof ValidationError && target === Chunk && !REGISTRY.has(category)) {
      throw new ModelValueError(
        `category ${pyRepr(category)} is not registered, so its chunks were validated as a plain Chunk and rejected. Registered categories: ${pyRepr([...REGISTRY.keys()].sort())}. If you defined a class for this category, check it carries the @register_chunk_class decorator; otherwise define one pinning category=${pyRepr(category)}.\n${error.message}`,
      );
    }
    throw error;
  }
}
