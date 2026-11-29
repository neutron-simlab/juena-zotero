// Stand-in for Node built-ins that bundled libraries import only on Node-only paths (files,
// processes, sockets). Reaching one of them in Zotero is a bug, so every member is missing.
export default {};
