import "../scripts/isolate-data.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { AgentHubServer } from "../src/hub/server.js";
import { recoverableId } from "../src/hub/acp-session.js";
import type { SessionRecord } from "../src/types.js";

test("recovery requires the same session, agent, task, role and workspace", () => {
  const saved = {
    sessionKey: "a:x", name: "x", agent: "a", groupId: "g", role: "lead",
    acpSessionId: "old", baseCwd: process.cwd(), effectiveCwd: process.cwd(),
    isWorktree: false, tokenTotals: { turns: 1 },
  } as SessionRecord;
  assert.equal(recoverableId(saved, saved), "old");
  for (const patch of [{ agent: "b" }, { groupId: "g2" }, { sessionKey: "a:y" },
    { role: "sub" as const }, { effectiveCwd: ".." }, { baseCwd: ".." }, { isWorktree: true }]) {
    assert.equal(recoverableId(saved, { ...saved, ...patch }), undefined);
  }
  assert.equal(recoverableId({ ...saved, tokenTotals: undefined }, saved), undefined);
});

test("native restart, archive, idle wake and failure fallback use the right prompt and session", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "rtm-native-"));
  const agent = "mock-resume";
  const start = async (mode: string) => {
    const hub = new AgentHubServer({ baseCwd: cwd, defaultLead: agent, persistState: true, writeRuntimeFile: false });
    const url = await hub.start(0);
    const save = await fetch(url + "/api/agents/save", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: agent, label: agent, enabled: true, description: "mock",
        command: process.execPath, args: [path.resolve("scripts/mock-agent.mjs")],
        env: { MOCK_STATE_DIR: cwd, MOCK_RECOVERY: mode } }),
    });
    assert.equal(save.ok, true);
    return hub;
  };
  const log = () => fs.readFileSync(path.join(cwd, "session-turns.log"), "utf8").trim()
    .split(/\r?\n/).map(line => JSON.parse(line));
  let hub = await start("resume");
  try {
    const { groupId } = hub.createGroup({ title: "recovery", leadAgent: agent, cwd });
    const first = await hub.runLeadChat({ groupId, prompt: "ORIGINAL-LEAD" });
    const key = first.sessionKey;
    const original = hub.pool.getSession(key)!.acpSessionId;
    assert.ok(original);
    await hub.stop();
    hub = await start("resume");
    hub.warmLeadSession(groupId);
    await hub.runLeadChat({ groupId, prompt: "SECOND-LEAD" });
    assert.equal(hub.pool.getSession(key)?.acpSessionId, original);
    assert.equal(log().at(-2).event, "session/resume");
    assert.ok(log().at(-2).mcp.includes("agent-hub-peers"));
    assert.doesNotMatch(log().at(-1).preview, /ORIGINAL-LEAD|handoff_context/);
    hub.updateGroup({ groupId, archived: true });
    hub.updateGroup({ groupId, archived: false });
    await hub.runLeadChat({ groupId, prompt: "THIRD-LEAD" });
    assert.equal(hub.pool.getSession(key)?.acpSessionId, original);
    await hub.stop();
    hub = await start("retry");
    const reply = await hub.runLeadChat({ groupId, prompt: "FOURTH-LEAD" });
    assert.equal(hub.pool.getSession(key)?.acpSessionId, original);
    assert.deepEqual(log().slice(-3).map(r => r.event), ["session/resume", "session/load", "prompt"]);
    assert.ok(reply.outputText);
    assert.doesNotMatch(reply.outputText, /OLD-REPLAY/);
    assert.doesNotMatch(log().at(-1).preview, /handoff_context/);

    const task = await hub.askPeer({ groupId, targetAgent: agent, session: "helper", callerAgent: agent,
      callerSession: key, depth: 0, isolateWorktree: false, prompt: "ORIGINAL-SUB" });
    const sub = task.targetSessionKey;
    assert.equal(task.status, "completed");
    await setImmediate(); // The dispatch finally block releases the active assistant.
    const subId = hub.pool.getSession(sub)?.acpSessionId;
    assert.ok(subId);
    assert.ok(hub.sweepIdleSubSessions(Date.now() + 16 * 60000).includes(sub));
    await hub.runSubSessionChat({ sessionKey: sub, prompt: "NEW-SUB" });
    assert.equal(hub.pool.getSession(sub)?.acpSessionId, subId);
    assert.doesNotMatch(log().at(-1).preview, /ORIGINAL-SUB/);
    await hub.stop();
    hub = await start("missing");
    await hub.runLeadChat({ groupId, prompt: "FALLBACK" });
    assert.notEqual(hub.pool.getSession(key)?.acpSessionId, original);
    assert.match(log().at(-1).preview, /ORIGINAL-LEAD/);
    await hub.runSubSessionChat({ sessionKey: sub, prompt: "FALLBACK-SUB" });
    assert.notEqual(hub.pool.getSession(sub)?.acpSessionId, subId);
    assert.match(log().at(-1).preview, /ORIGINAL-SUB/);
  } finally {
    await hub.stop();
  }
});
