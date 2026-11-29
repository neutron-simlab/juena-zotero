// LangGraph's own checkpointer conformance suite against SqliteSaver (vitest, which the suite is
// written for: `npm run test:checkpointer`).
//
// Run under the name of LangGraph's official SQLite saver, whose storage this follows: every
// checkpoint holds all its channel values, not only the changed ones. The suite skips exactly one
// test for that saver ("should only store channel_values that have changed"), and it must not apply
// here either: chats keep only their latest checkpoint, which therefore has to be complete.

import { validate } from "@langchain/langgraph-checkpoint-validation";
import { openNodeDb } from "@juena-zotero/sqlite/node";
import { SqliteSaver } from "./sqlite.ts";

validate<SqliteSaver>({
  checkpointerName: "@langchain/langgraph-checkpoint-sqlite",
  createCheckpointer: () => new SqliteSaver(openNodeDb()),
});
