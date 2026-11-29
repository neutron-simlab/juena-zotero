// Run settings shared by every agent run.

/**
 * LangGraph's step limit per run. Deep answers take up to 4 rounds of 40 tool calls, each call
 * about 2 steps plus the model's; 500 leaves room for that and still stops a runaway loop.
 */
export const RECURSION_LIMIT = 500;
