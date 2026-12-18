// Only decorate browser records. The stable wf-* session name is also an ACP routing key.
export function workflowSessionView(session, workflow, task, reviewLabel) {
  const alias = session.workflowAlias || session.label || session.name?.split("__sub__").pop();
  if (session.role !== "sub" || !alias?.startsWith("wf-")) return session;
  const key = session.sessionKey;
  const step = workflow?.steps.find(s => s.sessionKey === key || s.reviewSessionKey === key);
  const prompt = (step?.prompt || task?.prompt || "").slice(0, 1200);
  const review = step ? step.reviewSessionKey === key :
    task?.workflowStep?.review ?? (alias.endsWith("-review") && prompt.includes("<task>"));
  const id = alias.slice(3, review ? -7 : undefined);
  let title = (step?.name || task?.workflowStep?.name || "").trim();
  if (!title || title === id || title === alias || /^(?:步骤|step)?\s*\d+$/i.test(title)) {
    // Older tasks have no saved name. Skip the review instructions and short assignment counts.
    const brief = prompt.split("<task>").pop().split("</task>")[0].trim()
      .replace(/^负责[^。\n]{1,20}\d+\s*项。\s*/, "");
    const line = brief.split(/[。；，\n]|[.;]\s/).find(part => part.trim().length > 1)?.trim();
    title = line && !line.startsWith("<") ? line.slice(0, 36) : id.replace(/[-_]+/g, " ");
  }
  return { ...session, workflowAlias: alias, label: review ? reviewLabel + " · " + title : title };
}

// Shared selection rules: an archived task is only opened by an explicit user action.
export function isPlaceholderGroup(group, state) {
  return group.groupId === "grp-default" && group.defaultTitleNumber === 1 &&
    !group.archived && !group.board && !state.workflows?.has(group.groupId) &&
    // Messages of other tasks are loaded on demand, so the hub also says which tasks have any.
    !state.groupsWithMessages?.has(group.groupId) &&
    ![...state.messagesByStream.values()].some((items) => items.some((m) => m.groupId === group.groupId)) &&
    ![...state.sessions.values()].some((s) => s.groupId === group.groupId);
}

export function visibleTaskGroups(state) {
  return [...state.taskGroups.values()].filter((group) => !isPlaceholderGroup(group, state));
}

export function nextActiveGroupId(state) {
  return visibleTaskGroups(state).find((group) => !group.archived)?.groupId || "";
}

// Workbench conversations are never queue entries. Derive their display state
// from the same live data as the sidebar without changing the hub's board.
export function homeCards(state, isBusy) {
  const cards = Array.isArray(state.boardCards) ? state.boardCards : [];
  if (!state.taskGroups) return cards;
  const published = new Set(cards.map(c => c.groupId));
  const waits = new Map();
  for (const [type, requests] of [["question", state.pendingQuestions], ["permission", state.pendingPermissions]]) {
    for (const r of requests?.values() || []) {
      const id = r.groupId || state.sessions.get(r.sessionKey)?.groupId || state.defaultGroupId;
      if (id) waits.set(id, type);
    }
  }
  const direct = [];
  for (const group of visibleTaskGroups(state)) {
    const { groupId, title, defaultTitleNumber, leadAgent, cwd, createdAt, updatedAt } = group;
    if (group.archived || group.board || published.has(groupId)) continue;
    const waitingReason = waits.get(groupId);
    const running = waitingReason || state.workflows?.get(groupId)?.status === "running" || isBusy(groupId);
    direct.push({
      groupId, title, defaultTitleNumber, leadAgent, cwd, updatedAt, workbenchOnly: true,
      waiting: Boolean(waitingReason), waitingReason,
      board: { status: running ? "running" : "idle", queuedAt: createdAt, summary: state.progress?.get(groupId)?.summary },
    });
  }
  direct.sort((a,b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return cards.concat(direct);
}

export function boardStatus(group, cards) {
  const card = cards.find((item) => item.groupId === group.groupId);
  const board = card?.board || group.board;
  if (!board) return "";
  return board.status === "running" && (card ? card.waiting : board.interrupted || board.stalled)
    ? "waiting" : board.status;
}
