import path from "node:path";
import type {
  ChatMessageRecord,
  SessionRecord,
  SessionToolCall,
  TaskContext,
  TaskProgress,
  WorkflowRecord,
} from "../types.js";

/**
 * What a lead agent is told about the task when it starts without memory of it: after a hub
 * restart, after its idle process was released, or when another agent takes over.
 *
 * The turn history (see ledger.ts) only carries what was said. A long task is mostly work done
 * through tools, and none of that is in a reply's text. This block adds the state the workbench
 * holds independently of any agent's memory: the progress panel, the workflow, the index of the
 * shared context, the files the task has changed and the sub-sessions that exist.
 */

const MAX_COMMON_CHARS = 1500;
const MAX_FILES = 20;
const MAX_OUTSIDE_FILES = 3;
const MAX_SESSIONS = 12;
const MAX_STEPS = 40;
const MAX_CONTEXT_KEYS = 40;
/** A last resort: the per-section limits above normally keep the block well under this. */
const MAX_BLOCK_CHARS = 10_000;

const PROGRESS_MARK: Record<string, string> = {
  completed: "[x]",
  in_progress: "[~]",
  blocked: "[!]",
  pending: "[ ]",
};

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const head = Math.ceil(max * 0.6);
  return `${trimmed.slice(0, head)}\n... [truncated] ...\n${trimmed.slice(-(max - head))}`;
}

function oneLine(text: string | undefined, max: number): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** A path as the agent would type it: relative to the task's directory when it is inside it. */
function displayPath(file: string, cwd: string | undefined): string {
  // Some adapters report Windows paths as "/D:/dir/file".
  const native = /^[\\/][A-Za-z]:[\\/]/.test(file) ? file.slice(1) : file;
  const normalized = native.replace(/\\/g, "/");
  if (!cwd) return normalized;
  const relative = path.relative(cwd, native).replace(/\\/g, "/");
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? relative : normalized;
}

/** Inside the task directory, as displayPath left it: no drive letter and no leading slash. */
function isInsideTask(shown: string): boolean {
  return !/^([A-Za-z]:)?\//.test(shown);
}

/** The files a tool call wrote to: the paths of its diffs, or its locations when it is an edit. */
export function editedPaths(call: SessionToolCall): string[] {
  const fromDiffs = (call.diffs ?? []).map((d) => d.path).filter((p): p is string => typeof p === "string" && p.length > 0);
  if (fromDiffs.length > 0) return [...new Set(fromDiffs)];
  if (call.kind === "edit" || call.kind === "delete" || call.kind === "move") {
    return [...new Set((call.locations ?? []).map((l) => l.path).filter(Boolean))];
  }
  return [];
}

/** Distinct files one reply edited, shortened for the turn history. */
export function editedFilesOfMessage(message: Pick<ChatMessageRecord, "toolCalls">, cwd?: string): string[] {
  const seen = new Set<string>();
  for (const call of message.toolCalls ?? []) {
    for (const file of editedPaths(call)) seen.add(displayPath(file, cwd));
  }
  return [...seen];
}

interface FileActivity {
  file: string;
  edits: number;
  agents: Set<string>;
  lastAt: number;
}

function collectFileActivity(messages: ChatMessageRecord[], cwd: string | undefined): FileActivity[] {
  const byFile = new Map<string, FileActivity>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      for (const raw of editedPaths(call)) {
        const file = displayPath(raw, cwd);
        const entry = byFile.get(file) ?? { file, edits: 0, agents: new Set<string>(), lastAt: 0 };
        entry.edits += 1;
        if (message.agent) entry.agents.add(message.agent);
        entry.lastAt = Math.max(entry.lastAt, call.completedAt ?? call.timestamp ?? message.timestamp ?? 0);
        byFile.set(file, entry);
      }
    }
  }
  return [...byFile.values()].sort((a, b) => b.lastAt - a.lastAt);
}

function describeFile(entry: FileActivity): string {
  const who = entry.agents.size > 0 ? [...entry.agents].join(", ") : "unknown";
  return `- ${entry.file} (${who}, ${entry.edits} edit${entry.edits === 1 ? "" : "s"})`;
}

const RECAP_MAX_CHARS = 8000;
const RECAP_MESSAGE_CHARS = 2000;
const RECAP_FIRST_REQUEST_CHARS = 1500;
const RECAP_MAX_FILES = 15;
const RECAP_MAX_SKIPPED_LINES = 15;

function clipMessage(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const head = Math.ceil(max * 0.6);
  return `${trimmed.slice(0, head)}\n[... ${trimmed.length - max} characters omitted ...]\n${trimmed.slice(-(max - head))}`;
}

function recapLine(message: ChatMessageRecord, max: number): string {
  return `[${message.role === "assistant" ? "Your reply" : "Request"}]\n${clipMessage(message.text, max)}`;
}

/**
 * What a sub-session is given when it is started again after its process was released (idle
 * for too long, or the hub restarted): the agent answering next is a new process with no
 * memory of the session.
 *
 * A long-lived session does not fit, so the parts are chosen by what the agent needs to carry
 * on rather than by recency alone:
 *
 * - the first request, which is the brief everything after it refers back to;
 * - the files the session changed, since replies rarely list them;
 * - the requests in between, one line each, so the thread of the work stays visible;
 * - the most recent exchanges in full, as many as the remaining space holds.
 *
 * `messages` is the session's own conversation, oldest first. Empty when there is none.
 */
export function buildSubSessionRecap(input: { messages: ChatMessageRecord[]; cwd?: string }): string {
  const history = input.messages.filter((m) => m.role !== "system" && m.status !== "streaming" && m.text.trim());
  if (history.length === 0) return "";

  const first = history[0]!;
  const firstBlock = `## What this session was first asked\n${clipMessage(first.text, RECAP_FIRST_REQUEST_CHARS)}`;

  const files = collectFileActivity(input.messages, input.cwd);
  const fileLines = files.slice(0, RECAP_MAX_FILES).map((f) => `- ${f.file} (${f.edits} edit${f.edits === 1 ? "" : "s"})`);
  if (files.length > RECAP_MAX_FILES) fileLines.push(`- … and ${files.length - RECAP_MAX_FILES} more`);
  const filesBlock =
    fileLines.length > 0
      ? `## Files you changed in this session (most recent first; read them again before editing)\n${fileLines.join("\n")}`
      : "";

  // The newest exchanges, in full, into whatever space the fixed parts leave.
  const reserved = firstBlock.length + filesBlock.length + RECAP_MAX_SKIPPED_LINES * 140;
  const budget = Math.max(RECAP_MESSAGE_CHARS, RECAP_MAX_CHARS - reserved);
  const recent: string[] = [];
  let used = 0;
  let firstKept = history.length;
  for (let i = history.length - 1; i >= 1; i--) {
    const line = recapLine(history[i]!, RECAP_MESSAGE_CHARS);
    if (used + line.length > budget && recent.length > 0) break;
    recent.unshift(line);
    used += line.length;
    firstKept = i;
  }

  // What fell between the first request and the kept tail: the requests only, one line each.
  const skipped = history.slice(1, firstKept);
  const skippedRequests = skipped.filter((m) => m.role !== "assistant");
  const skippedLines = skippedRequests.slice(-RECAP_MAX_SKIPPED_LINES).map((m) => `- ${oneLine(m.text, 130)}`);
  const skippedBlock =
    skipped.length > 0
      ? [
          `## In between (${skipped.length} message${skipped.length === 1 ? "" : "s"} not shown; the requests among them, oldest first)`,
          ...(skippedRequests.length > skippedLines.length
            ? [`(${skippedRequests.length - skippedLines.length} earlier request(s) left out)`]
            : []),
          ...skippedLines,
        ].join("\n")
      : "";

  const recentBlock = recent.length > 0 ? `## Most recent exchanges\n${recent.join("\n\n")}` : "";

  return [
    "<previous_session>",
    "This sub-session was closed while it was not in use and has just been started again, so you have no memory of it. Below is what the workbench kept of it. Carry on from there; do not redo work that is already done.",
    "",
    [firstBlock, filesBlock, skippedBlock, recentBlock].filter(Boolean).join("\n\n"),
    "</previous_session>",
    "",
    "",
  ].join("\n");
}

export interface LeadTaskStateInput {
  cwd?: string;
  progress?: TaskProgress;
  workflow?: WorkflowRecord;
  context?: TaskContext;
  /** Every message of the task, lead and sub-sessions alike. */
  messages: ChatMessageRecord[];
  /** The task's sessions; the lead's own are left out of the list. */
  sessions: SessionRecord[];
}

/** The `<task_state>` block, or an empty string when the workbench holds nothing worth telling. */
export function buildLeadTaskState(input: LeadTaskStateInput): string {
  const parts: string[] = [];

  const progress = input.progress;
  if (progress && (progress.goal || progress.summary || progress.items.length > 0)) {
    const lines = ["## Progress (the task's Progress panel, as last updated)"];
    if (progress.goal) lines.push(`Goal: ${oneLine(progress.goal, 400)}`);
    if (progress.summary) lines.push(`Where it stands: ${oneLine(progress.summary, 600)}`);
    for (const item of progress.items.slice(0, MAX_STEPS)) {
      const note = item.note ? ` — ${oneLine(item.note, 200)}` : "";
      lines.push(`${PROGRESS_MARK[item.status] ?? "[ ]"} ${oneLine(item.title, 160)}${note}`);
    }
    parts.push(lines.join("\n"));
  }

  const workflow = input.workflow;
  if (workflow && workflow.steps.length > 0) {
    const open = workflow.steps.filter((s) => s.status !== "completed");
    const lines = [`## Workflow: ${workflow.status} (${workflow.steps.length - open.length} of ${workflow.steps.length} steps completed)`];
    // Finished steps are in the shared context as `result:<step>`; the ones still open matter here.
    for (const step of open.slice(0, MAX_STEPS)) {
      const error = step.error ? ` — ${oneLine(step.error, 200)}` : "";
      lines.push(`- ${step.id} "${oneLine(step.name, 80)}" (${step.agent}): ${step.status}${step.phase ? `/${step.phase}` : ""}${error}`);
    }
    parts.push(lines.join("\n"));
  }

  const sections = input.context?.sections ?? [];
  if (sections.length > 0) {
    const common = sections.find((s) => s.kind === "common");
    const lines: string[] = [];
    if (common) {
      lines.push("## Shared background of this task (the `common` section)", clip(common.content, MAX_COMMON_CHARS), "");
    }
    const rest = sections.filter((s) => s.kind !== "common");
    if (rest.length > 0) {
      lines.push("## Other shared context (read a section with the `context_get` tool when you need it)");
      for (const section of rest.slice(0, MAX_CONTEXT_KEYS)) {
        lines.push(`- ${section.key}${section.summary ? `: ${oneLine(section.summary, 100)}` : ""}`);
      }
      if (rest.length > MAX_CONTEXT_KEYS) lines.push(`- … and ${rest.length - MAX_CONTEXT_KEYS} more`);
    }
    if (lines.length > 0) parts.push(lines.join("\n").trimEnd());
  }

  const files = collectFileActivity(input.messages, input.cwd);
  if (files.length > 0) {
    // Files under the task directory are the work itself. Anything else is mostly an agent's
    // own scratch space, so it is counted rather than listed.
    const inside = input.cwd ? files.filter((f) => isInsideTask(f.file)) : files;
    const outside = input.cwd ? files.filter((f) => !isInsideTask(f.file)) : [];
    const lines = ["## Files this task has changed so far (most recent first; check their current content before relying on memory)"];
    lines.push(...inside.slice(0, MAX_FILES).map(describeFile));
    if (inside.length > MAX_FILES) lines.push(`- … and ${inside.length - MAX_FILES} more in the task directory`);
    if (outside.length > 0) {
      lines.push(`Outside the task directory, ${outside.length} more file${outside.length === 1 ? " was" : "s were"} written, most recently:`);
      lines.push(...outside.slice(0, MAX_OUTSIDE_FILES).map(describeFile));
    }
    parts.push(lines.join("\n"));
  }

  const subs = input.sessions.filter((s) => s.role !== "lead");
  if (subs.length > 0) {
    const lines = ["## Sub-sessions of this task (delegate to the same agent and session name to continue one; it is given its earlier conversation)"];
    if (subs.length > MAX_SESSIONS) lines.push(`(${subs.length - MAX_SESSIONS} older ones not listed)`);
    for (const session of subs.slice(-MAX_SESSIONS)) {
      lines.push(`- ${session.agent} · ${oneLine(session.label || session.name, 80)} (${session.status})`);
    }
    parts.push(lines.join("\n"));
  }

  if (parts.length === 0) return "";
  const body = clip(parts.join("\n\n"), MAX_BLOCK_CHARS);
  return [
    "<task_state>",
    "The turn history above is only what was said. This is what the workbench itself holds about the task right now:",
    "",
    body,
    "</task_state>",
  ].join("\n");
}
