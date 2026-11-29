// Stand-in for node:path in Zotero: POSIX-style string helpers, for libraries that join virtual
// paths (deepagents' backends). Never used for real files; those go through PathUtils.
export const sep = "/";
export const delimiter = ":";
export function basename(p: string, ext?: string): string {
  const b = String(p).replace(/\/+$/, "").split("/").pop() ?? "";
  return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b;
}
export function dirname(p: string): string {
  const parts = String(p).replace(/\/+$/, "").split("/");
  parts.pop();
  return parts.join("/") || (String(p).startsWith("/") ? "/" : ".");
}
export function extname(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(i) : "";
}
export function normalize(p: string): string {
  const absolute = String(p).startsWith("/");
  const out: string[] = [];
  for (const part of String(p).split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return (absolute ? "/" : "") + out.join("/") || (absolute ? "/" : ".");
}
export function join(...parts: string[]): string {
  return normalize(parts.filter(Boolean).join("/"));
}
export function isAbsolute(p: string): boolean {
  return String(p).startsWith("/");
}
export function resolve(...parts: string[]): string {
  let out = "";
  for (const part of parts) out = isAbsolute(part) ? part : `${out}/${part}`;
  return normalize(out.startsWith("/") ? out : `/${out}`);
}
export function relative(from: string, to: string): string {
  const a = resolve(from).split("/").filter(Boolean);
  const b = resolve(to).split("/").filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
}
export const posix = { sep, delimiter, basename, dirname, extname, normalize, join, isAbsolute, resolve, relative };
export default { ...posix, posix, win32: posix };
