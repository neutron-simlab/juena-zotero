// esbuild loads .css files as text (see build.mjs); the panel injects them into Zotero's window.
declare module "*.css" {
  const css: string;
  export default css;
}

// The KaTeX stylesheet with its fonts pointed at the add-on (see build.mjs).
declare module "katex-css" {
  const css: string;
  export default css;
}
