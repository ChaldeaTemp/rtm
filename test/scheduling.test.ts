import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import type { SessionRecord, TaskGroup } from "../src/types.js";
import { BoardScheduler, boardWaiting } from "../src/hub/board-scheduler.js";
import { idleSessions, sessionWaits } from "../src/hub/session-idle.js";

function waiting() {
  return sessionWaits(
    [{ sessionKey: "ask", groupId: "questions" }],
    [{ sessionKey: "approve", requestId: "req" }],
    (_, id) => id === "req" ? "permissions" : undefined,
  );
}

test("idle cutoffs, disabled sweeps, memory pressure and pending interactions", () => {
  function sweep(role: "lead" | "sub", minutes: number, pressure: boolean, age: number) {
    const sessions = ["ask", "approve", "busy", "active", "questions", "permissions", "free"].map((key) =>
      ({ role, sessionKey: key, groupId: key, updatedAt: 0, status: key === "busy" ? "busy" : "idle" } as SessionRecord));
    return idleSessions(sessions, role, minutes, pressure, age, waiting(), (key) => key === "active").map(s => s.sessionKey);
  }
  for (const role of ["sub", "lead"] as const) {
    const expected = role === "lead" ? ["free"] : ["questions", "permissions", "free"];
    assert.deepEqual(sweep(role, 0, false, 9999999), []);
    assert.deepEqual(sweep(role, 15, false, 899999), []);
    assert.deepEqual(sweep(role, 15, false, 900000), expected);
    const limit = role === "lead" ? 600000 : 60000;
    assert.deepEqual(sweep(role, 0, true, limit - 1), []);
    assert.deepEqual(sweep(role, 0, true, limit), expected);
  }
});

function group(groupId: string, queuedAt: number, status = "queued") {
  return { groupId, board: { status, brief: groupId, queuedAt } } as TaskGroup;
}

test("scheduler honours waiting groups, FIFO, memory pressure, concurrency and reentrant broadcasts", () => {
  const q = group("questions", 0, "running");
  const p = group("permissions", 0, "running");
  const held = group("paused", 0, "running");
  held.board!.interrupted = true;
  const archived = group("archived", 0);
  archived.archived = true;
  const groups = new Map([q, p, held, archived, group("later", 3), group("first", 1), group("next", 2)].map(g => [g.groupId, g]));
  assert.equal(boardWaiting(p, waiting()), "permission");
  assert.equal(boardWaiting(q, waiting()), "question");
  assert.equal(boardWaiting(held, waiting()), "interrupted");
  let pressure = true;
  const calls: string[] = [];
  const scheduler = new BoardScheduler({
    groups, waits: waiting, parallel: () => 2, underPressure: () => pressure,
    dispatch: async (id) => { calls.push(id); },
    changed: () => scheduler.pump(),
  });
  scheduler.pump();
  assert.deepEqual(calls, []);
  pressure = false;
  scheduler.pump();
  scheduler.pump();
  assert.deepEqual(calls, ["first", "next"]);
  groups.get("first")!.board!.stalled = true;
  scheduler.pump();
  assert.deepEqual(calls, ["first", "next", "later"]);
});

test("dispatch failure releases a slot but cannot overwrite a later attempt", async () => {
  const first = group("first", 1);
  const second = group("second", 2);
  const scheduler = new BoardScheduler({
    groups: new Map([first, second].map(g => [g.groupId, g])), waits: waiting,
    parallel: () => 1, underPressure: () => false,
    dispatch: async (id) => {
      if (id === "second") second.board = { ...second.board! };
      throw new Error("launch failed");
    },
    changed: () => scheduler.pump(),
  });
  scheduler.pump();
  await setImmediate();
  assert.equal(first.board?.status, "failed");
  assert.equal(first.board?.failReason, "launch failed");
  assert.equal(second.board?.status, "running");
});
