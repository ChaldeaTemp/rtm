// The session key is the selection identity. Neither task retries nor a model change
// should move a session to another agent or make it look newly created.
export function agentGroups(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.agentId)) groups.set(row.agentId, []);
    groups.get(row.agentId).push(row);
  }
  for (const group of groups.values()) group.sort((a, b) => b.createdAt - a.createdAt || a.key.localeCompare(b.key));
  return groups;
}

/** @type {Array<[string, RegExp]>} */
const families = [
  ["GPT", /gpt|codex|openai|^o[134]\b/i],
  ["Claude", /claude|anthropic|sonnet|opus|haiku/i],
  ["Kimi", /kimi|moonshot|^k[23](?:\.\d+)?(?:-|$)/i],
  ["Gemini", /gemini/i],
  ["DeepSeek", /deep[-_ ]?seek/i],
  ["MiMo", /mimo/i],
];

// A gateway may append an effort preset after the model, e.g. xiaomi/mimo-v2.6-flash/high.
// Keep the original ID for routing, grouping variants and tooltips.
export function shortModelName(model) {
  const parts = model.split("/").filter(Boolean);
  if (parts.length > 1 && /^(low|medium|high|xhigh|minimal|max)$/i.test(parts.at(-1))) parts.pop();
  return parts.at(-1) || "";
}

export function modelIdentity(session, fallback, agentName) {
  const model = [session?.currentModelId, fallback, session?.tokenTotals?.modelId].find(
    (value) => value && !/^(default|auto)$/i.test(value),
  ) || "";
  const name = shortModelName(model) || agentName;
  // The CLI label alone cannot identify which model handled this request.
  const index = model ? families.findIndex(([, pattern]) => pattern.test(name)) : -1;
  return { index, name: families[index]?.[0] || name, model: model || agentName };
}

export function leadSession(state, group) {
  return [...state.sessions.values()].find(
    (s) => s.groupId === group.groupId && s.role === "lead" && s.agent === group.leadAgent,
  );
}
export function leadIdentity(state, group, agentName) {
  return modelIdentity(leadSession(state, group), group.leadModel, agentName);
}

// The same normalized rows drive tabs, parallel previews and the roundtable scene.
export function subSessions(s, groupId, agentName) {
  const tasks = latestTasks(s, groupId);
  const requests = new Map(
    [...s.pendingQuestions.values(), ...s.pendingPermissions.values()].map((p) => [p.sessionKey, p]),
  );
  const rows = [];
  for (const session of s.sessions.values()) {
    if (session.groupId !== groupId || session.role !== "sub") continue;
    const key = "sub:" + session.sessionKey;
    const task = tasks.get(session.sessionKey);
    const last = s.messagesByStream.get(key)?.at(-1);
    const pending = requests.get(session.sessionKey);
    const state = pending
      ? "waiting"
      : session.status === "busy" ||
          session.status === "starting" ||
          s.sendingStreams.has(key) ||
          last?.status === "streaming"
        ? "running"
        : session.status === "error" || last?.status === "error"
          ? "failed"
          : last?.role === "assistant" && last.status === "done"
            ? "completed"
            : task?.status || "idle";
    const name = session.label || session.name || session.sessionKey;
    const agent = agentName(session.agent),
      alias = session.workflowAlias || "";
    const identity = modelIdentity(session, task?.model, agent);
    rows.push({
      key,
      name,
      agent,
      agentId: session.agent,
      identity,
      alias,
      state,
      createdAt: Number(session.createdAt) || 0,
      worktree: session.isWorktree,
      tip: [...new Set([name, agent, identity.model, alias].filter(Boolean))].join(" · "),
      body:
        pending?.title ||
        pending?.toolTitle ||
        last?.text ||
        session.lastTool ||
        task?.outputText ||
        task?.prompt ||
        session.lastError ||
        "",
    });
  }
  return rows;
}

function latestTasks(state, groupId) {
  const tasks = new Map();
  for (const task of state.tasks.values()) {
    if (task.groupId !== groupId) continue;
    const prev = tasks.get(task.targetSessionKey);
    if (!prev || task.createdAt >= prev.createdAt) tasks.set(task.targetSessionKey, task);
  }
  return tasks;
}

// The home scene and the conversation must agree on which source owns the current step.
export function sessionProgress(state, group, activeSession) {
  const progress = state.progress.get(group.groupId);
  const plan = Array.isArray(activeSession?.plan) ? activeSession.plan : [];
  const tasks = latestTasks(state, group.groupId);
  const parallel = [...tasks.values()].map((task) => ({
    title: state.sessions.get(task.targetSessionKey)?.label || task.targetAgent,
    status: task.status === "running" ? "in_progress" : task.status === "failed" ? "blocked" : task.status,
    note: task.error || task.targetAgent,
  }));
  const workflow = state.workflows.get(group.groupId);
  const steps = workflow?.status !== "draft" ? workflow?.steps || [] : [];
  const useWorkflow =
    steps.length &&
    (workflow.status === "running" || !progress?.items?.length || workflow.updatedAt >= progress.updatedAt);
  const items = useWorkflow
    ? steps.map((step) => ({
        title: step.name || step.id,
        note: step.error || step.agent,
        status:
          step.status === "running"
            ? "in_progress"
            : ["failed", "cancelled", "blocked"].includes(step.status)
              ? "blocked"
              : step.status,
      }))
    : progress?.items?.length
      ? progress.items
      : plan.length
        ? plan.map((p) => ({ title: p.content, status: p.status }))
        : parallel;
  const done = items.filter((i) => i.status === "completed").length;
  const blocked = items.find((i) => i.status === "blocked");
  const now = blocked || items.find((i) => i.status === "in_progress") || items.find((i) => i.status !== "completed");
  return { progress, workflow, useWorkflow, parallel, items, done, blocked, now };
}
