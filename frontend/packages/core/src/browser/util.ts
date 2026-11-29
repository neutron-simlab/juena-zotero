// Stand-in for node:util in Zotero: the few helpers bundled libraries (micromatch) touch.
export function inspect(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
export function deprecate<T>(fn: T): T {
  return fn;
}
export function promisify(fn: (...args: any[]) => void) {
  return (...args: unknown[]) =>
    new Promise((resolve, reject) => fn(...args, (error: unknown, value: unknown) => (error ? reject(error) : resolve(value))));
}
export function isDeepStrictEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
export const types = {};
export default { inspect, deprecate, promisify, isDeepStrictEqual, types };
