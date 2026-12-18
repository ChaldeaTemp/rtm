import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error plain browser module without declarations
import { boardStatus, homeCards, isPlaceholderGroup, visibleTaskGroups, workflowSessionView } from "../src/ui/task-view.js";

// @ts-expect-error plain browser module without declarations
import { buildClassicModel } from "../src/ui/board-classic-model.js";

// @ts-expect-error plain browser module without declarations
import { modelIdentity, shortModelName } from "../src/ui/session-groups.js";

test("roundtable identifies Kimi versions and MiMo effort variants without changing the model ID", () => {
  for (const id of ["kimi-code/k3.1-pro", "kimi-code/k3-256k", "k3.1-pro-highspeed"]) {
    assert.deepEqual(modelIdentity({ currentModelId: id }, "", "OpenCode"), { index: 2, name: "Kimi", model: id });
  }
  for (const effort of ["low", "medium", "high"]) {
    const id = "xiaomi-token-plan-cn/mimo-v2.6-flash/" + effort;
    assert.equal(shortModelName(id), "mimo-v2.6-flash");
    assert.deepEqual(modelIdentity(null, id, "OpenCode"), { index: 5, name: "MiMo", model: id });
  }
  assert.equal(modelIdentity({ tokenTotals: { modelId: "xiaomi/mimo-v2.6-pro/high" } }, "", "Kimi").name, "MiMo");
  assert.equal(modelIdentity(null, "openai/deepseek-chat", "Mimo").name, "DeepSeek");
  assert.equal(modelIdentity(null, "custom/unknown", "Kimi").index, -1);
});

test("workflow tab titles follow the assigned step and keep routing and review distinct", () => {
  const worker = { role: "sub", sessionKey: "agent:one", label: "wf-b" };
  const reviewer = { ...worker, sessionKey: "agent:two", label: "wf-b-review" };
  const step = { name: "核实接口", sessionKey: worker.sessionKey, reviewSessionKey: reviewer.sessionKey };
  const named = workflowSessionView(worker, { steps: [step] }, null, "验收");
  assert.equal(named.label, "核实接口");
  assert.equal(named.sessionKey, worker.sessionKey);
  assert.equal(named.workflowAlias, "wf-b");
  assert.equal(worker.label, "wf-b");
  assert.equal(workflowSessionView(reviewer, { steps: [step] }, null, "验收").label, "验收 · 核实接口");
  const saved = { workflowStep: { name: step.name, review: true } };
  assert.equal(workflowSessionView(reviewer, undefined, saved, "Review").label, "Review · 核实接口");
  const peer = { ...worker, label: "peer-codex" };
  assert.equal(workflowSessionView(peer, undefined, null, "Review"), peer);
});

test("legacy workflow tabs use the brief when only an id or a numbered name remains", () => {
  const sub = { role: "sub", sessionKey: "mock:old", label: "wf-x" };
  const task = { prompt: "负责 X 包 20 项。核查接口，输出结果。" };
  assert.equal(workflowSessionView(sub, undefined, task, "验收").label, "核查接口");
  const step = { ...task, sessionKey: sub.sessionKey, name: "步骤 1" };
  assert.equal(workflowSessionView(sub, { steps: [step] }, task, "验收").label, "核查接口");
  const review = { ...sub, label: "wf-x-review" };
  const old = { prompt: "Instructions\n<task>核查接口。检查文件</task>" };
  assert.equal(workflowSessionView(review, undefined, old, "验收").label, "验收 · 核查接口");
});

function state(extra: Record<string, unknown> = {}) {
  const group = { groupId: "grp-default", defaultTitleNumber: 1 };
  return {
    group,
    state: {
      taskGroups: new Map([[group.groupId, group]]),
      sessions: new Map(),
      workflows: new Map(),
      messagesByStream: new Map(),
      groupsWithMessages: new Set<string>(),
      ...extra,
    },
  };
}

test("the untouched first task is a placeholder and stays hidden", () => {
  const { group, state: s } = state();
  assert.equal(isPlaceholderGroup(group, s), true);
  assert.deepEqual(visibleTaskGroups(s), []);
});

test("a task with history is shown even before its messages are loaded", () => {
  const { group, state: s } = state({ groupsWithMessages: new Set(["grp-default"]) });
  assert.equal(isPlaceholderGroup(group, s), false);
});

test("loaded messages count as history too", () => {
  const { group, state: s } = state({ messagesByStream: new Map([["lead:grp-default", [{ groupId: "grp-default" }]]]) });
  assert.equal(isPlaceholderGroup(group, s), false);
});

test("home includes workbench turns without enqueuing a task or duplicating board cards", () => {
  const { state: s } = state();
  const group = { groupId: "direct", cwd: "D:/project", title: "Direct", leadAgent: "codex" };
  const published = { ...group, groupId: "published", board: { status: "running" } };
  const groups = [group, published, { ...group, groupId: "old", archived: true }];
  const snapshot = { ...s, boardCards: [published], taskGroups: new Map(groups.map(g => [g.groupId,g])) };
  const idle = buildClassicModel(homeCards(snapshot, () => false));
  assert.deepEqual(idle.idle.map((c: typeof group) => c.groupId), ["direct"]);
  assert.equal(idle.active, 1);
  const active = buildClassicModel(homeCards(snapshot, (id: string) => id === "direct"));
  assert.equal(active.groups.running.length, 2);
  assert.equal(active.idle.length, 0);
  assert.equal(active.groups.running.filter((c: any) => c.workbenchOnly).length, 1);
  assert.deepEqual(snapshot.boardCards, [published]);
  assert.equal("board" in group, false);
  assert.deepEqual(homeCards(s, () => false), []);
});

test("old and new deliveries leave attention and reflect live follow-ups in all skins", () => {
  const { state: s } = state();
  for (const status of ["delivered", "done"]) {
    const group = { groupId: "job", board: { status, deliveredAt: 100 } };
    const snapshot = { ...s, boardCards: [group], taskGroups: new Map([["job", group]]),
      pendingPermissions: new Map(), workflows: new Map() };
    const finished = homeCards(snapshot, () => false);
    assert.equal(buildClassicModel(finished).done.length, 1);
    assert.equal(buildClassicModel(finished).groups.attention.length, 0);
    assert.equal(boardStatus(group, finished), "done");
    const live = homeCards(snapshot, () => true);
    assert.equal(boardStatus(group, live), "running");
    assert.equal(buildClassicModel(live).groups.running.length, 1);
    snapshot.pendingPermissions.set("p", { groupId: "job" });
    assert.equal(boardStatus(group, homeCards(snapshot, () => true)), "waiting");
    snapshot.pendingPermissions.clear();
    snapshot.workflows.set("job", { status: "running" });
    assert.equal(boardStatus(group, homeCards(snapshot, () => false)), "running");
    assert.equal(group.board.status, status);
  }
});

test("workbench waits, workflows and project filters follow the same task group", () => {
  const { state: s } = state();
  const group = { groupId: "active", cwd: "D:/project" };
  const snapshot = { ...s, taskGroups: new Map([[group.groupId,group]]),
    sessions: new Map([["sub", {groupId:group.groupId}]]),
    pendingPermissions: new Map([["request",{sessionKey:"sub"}]]),
    workflows: new Map([[group.groupId, {status:"running"}]]) };
  const cards = homeCards(snapshot, () => false);
  assert.equal(buildClassicModel(cards).groups.attention[0].waitingReason, "permission");
  assert.equal(buildClassicModel(cards, { project:"D:/unrelated" }).active, 0);
  snapshot.pendingPermissions.clear();
  assert.equal(buildClassicModel(homeCards(snapshot, () => false)).groups.running.length, 1);
  snapshot.workflows.clear();
  assert.equal(buildClassicModel(homeCards(snapshot, () => false)).idle.length, 1);
});
