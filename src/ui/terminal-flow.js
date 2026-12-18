import { getLocale, t } from "./i18n.js";
import { icon } from "./terminal-icons.js";

export const tr = (zh, en) => (getLocale() === "en" ? en : zh);
export const esc = (value) => window.HUB_APP.escapeHtml(String(value ?? ""));
export const project = (path) => path?.split(/[\\/]/).filter(Boolean).pop() || "RTM";
export const number = (id) => "#" + id.replace(/^grp-/, "").slice(-6);
export const clock = (time) => new Date(time).toTimeString().slice(0, 8);
export const themeIcon = () => icon(document.body.classList.contains("dark") ? "sun" : "moon");
export const themeTitle = () =>
  t(document.body.classList.contains("dark") ? "switchToLightTheme" : "switchToDarkTheme");

const states = {
  running: ["运行中", "Running"],
  queued: ["排队", "Queued"],
  completed: ["已完成", "Completed"],
  failed: ["失败", "Failed"],
  cancelled: ["已取消", "Cancelled"],
  waiting: ["待决策", "Waiting"],
  delivered: ["待验收", "For review"],
  done: ["已验收", "Accepted"],
  idle: ["空闲", "Idle"],
};
export const statusLabel = (state) => (states[state] ? tr(...states[state]) : state);

export function activity(group) {
  const { STATE: s, agentName } = window.HUB_APP;
  const id = group.groupId;
  const board = group.board;
  const sessions = [...s.sessions.values()].filter((a) => a.groupId === id);
  const lead = sessions.find((a) => a.role === "lead" && a.agent === group.leadAgent);
  const rows = new Map();
  const log = [];
  function add(key, agent, status, text, sessionKey) {
    const row = { key, agent, name: agentName(agent), status, text, sessionKey, index: rows.size };
    rows.set(key, row);
    return row;
  }
  const main = add(
    "lead:" + id,
    group.leadAgent,
    group.waiting ? "waiting" : board?.status || "idle",
    "",
    lead?.sessionKey,
  );
  function event(row, at, text) {
    if (at && text) log.push({ row, at, text });
  }
  event(main, board?.queuedAt, tr("加入队列", "Queued"));
  event(main, board?.startedAt, tr("开始任务", "Started"));
  const tasks = [...s.tasks.values()].filter((a) => a.groupId === id).sort((a, b) => a.createdAt - b.createdAt);
  for (const task of tasks) {
    const key = "sub:" + task.targetSessionKey;
    const row = rows.get(key) || add(key, task.targetAgent, task.status, "", task.targetSessionKey);
    row.status = task.status;
    row.text = task.error || task.prompt;
    row.parent = rows.get("sub:" + task.callerSession) || main;
    if (row.parent === row) row.parent = main;
    event(row.parent, task.createdAt, tr("委派给 ", "Delegated to ") + row.name + " · " + task.prompt);
    event(row, task.completedAt, statusLabel(task.status) + " · " + row.text);
  }
  for (const session of sessions) {
    if (session.role !== "sub") continue;
    const key = "sub:" + session.sessionKey;
    const row = rows.get(key) || add(key, session.agent, "idle", "", session.sessionKey);
    row.text ||= session.label || session.name;
  }
  for (const row of rows.values()) {
    const session = s.sessions.get(row.sessionKey);
    if (group.workbenchOnly && ["busy","starting","running"].includes(session?.status)) row.status = "running";
    const messages = s.messagesByStream.get(row.key) || [];
    const last = messages.at(-1);
    if (last?.status === "streaming" || s.sendingStreams.has(row.key)) row.status = "running";
    else if (row.index && row.status === "idle" && last?.role === "assistant")
      row.status = last.status === "done" ? "completed" : last.status === "error" ? "failed" : last.status;
    if (row === main && board && board.status !== "running") row.status = board.status;
    if (row === main && (group.waiting || board?.interrupted || board?.stalled)) row.status = "waiting";
    for (const msg of messages.slice(-24)) {
      for (const tool of msg.toolCalls || []) {
        event(row, tool.timestamp || msg.timestamp, tool.title);
        if (msg === last && row.status === "running") row.text = tool.title;
      }
    }
    if (row === main) row.text ||= board?.failReason || board?.summary || statusLabel(row.status);
    else if (row.status === "completed" && !row.text) row.text = statusLabel(row.status);
  }
  event(
    main,
    board?.deliveredAt || board?.closedAt,
    board?.failReason || board?.summary || statusLabel(main.status),
  );
  log.sort((a, b) => a.at - b.at);
  return { rows: [...rows.values()], log: log.slice(-80) };
}

// Branches are keyed by actual session. Only a completed delegation rejoins its parent.
const observer = new ResizeObserver((entries) => entries.forEach(({ target }) => draw(target)));
export function graph(host, rows, compact = false) {
  const old = host.querySelector("canvas");
  if (old) observer.unobserve(old);
  host.className = "term-flow" + (compact ? " compact" : "");
  host.innerHTML = `<div>${rows.map((row) => `<span title="${esc(row.text)}">${esc(row.name)}</span>`).join("")}</div><canvas aria-hidden="true"></canvas>`;
  const c = host.querySelector("canvas");
  c.flow = { rows, compact };
  observer.observe(c);
  draw(c);
}

function draw(c) {
  const w = c.clientWidth,
    h = c.clientHeight;
  if (!w || !h) return;
  const { rows, compact } = c.flow;
  const ratio = window.devicePixelRatio || 1;
  c.width = Math.round(w * ratio);
  c.height = Math.round(h * ratio);
  const ctx = c.getContext("2d");
  ctx.scale(ratio, ratio);
  const style = getComputedStyle(c);
  const color = (key) => style.getPropertyValue("--" + key).trim();
  const radius = compact ? 5 : 7;
  const stride = h / rows.length;
  const y = (i) => stride * (i + 0.5);
  const ink = color("ink"),
    active = color("term"),
    bg = color("bg");
  const start = 12,
    end = w - 17,
    fork = w * 0.18;
  function node(x, cy, line, live = false, done = false) {
    ctx.beginPath();
    ctx.arc(x, cy, radius, 0, 2 * Math.PI);
    ctx.strokeStyle = line;
    ctx.fillStyle = live ? line : bg;
    ctx.shadowColor = line;
    ctx.shadowBlur = live ? 14 : 0;
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    if (done) {
      ctx.beginPath();
      ctx.moveTo(x - 3, cy);
      ctx.lineTo(x - 1, cy + 2);
      ctx.lineTo(x + 3, cy - 2);
      ctx.stroke();
    }
  }
  ctx.lineWidth = compact ? 1.5 : 2;
  ctx.font = Math.max(12, Math.min(17, stride * 0.24)) + "px " + style.getPropertyValue("--ui");
  ctx.textAlign = "center";
  for (const row of rows) {
    const i = row.index,
      cy = y(i),
      parentY = y(row.parent?.index || 0);
    const live = row.status === "running" && !(i === 0 && rows.slice(1).some((r) => r.status === "running"));
    const done = row.status === "completed";
    const line = compact
      ? color(i ? "muted" : "ink")
      : [active, color("branch-a"), color("branch-b")][i ? ((i - 1) % 2) + 1 : 0];
    const join = end;
    const x = i ? w * 0.74 : end;
    const split = row.parent?.index ? w * 0.48 : fork;
    ctx.strokeStyle = line;
    ctx.beginPath();
    if (i) {
      ctx.moveTo(split, parentY);
      ctx.bezierCurveTo(split + w * 0.09, parentY, split + w * 0.06, cy, split + w * 0.2, cy);
      ctx.lineTo(x, cy);
      if (done) ctx.bezierCurveTo(w * 0.9, cy, join, parentY, join, parentY);
      else ctx.lineTo(end, cy);
    } else {
      ctx.moveTo(start, cy);
      ctx.lineTo(end, cy);
    }
    ctx.stroke();
    if (!i) node(start, cy, line);
    if (i) node(split, parentY, compact ? ink : active);
    if (done) node(join, parentY, compact ? ink : active);
    node(done ? x : end, cy, live && compact ? active : row.status === "failed" ? color("err") : line, live, done);
    if (!compact && w > 260) {
      ctx.fillStyle = ink;
      ctx.fillText(
        !i && rows.length > 1 ? tr("委派", "Dispatch") : statusLabel(row.status),
        !i && rows.length > 1 ? fork : w * 0.72,
        cy - 11,
      );
      if (!i && rows.some((r) => r.status === "completed")) {
        ctx.textAlign = "right";
        ctx.fillText(tr("回传", "Return"), end, cy - 11);
        ctx.textAlign = "center";
      }
    }
  }
}
