import { useEffect, useMemo, useState } from "react";
import type { Collection } from "@juena-zotero/client";

interface TreeProps {
  collections: Collection[];
  error: string | null;
  ready: boolean;
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
}

/** Collections as a tree with "My Library" on top; a filter box once there are many. */
export function CollectionTree({ collections, error, ready, selectedKey, onSelect }: TreeProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [filter, setFilter] = useState("");

  const { children, roots, parentOf } = useMemo(() => {
    const keys = new Set(collections.map((c) => c.key));
    const children = new Map<string, Collection[]>();
    const roots: Collection[] = [];
    const parentOf = new Map<string, string>();
    for (const c of collections) {
      if (c.parent_key && keys.has(c.parent_key)) {
        parentOf.set(c.key, c.parent_key);
        const list = children.get(c.parent_key) ?? [];
        list.push(c);
        children.set(c.parent_key, list);
      } else {
        roots.push(c);
      }
    }
    const byName = (a: Collection, b: Collection) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    roots.sort(byName);
    for (const list of children.values()) list.sort(byName);
    return { children, roots, parentOf };
  }, [collections]);

  // With a filter, show matches and their ancestors, all expanded.
  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return null;
    const keep = new Set<string>();
    for (const c of collections) {
      if (!c.name.toLowerCase().includes(q)) continue;
      let key: string | undefined = c.key;
      while (key && !keep.has(key)) {
        keep.add(key);
        key = parentOf.get(key);
      }
    }
    return keep;
  }, [filter, collections, parentOf]);

  // Keep the selected collection's ancestors open.
  useEffect(() => {
    if (!selectedKey) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      let key = parentOf.get(selectedKey);
      while (key) {
        next.add(key);
        key = parentOf.get(key);
      }
      return next.size === prev.size ? prev : next;
    });
  }, [selectedKey, parentOf]);

  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const renderNode = (c: Collection, depth: number) => {
    if (visible && !visible.has(c.key)) return null;
    const kids = children.get(c.key) ?? [];
    const open = visible ? true : expanded.has(c.key);
    return (
      <li key={c.key}>
        <div className={`tree-row${selectedKey === c.key ? " selected" : ""}`} style={{ paddingLeft: 8 + depth * 14 }}>
          {kids.length > 0 ? (
            <button
              type="button"
              className={`twisty${open ? " open" : ""}`}
              aria-label={open ? `Collapse ${c.name}` : `Expand ${c.name}`}
              aria-expanded={open}
              onClick={() => toggle(c.key)}
            />
          ) : (
            <span className="twisty-spacer" />
          )}
          <button type="button" className="tree-label" onClick={() => onSelect(c.key)} title={c.name}>
            <span className="folder" aria-hidden="true" />
            <span className="name">{c.name}</span>
            <span className="count">{c.num_items}</span>
          </button>
        </div>
        {open && kids.length > 0 && <ul>{kids.map((k) => renderNode(k, depth + 1))}</ul>}
      </li>
    );
  };

  if (!ready && collections.length === 0) {
    return <p className="jz-lib muted small pad">Collections appear once JüNA is set up.</p>;
  }

  return (
    <div className={`jz-lib tree${ready ? "" : " off"}`}>
      {collections.length > 8 && (
        <input
          className="tree-filter"
          type="search"
          placeholder="Filter collections"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      )}
      <ul className="tree-scroll">
        <li>
          <div className={`tree-row${selectedKey === null ? " selected" : ""}`} style={{ paddingLeft: 8 }}>
            <span className="twisty-spacer" />
            <button type="button" className="tree-label" onClick={() => onSelect(null)}>
              <span className="folder library" aria-hidden="true" />
              <span className="name">My Library</span>
            </button>
          </div>
        </li>
        {roots.map((c) => renderNode(c, 0))}
      </ul>
      {error && <p className="error small pad">{error}</p>}
      {!error && ready && collections.length === 0 && <p className="muted small pad">No collections.</p>}
    </div>
  );
}
