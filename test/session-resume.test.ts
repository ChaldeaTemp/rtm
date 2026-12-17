import assert from "node:assert/strict";
import { test } from "node:test";
import { ThreadLedger } from "../src/hub/ledger.js";
import { buildLeadTaskState, buildSubSessionRecap, editedFilesOfMessage, editedPaths } from "../src/hub/session-resume.js";
import type { ChatMessageRecord, SessionRecord, SessionToolCall } from "../src/types.js";

const call = (extra: Partial<SessionToolCall>): SessionToolCall => ({ toolCallId: "t", title: "tool", timestamp: 1, ...extra });

function reply(agent: string, toolCalls: SessionToolCall[], timestamp = 1): ChatMessageRecord {
  return {
    messageId: `m-${agent}-${timestamp}`,
    groupId: "g1",
    streamKey: "lead:g1",
    sessionKey: "s",
    role: "assistant",
    senderLabel: agent,
    agent,
    text: "done",
    thoughtText: "",
    toolCalls,
    status: "done",
    timestamp,
  };
}

test("a restored lead only needs turns handled since it last ran", () => {
  const ledger = new ThreadLedger();
  ledger.recordTurn({ leadAgent: "a", userText: "old request", assistantSummary: "old answer" });
  ledger.recordTurn({ leadAgent: "b", userText: "other request", assistantSummary: "other answer" });
  const restored = ThreadLedger.fromState(ledger.exportState());
  restored.resumeAgent("a");
  const prompt = restored.buildLeadPrompt("a", "continue");
  assert.doesNotMatch(prompt, /old answer/);
  assert.match(prompt, /other answer/);
  restored.forgetAgent("a");
  assert.match(restored.buildLeadPrompt("a", "continue"), /old answer/);
});

test("only tool calls that wrote files count as edits", () => {
  assert.deepEqual(editedPaths(call({ kind: "edit", diffs: [{ path: "a.ts", newText: "x" }, { path: "a.ts", newText: "y" }] })), ["a.ts"]);
  assert.deepEqual(editedPaths(call({ kind: "edit", locations: [{ path: "b.ts" }] })), ["b.ts"]);
  assert.deepEqual(editedPaths(call({ kind: "read", locations: [{ path: "c.ts" }] })), []);
  assert.deepEqual(editedPaths(call({ kind: "execute" })), []);
});

test("edited files are shown relative to the task directory", () => {
  const message = reply("codex", [
    call({ kind: "edit", locations: [{ path: "/work/app/src/a.ts" }] }),
    call({ kind: "edit", locations: [{ path: "/elsewhere/b.ts" }] }),
  ]);
  assert.deepEqual(editedFilesOfMessage(message, "/work/app"), ["src/a.ts", "/elsewhere/b.ts"]);
  // "/D:/..." is how some adapters spell a Windows path.
  if (process.platform === "win32") {
    const odd = reply("agy", [call({ kind: "edit", locations: [{ path: "/D:/work/app/out/report.md" }] })]);
    assert.deepEqual(editedFilesOfMessage(odd, "D:\\work\\app"), ["out/report.md"]);
  }
});

test("the task state carries progress, open workflow steps, context index, files and sub-sessions", () => {
  const block = buildLeadTaskState({
    cwd: "/work/app",
    progress: {
      groupId: "g1",
      goal: "Ship CSV export",
      summary: "UI done, tests pending",
      items: [
        { title: "Define rules", status: "completed" },
        { title: "Run integration", status: "blocked", note: "waiting for the build slot" },
      ],
      updatedAt: 1,
    },
    workflow: {
      groupId: "g1",
      status: "failed",
      steps: [
        { id: "impl", name: "Implement", agent: "codex", status: "completed" },
        { id: "test", name: "Edge cases", agent: "claude", status: "failed", error: "2 tests failing" },
      ],
    } as never,
    context: {
      groupId: "g1",
      sections: [
        { key: "common", kind: "common", content: "Columns keep the on-screen order.", updatedAt: 1 },
        { key: "csv-format", kind: "section", summary: "Quoting and encoding", content: "long", updatedAt: 1 },
        { key: "result:impl", kind: "result", summary: "Result of Implement", content: "long", updatedAt: 1 },
      ],
    } as never,
    messages: [
      reply("codex", [call({ kind: "edit", locations: [{ path: "/work/app/src/export.ts" }], timestamp: 5 })], 5),
      reply("claude", [call({ kind: "edit", locations: [{ path: "/work/app/src/export.ts" }], timestamp: 9 })], 9),
      reply("claude", [call({ kind: "read", locations: [{ path: "/work/app/README.md" }] })], 10),
      reply("agy", [call({ kind: "edit", locations: [{ path: "/home/me/.agent/scratch/tmp.py" }], timestamp: 11 })], 11),
    ],
    sessions: [
      { role: "lead", agent: "codex", name: "g1__lead", label: "Lead", status: "closed" },
      { role: "sub", agent: "claude", name: "csv-tests", label: "CSV tests", status: "closed" },
    ] as unknown as SessionRecord[],
  });

  assert.match(block, /^<task_state>/);
  assert.match(block, /Goal: Ship CSV export/);
  assert.match(block, /\[x\] Define rules/);
  assert.match(block, /\[!\] Run integration — waiting for the build slot/);
  assert.match(block, /Workflow: failed \(1 of 2 steps completed\)/);
  assert.match(block, /- test "Edge cases" \(claude\): failed — 2 tests failing/);
  assert.doesNotMatch(block, /- impl "Implement"/);
  assert.match(block, /Columns keep the on-screen order\./);
  assert.match(block, /- csv-format: Quoting and encoding/);
  assert.match(block, /- result:impl/);
  assert.match(block, /- src\/export\.ts \(codex, claude, 2 edits\)/);
  assert.doesNotMatch(block, /README\.md/);
  assert.match(block, /Outside the task directory, 1 more file was written/);
  assert.ok(block.indexOf("src/export.ts") < block.indexOf("scratch/tmp.py"), "task files come before scratch files");
  assert.match(block, /- claude · CSV tests \(closed\)/);
  assert.doesNotMatch(block, /g1__lead/);
});

test("a task the workbench knows nothing about yields no block", () => {
  assert.equal(buildLeadTaskState({ messages: [], sessions: [] }), "");
});

test("the handoff carries the files each turn edited and the task state, once", () => {
  const ledger = new ThreadLedger();
  ledger.recordTurn({ leadAgent: "codex", userText: "add export", assistantSummary: "Added it.", filesEdited: ["src/export.ts"] });
  let asked = 0;
  const state = () => {
    asked += 1;
    return "<task_state>\nSTATE\n</task_state>";
  };

  // The agent that handled the turn already knows it: no handoff, and the state is not even built.
  assert.equal(ledger.buildLeadPromptWithMeta("codex", "next", state).prompt, "next");
  assert.equal(asked, 0);

  const taken = ledger.buildLeadPromptWithMeta("claude", "next", state);
  assert.match(taken.prompt, /Files edited: src\/export\.ts/);
  assert.ok(taken.prompt.indexOf("</handoff_context>") < taken.prompt.indexOf("<task_state>"));
  assert.ok(taken.prompt.endsWith("\n\nnext"));
  assert.ok(taken.handoffTokens > 0);

  // After a restart nothing is marked as seen, so the original lead gets it too.
  const restored = ThreadLedger.fromState(ledger.exportState());
  assert.match(restored.buildLeadPromptWithMeta("codex", "next", state).prompt, /<task_state>/);
});

test("a failing state builder does not block the handoff", () => {
  const ledger = new ThreadLedger();
  ledger.recordTurn({ leadAgent: "codex", userText: "a", assistantSummary: "b" });
  const prompt = ledger.buildLeadPromptWithMeta("claude", "next", () => {
    throw new Error("boom");
  }).prompt;
  assert.match(prompt, /<handoff_context>/);
  assert.doesNotMatch(prompt, /task_state/);
});

function exchange(n: number, size = 40): ChatMessageRecord[] {
  const base = { groupId: "g1", streamKey: "sub:s", sessionKey: "s", senderLabel: "x", thoughtText: "", toolCalls: [], status: "done" as const };
  return [
    { ...base, messageId: `q${n}`, role: "caller", text: `request ${n} ${"q".repeat(size)}`, timestamp: n * 10 },
    { ...base, messageId: `a${n}`, role: "assistant", agent: "claude", text: `reply ${n} ${"a".repeat(size)}`, timestamp: n * 10 + 1 },
  ];
}

test("a short sub-session is recapped in full", () => {
  const recap = buildSubSessionRecap({ messages: [...exchange(1), ...exchange(2)] });
  assert.match(recap, /^<previous_session>/);
  assert.match(recap, /What this session was first asked\nrequest 1 /);
  assert.match(recap, /\[Your reply\]\nreply 1 /);
  assert.match(recap, /\[Request\]\nrequest 2 /);
  assert.doesNotMatch(recap, /In between/);
  assert.ok(recap.endsWith("</previous_session>\n\n"));
});

test("a long sub-session keeps its first request, the thread in between and the newest exchanges", () => {
  const messages = Array.from({ length: 30 }, (_, i) => exchange(i + 1, 900)).flat();
  const recap = buildSubSessionRecap({ messages });
  assert.ok(recap.length < 9500, `recap is ${recap.length} characters`);
  assert.match(recap, /What this session was first asked\nrequest 1 /);
  assert.match(recap, /In between \(\d+ messages not shown/);
  assert.match(recap, /- request 15 q+…/);
  assert.match(recap, /\[Your reply\]\nreply 30 /);
  // Replies from the middle are dropped; only the requests stay, as one line each.
  assert.doesNotMatch(recap, /reply 15 /);
});

test("the recap lists the files the session changed", () => {
  const [question, answer] = exchange(1);
  answer!.toolCalls = [
    call({ kind: "edit", locations: [{ path: "/work/app/src/export.ts" }], timestamp: 3 }),
    call({ kind: "edit", locations: [{ path: "/work/app/src/export.ts" }], timestamp: 4 }),
    call({ kind: "read", locations: [{ path: "/work/app/README.md" }] }),
  ];
  const recap = buildSubSessionRecap({ messages: [question!, answer!], cwd: "/work/app" });
  assert.match(recap, /Files you changed in this session/);
  assert.match(recap, /- src\/export\.ts \(2 edits\)/);
  assert.doesNotMatch(recap, /README\.md/);
});

test("a session with no history gets no recap", () => {
  assert.equal(buildSubSessionRecap({ messages: [] }), "");
});
