// Arrow keys for groups that are a single Tab stop: radio buttons, tabs and menu items. Firefox 140
// (Zotero 10) has no `focusgroup`, so this is the small script the web guidance gives in its place.

import type { KeyboardEvent } from "react";

/** Which arrow keys move: a row's left and right, a list's up and down, or both (radio buttons). */
export type Axis = "horizontal" | "vertical" | "both";

const FORWARD: Record<Axis, string[]> = {
  horizontal: ["ArrowRight"],
  vertical: ["ArrowDown"],
  both: ["ArrowRight", "ArrowDown"],
};
const BACK: Record<Axis, string[]> = {
  horizontal: ["ArrowLeft"],
  vertical: ["ArrowUp"],
  both: ["ArrowLeft", "ArrowUp"],
};

/** The item a key moves to among `count` items from `current` (-1: none), wrapping; null for other keys. */
export function nextIndex(key: string, current: number, count: number, axis: Axis = "both"): number | null {
  if (count === 0) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (FORWARD[axis].includes(key)) return current < 0 ? 0 : (current + 1) % count;
  if (BACK[axis].includes(key)) return current < 0 ? count - 1 : (current - 1 + count) % count;
  return null;
}

/**
 * For a group's keydown: moves focus to the enabled item (matching `selector`) the key leads to and
 * returns it, or returns null when the key is not one of the group's.
 */
export function moveFocus(e: KeyboardEvent<HTMLElement>, selector: string, axis: Axis = "both"): HTMLElement | null {
  if (e.altKey || e.ctrlKey || e.metaKey) return null;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(selector)).filter((el) => !el.matches(":disabled"));
  const next = nextIndex(e.key, items.indexOf(e.target as HTMLElement), items.length, axis);
  if (next === null) return null;
  e.preventDefault();
  items[next].focus();
  return items[next];
}
