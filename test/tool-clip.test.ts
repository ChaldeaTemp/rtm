import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clipHeadTail,
  compactToolCall,
  MAX_TOOL_DIFF_COUNT,
  MAX_TOOL_LOCATIONS,
  MAX_TOOL_OUTPUT_CHARS,
} from "../src/hub/tool-clip.js";
import type { SessionToolCall } from "../src/types.js";

test("short text is left alone", () => {
  assert.deepEqual(clipHeadTail("hello", 10), { value: "hello", truncated: false });
});

test("long text keeps its head and tail and says what was cut", () => {
  const text = `${"a".repeat(600)}${"b".repeat(400)}`;
  const clipped = clipHeadTail(text, 100);
  assert.equal(clipped.truncated, true);
  assert.ok(clipped.value.startsWith("a".repeat(60)));
  assert.ok(clipped.value.endsWith("b".repeat(40)));
  assert.match(clipped.value, /900/);
});

test("a tool call's output, diffs and locations are bounded", () => {
  const call = {
    toolCallId: "t1",
    title: "run",
    status: "completed",
    timestamp: 1,
    outputText: "x".repeat(MAX_TOOL_OUTPUT_CHARS * 3),
    diffs: Array.from({ length: MAX_TOOL_DIFF_COUNT + 3 }, (_, i) => ({ path: `f${i}`, newText: "n" })),
    locations: Array.from({ length: MAX_TOOL_LOCATIONS + 5 }, (_, i) => ({ path: `p${i}` })),
  } as unknown as SessionToolCall;
  const compact = compactToolCall(call);
  assert.ok((compact.outputText ?? "").length < MAX_TOOL_OUTPUT_CHARS + 200);
  assert.equal(compact.outputTruncated, true);
  assert.equal(compact.diffs?.length, MAX_TOOL_DIFF_COUNT);
  assert.equal(compact.locations?.length, MAX_TOOL_LOCATIONS);
});

test("compacting twice changes nothing more", () => {
  const call = { toolCallId: "t1", title: "run", timestamp: 1, outputText: "y".repeat(50_000) } as unknown as SessionToolCall;
  const once = compactToolCall(call);
  // The restore pass relies on this to tell which saved messages it really changed.
  assert.equal(JSON.stringify(compactToolCall(once)).length, JSON.stringify(once).length);
});

test("a large structured input is not cut again once it has been serialized and clipped", () => {
  const call = { toolCallId: "t2", title: "write", timestamp: 1, rawInput: { content: "z".repeat(9000), more: "w".repeat(9000) } } as unknown as SessionToolCall;
  const once = compactToolCall(call);
  assert.deepEqual(compactToolCall(once), once);
});
