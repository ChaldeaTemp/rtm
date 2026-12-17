import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { HubStateStore, type PersistedIndexState } from "../src/hub/state-store.js";
import type { ChatMessageRecord, StorageWarning } from "../src/types.js";

function emptyIndex(groups: string[] = ["g1"]): PersistedIndexState {
  return {
    defaultGroupId: groups[0] ?? "g1",
    groupCounter: groups.length,
    groups: groups.map((groupId) => ({ groupId }) as never),
    ledgers: [],
    tasks: [],
    artifacts: [],
    workflows: [],
    sessions: [],
    telemetry: { turnSeq: 0, totals: {} as never, byAgent: {}, recentTurns: [] },
  };
}

function message(id: string, groupId = "g1", text = id, timestamp = 1): ChatMessageRecord {
  return {
    messageId: id,
    groupId,
    streamKey: `lead:${groupId}`,
    sessionKey: "s",
    role: "user",
    senderLabel: "You",
    text,
    thoughtText: "",
    toolCalls: [],
    status: "done",
    timestamp,
  };
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rtm-store-test-"));
  const file = path.join(dir, "state.json");
  const messages = new Map<string, ChatMessageRecord>();
  const warnings: StorageWarning[] = [];
  const open = (groups?: string[]) =>
    new HubStateStore(file, () => emptyIndex(groups), (id) => messages.get(id), (w) => warnings.push(w));
  const put = (store: HubStateStore, msg: ChatMessageRecord) => {
    messages.set(msg.messageId, msg);
    store.markMessage(msg);
  };
  return { dir, file, messages, warnings, open, put };
}

test("messages are saved per task and the index stays free of them", () => {
  const { dir, file, open, put } = setup();
  const store = open(["g1", "g2"]);
  put(store, message("a", "g1", "one", 1));
  put(store, message("b", "g2", "two", 2));
  store.flush();

  const index = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(index.version, 2);
  assert.equal("messages" in index, false);
  assert.deepEqual(fs.readdirSync(path.join(dir, "messages")).sort(), ["g1.jsonl", "g2.jsonl"]);

  const loaded = open(["g1", "g2"]).load();
  assert.deepEqual(loaded?.messages.map((m) => m.text), ["one", "two"]);
});

test("shutdown drains pending writes and ignores later session teardown events", async () => {
  const { file, warnings, open, put } = setup();
  const groups = ["g1"];
  const store = open(groups);
  put(store, message("before"));
  const writing = store.flushAsync();
  put(store, message("final"));
  await store.finish();
  await writing;
  groups.splice(0);
  store.schedule();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).groups.length, 1);
  assert.deepEqual(open().load()?.messages.map(m => m.text), ["before", "final"]);
  assert.deepEqual(warnings, []);
});

test("a later write of the same message wins, and deletions stick", () => {
  const { open, put, messages } = setup();
  const store = open();
  put(store, message("a", "g1", "draft"));
  put(store, message("b", "g1", "keep", 2));
  store.flush();
  put(store, message("a", "g1", "final"));
  store.flush();
  messages.delete("b");
  store.markMessageDeleted("g1", "b");
  store.flush();

  const loaded = open().load();
  assert.deepEqual(loaded?.messages.map((m) => [m.messageId, m.text]), [["a", "final"]]);
});

test("saving one message does not rewrite the others", () => {
  const { dir, open, put } = setup();
  const store = open();
  put(store, message("a", "g1", "x".repeat(1000)));
  store.flush();
  const before = fs.statSync(path.join(dir, "messages", "g1.jsonl")).size;
  put(store, message("b", "g1", "y", 2));
  store.flush();
  const after = fs.statSync(path.join(dir, "messages", "g1.jsonl")).size;
  assert.ok(after - before < 400, `appended ${after - before} bytes`);
});

test("dropping a task removes its message file", () => {
  const { dir, open, put } = setup();
  const store = open();
  put(store, message("a"));
  store.flush();
  store.dropGroup("g1");
  store.flush();
  assert.deepEqual(fs.readdirSync(path.join(dir, "messages")), []);
});

test("a torn last line does not lose the rest of the file", () => {
  const { dir, open, put } = setup();
  const store = open();
  put(store, message("a"));
  store.flush();
  fs.appendFileSync(path.join(dir, "messages", "g1.jsonl"), '{"m":{"messageId":"b","gro');
  assert.deepEqual(open().load()?.messages.map((m) => m.messageId), ["a"]);
});

test("a version 1 file is migrated and kept as a backup", () => {
  const { dir, file, open } = setup();
  fs.writeFileSync(
    file,
    JSON.stringify({ version: 1, savedAt: 1, ...emptyIndex(), messages: [message("a", "g1", "old")] }),
  );
  const store = open();
  const loaded = store.load();
  assert.deepEqual(loaded?.messages.map((m) => m.text), ["old"]);
  assert.ok(fs.existsSync(path.join(dir, "state.v1-backup.json")));
  store.flush();
  assert.equal("messages" in JSON.parse(fs.readFileSync(file, "utf8")), false);
  assert.deepEqual(open().load()?.messages.map((m) => m.text), ["old"]);
});

test("an unreadable index is moved aside, never overwritten", () => {
  const { dir, file, open, warnings } = setup();
  fs.writeFileSync(file, '{"version":2,"groups":[');
  const store = open();
  assert.equal(store.load(), undefined);
  const moved = fs.readdirSync(dir).filter((n) => n.startsWith("state.corrupt-"));
  assert.equal(moved.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, moved[0]!), "utf8"), '{"version":2,"groups":[');
  assert.equal(warnings[0]?.kind, "load-corrupt");
  store.flush();
  assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith("state.corrupt-")).length, 1);
});

test("a newer, unknown version is moved aside too", () => {
  const { dir, file, open, warnings } = setup();
  fs.writeFileSync(file, JSON.stringify({ version: 99, groups: [] }));
  assert.equal(open().load(), undefined);
  assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith("state.unsupported-")).length, 1);
  assert.equal(warnings[0]?.kind, "load-unsupported");
});

test("the backup of the last good index is used when the index is unreadable", () => {
  const { file, open, put, warnings } = setup();
  const first = open();
  put(first, message("a", "g1", "kept"));
  first.flush();
  open().load(); // a clean load refreshes the backup
  fs.writeFileSync(file, "not json");
  const loaded = open().load();
  assert.equal(loaded?.groups.length, 1);
  assert.deepEqual(loaded?.messages.map((m) => m.text), ["kept"]);
  assert.deepEqual(warnings.map((w) => w.kind), ["load-corrupt", "restored-from-backup"]);
});

test("without a usable backup, orphaned message files are set aside", () => {
  const { dir, file, open, put } = setup();
  const first = open();
  put(first, message("a"));
  first.flush();
  fs.writeFileSync(file, "not json");
  assert.equal(open().load(), undefined);
  assert.equal(fs.existsSync(path.join(dir, "messages")), false);
  assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith("messages.orphaned-")).length, 1);
});

test("a failed save is reported once and retried", () => {
  const { dir, open, put, warnings } = setup();
  const store = open();
  // A file where the messages directory should be makes every append fail.
  fs.writeFileSync(path.join(dir, "messages"), "in the way");
  put(store, message("a"));
  store.flush();
  store.flush();
  assert.deepEqual(warnings.map((w) => w.kind), ["save-failed"]);
  fs.rmSync(path.join(dir, "messages"));
  store.flush();
  assert.deepEqual(open().load()?.messages.map((m) => m.messageId), ["a"]);
});
