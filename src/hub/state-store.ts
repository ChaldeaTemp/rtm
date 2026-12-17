import fs from "node:fs";
import path from "node:path";
import type {
  ArtifactRecord,
  ChatMessageRecord,
  LedgerTurn,
  SessionRecord,
  SessionUsageTotals,
  StorageWarning,
  TaskGroup,
  TaskRecord,
  TurnTelemetryRecord,
  TaskContext,
  TaskProgress,
  WorkflowRecord,
} from "../types.js";

/**
 * Version 2 keeps chat messages out of the index file: each task has its own append-only
 * `messages/<groupId>.jsonl`. Version 1 files (messages inline) are migrated on load.
 */
const STATE_VERSION = 2;
const SAVE_DEBOUNCE_MS = 800;
const MESSAGES_DIR_NAME = "messages";
/** A message file is rewritten on load once it carries this many superseded lines. */
const COMPACT_MIN_STALE_LINES = 50;

/** Everything the hub needs to come back after a restart with its tasks and history. */
export interface PersistedHubState {
  version: number;
  savedAt: number;
  defaultGroupId: string;
  groupCounter: number;
  groups: TaskGroup[];
  ledgers: Array<{ groupId: string; turns: LedgerTurn[]; nextTurnId: number }>;
  messages: ChatMessageRecord[];
  tasks: TaskRecord[];
  artifacts: ArtifactRecord[];
  workflows: WorkflowRecord[];
  progress?: TaskProgress[];
  contexts?: TaskContext[];
  /** Sessions as last seen. They are not running after a restart; kept so history stays reachable. */
  sessions: SessionRecord[];
  telemetry: {
    turnSeq: number;
    totals: SessionUsageTotals;
    byAgent: Record<string, SessionUsageTotals>;
    recentTurns: TurnTelemetryRecord[];
  };
}

/** What `collect` hands over: the index only. Messages are tracked through `markMessage`. */
export type PersistedIndexState = Omit<PersistedHubState, "version" | "savedAt" | "messages">;

export type { StorageWarning };

type MessageOp = "upsert" | "delete";

function stamp(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
}

function groupFileName(groupId: string): string {
  return `${encodeURIComponent(groupId)}.jsonl`;
}

/**
 * Persists the hub state as a small index file plus one append-only message file per task.
 *
 * - The index is written through a temp file plus rename, so a crash mid-write cannot leave a
 *   truncated file behind. A copy of the last index that loaded cleanly is kept as a backup.
 * - A file that cannot be read is never overwritten: it is moved aside and reported.
 * - Only messages that changed are serialized, so the cost of a save no longer grows with
 *   the amount of history.
 */
export class HubStateStore {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastWritten = "";
  private writingPromise: Promise<void> = Promise.resolve();
  private flushEpoch = 0;
  private pending = new Map<string, Map<string, MessageOp>>();
  private droppedGroups = new Set<string>();
  private warnings: StorageWarning[] = [];
  private saveFailing = false;
  private readonly messagesDir: string;
  private readonly backupPath: string;

  constructor(
    private readonly filePath: string,
    private readonly collect: () => PersistedIndexState,
    private readonly getMessage: (messageId: string) => ChatMessageRecord | undefined,
    private readonly onWarning?: (warning: StorageWarning) => void,
  ) {
    const dir = path.dirname(filePath);
    const base = path.basename(filePath, path.extname(filePath));
    // The default `state.json` keeps the plain `messages/` name; other state files get their own.
    this.messagesDir = path.join(dir, base === "state" ? MESSAGES_DIR_NAME : `${base}.${MESSAGES_DIR_NAME}`);
    this.backupPath = path.join(dir, `${base}.bak.json`);
  }

  /** Warnings raised so far (unreadable file moved aside, save failing, ...). */
  getWarnings(): StorageWarning[] {
    return [...this.warnings];
  }

  private warn(warning: Omit<StorageWarning, "at">): void {
    const full: StorageWarning = { ...warning, at: Date.now() };
    this.warnings = [...this.warnings.filter((w) => w.kind !== full.kind), full];
    console.error(`[rtm] storage: ${full.kind}${full.movedTo ? ` -> ${full.movedTo}` : ""}${full.detail ? ` (${full.detail})` : ""}`);
    try {
      this.onWarning?.(full);
    } catch {
      // A failing listener must not break persistence.
    }
  }

  /** Moves an unreadable file aside so the next save cannot overwrite it. */
  private quarantine(target: string, label: string): string | undefined {
    const parsed = path.parse(target);
    const dest = path.join(parsed.dir, `${parsed.name}.${label}-${stamp()}${parsed.ext}`);
    try {
      fs.renameSync(target, dest);
      return dest;
    } catch {
      try {
        fs.cpSync(target, dest, { recursive: true });
        return dest;
      } catch {
        return undefined;
      }
    }
  }

  private readIndex(file: string): { state?: PersistedHubState; problem?: "corrupt" | "unsupported"; detail?: string } {
    let raw: string;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
      return { problem: "corrupt", detail: (err as Error).message };
    }
    let parsed: PersistedHubState;
    try {
      parsed = JSON.parse(raw) as PersistedHubState;
    } catch (err) {
      return { problem: "corrupt", detail: (err as Error).message };
    }
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.groups)) {
      return { problem: "corrupt", detail: "missing groups" };
    }
    if (parsed.version !== 1 && parsed.version !== STATE_VERSION) {
      return { problem: "unsupported", detail: `version ${String(parsed.version)}` };
    }
    return { state: parsed };
  }

  load(): PersistedHubState | undefined {
    let { state, problem, detail } = this.readIndex(this.filePath);

    if (problem) {
      const movedTo = this.quarantine(this.filePath, problem === "corrupt" ? "corrupt" : "unsupported");
      this.warn({ kind: problem === "corrupt" ? "load-corrupt" : "load-unsupported", movedTo, detail });
      const backup = this.readIndex(this.backupPath);
      if (backup.state) {
        state = backup.state;
        this.warn({ kind: "restored-from-backup", detail: `saved ${new Date(backup.state.savedAt).toISOString()}` });
      } else if (fs.existsSync(this.messagesDir)) {
        // Without an index the message files belong to tasks that no longer exist; a fresh hub
        // would reuse their ids, so they are set aside as well.
        this.quarantine(this.messagesDir, "orphaned");
      }
    }
    if (!state) return undefined;

    if (state.version === 1) {
      this.migrateFromV1(state);
    }
    state.messages = this.loadMessages();
    state.version = STATE_VERSION;

    if (!problem) {
      try {
        fs.copyFileSync(this.filePath, this.backupPath);
      } catch {
        // The backup is a convenience; loading succeeded without it.
      }
    }
    return state;
  }

  /** Version 1 kept every message inside the index. Splits them out, keeping the old file. */
  private migrateFromV1(state: PersistedHubState): void {
    const legacyCopy = path.join(path.dirname(this.filePath), `${path.basename(this.filePath, ".json")}.v1-backup.json`);
    try {
      if (!fs.existsSync(legacyCopy)) fs.copyFileSync(this.filePath, legacyCopy);
    } catch {
      // Migration still proceeds: the original stays in place until the first save.
    }
    const byGroup = new Map<string, ChatMessageRecord[]>();
    for (const msg of state.messages ?? []) {
      if (!msg?.messageId || !msg.groupId) continue;
      const list = byGroup.get(msg.groupId) ?? [];
      list.push(msg);
      byGroup.set(msg.groupId, list);
    }
    fs.mkdirSync(this.messagesDir, { recursive: true });
    for (const [groupId, list] of byGroup) {
      const file = path.join(this.messagesDir, groupFileName(groupId));
      // A message file that already exists is newer than anything inline in a v1 index.
      if (fs.existsSync(file)) continue;
      this.writeGroupFileSync(file, list);
    }
  }

  private writeGroupFileSync(file: string, messages: ChatMessageRecord[]): void {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, messages.map((m) => `${JSON.stringify({ m })}\n`).join(""), "utf8");
    fs.renameSync(tmp, file);
  }

  private loadMessages(): ChatMessageRecord[] {
    let files: string[];
    try {
      files = fs.readdirSync(this.messagesDir).filter((name) => name.endsWith(".jsonl"));
    } catch {
      return [];
    }
    const all: ChatMessageRecord[] = [];
    for (const name of files) {
      const file = path.join(this.messagesDir, name);
      let raw: string;
      try {
        raw = fs.readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const latest = new Map<string, ChatMessageRecord>();
      let lines = 0;
      for (const line of raw.split("\n")) {
        if (!line) continue;
        lines += 1;
        try {
          const entry = JSON.parse(line) as { m?: ChatMessageRecord; d?: string };
          if (entry.m?.messageId) {
            // Re-setting keeps the position of the first appearance, i.e. chronological order.
            latest.set(entry.m.messageId, entry.m);
          } else if (entry.d) {
            latest.delete(entry.d);
          }
        } catch {
          // A torn last line from a crash mid-append: the rest of the file is still good.
        }
      }
      const messages = [...latest.values()];
      if (lines - messages.length >= COMPACT_MIN_STALE_LINES) {
        try {
          this.writeGroupFileSync(file, messages);
        } catch {
          // Compaction is an optimisation only.
        }
      }
      all.push(...messages);
    }
    all.sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
    return all;
  }

  /** Records that a message was created or changed and has to be written. */
  markMessage(msg: Pick<ChatMessageRecord, "groupId" | "messageId">): void {
    this.setOp(msg.groupId, msg.messageId, "upsert");
  }

  markMessageDeleted(groupId: string, messageId: string): void {
    this.setOp(groupId, messageId, "delete");
  }

  /** A deleted task: its message file goes away with it. */
  dropGroup(groupId: string): void {
    this.pending.delete(groupId);
    this.droppedGroups.add(groupId);
    this.schedule();
  }

  private setOp(groupId: string, messageId: string, op: MessageOp): void {
    if (!groupId || !messageId) return;
    let ops = this.pending.get(groupId);
    if (!ops) {
      ops = new Map();
      this.pending.set(groupId, ops);
    }
    ops.set(messageId, op);
    this.droppedGroups.delete(groupId);
    this.schedule();
  }

  private finishing = false;

  /** Drain writes before the final snapshot. Teardown events must not overwrite it. */
  async finish(): Promise<void> {
    this.finishing = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    await this.writingPromise;
    this.flush();
  }

  /** Called after any change; many calls in a row cost one async write. */
  schedule(): void {
    if (this.finishing || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flushAsync();
    }, SAVE_DEBOUNCE_MS);
    this.timer.unref?.();
  }

  private prepareIndex(): { body: string; payload: string } | undefined {
    const body = JSON.stringify(this.collect());
    // savedAt is left out of the comparison so an idle hub does not rewrite the file.
    if (body === this.lastWritten) return undefined;
    const payload = `{"version":${STATE_VERSION},"savedAt":${Date.now()}${body.length > 2 ? `,${body.slice(1)}` : "}"}`;
    return { body, payload };
  }

  /** Takes the queued message changes; `restore` puts them back if writing them fails. */
  private takeMessageWork(): {
    appends: Array<{ file: string; data: string }>;
    removals: string[];
    restore: () => void;
  } {
    const pending = this.pending;
    const dropped = this.droppedGroups;
    this.pending = new Map();
    this.droppedGroups = new Set();

    const appends: Array<{ file: string; data: string }> = [];
    for (const [groupId, ops] of pending) {
      let data = "";
      for (const [messageId, op] of ops) {
        const msg = op === "upsert" ? this.getMessage(messageId) : undefined;
        data += msg ? `${JSON.stringify({ m: msg })}\n` : `${JSON.stringify({ d: messageId })}\n`;
      }
      if (data) appends.push({ file: path.join(this.messagesDir, groupFileName(groupId)), data });
    }
    const removals = [...dropped].map((groupId) => path.join(this.messagesDir, groupFileName(groupId)));
    const restore = () => {
      for (const [groupId, ops] of pending) {
        const current = this.pending.get(groupId);
        // Anything queued since then is newer and wins.
        this.pending.set(groupId, current ? new Map([...ops, ...current]) : ops);
      }
      for (const groupId of dropped) {
        if (!this.pending.has(groupId)) this.droppedGroups.add(groupId);
      }
    };
    return { appends, removals, restore };
  }

  private saveSucceeded(): void {
    this.saveFailing = false;
  }

  private saveFailed(err: unknown): void {
    // Reported once per run of failures, not on every debounce tick.
    if (this.saveFailing) return;
    this.saveFailing = true;
    this.warn({ kind: "save-failed", detail: err instanceof Error ? err.message : String(err) });
  }

  /** Debounced background persistence without blocking the main event loop. */
  flushAsync(): Promise<void> {
    const epoch = this.flushEpoch;
    this.writingPromise = this.writingPromise
      .catch(() => {})
      .then(async () => {
        if (epoch !== this.flushEpoch) return;
        const work = this.takeMessageWork();
        try {
          if (work.appends.length > 0 || work.removals.length > 0) {
            await fs.promises.mkdir(this.messagesDir, { recursive: true });
          }
          for (const file of work.removals) {
            await fs.promises.rm(file, { force: true });
          }
          for (const { file, data } of work.appends) {
            await fs.promises.appendFile(file, data, "utf8");
          }
        } catch (err) {
          work.restore();
          throw err;
        }
        if (epoch !== this.flushEpoch) return;
        const prepared = this.prepareIndex();
        if (prepared) {
          await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
          const tmp = `${this.filePath}.tmp`;
          await fs.promises.writeFile(tmp, prepared.payload, "utf8");
          if (epoch !== this.flushEpoch) return;
          await fs.promises.rename(tmp, this.filePath);
          this.lastWritten = prepared.body;
        }
        this.saveSucceeded();
      })
      .catch((err) => {
        // The hub keeps running on its in-memory state; the user is told saving is failing.
        this.saveFailed(err);
        this.schedule();
      });
    return this.writingPromise;
  }

  /** Writes synchronously now. Used on shutdown, where a pending debounce would be lost. */
  flush(): void {
    this.flushEpoch += 1;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const work = this.takeMessageWork();
    try {
      if (work.appends.length > 0 || work.removals.length > 0) {
        fs.mkdirSync(this.messagesDir, { recursive: true });
      }
      for (const file of work.removals) fs.rmSync(file, { force: true });
      for (const { file, data } of work.appends) fs.appendFileSync(file, data, "utf8");
    } catch (err) {
      work.restore();
      this.saveFailed(err);
      return;
    }
    try {
      const prepared = this.prepareIndex();
      if (prepared) {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        const tmp = `${this.filePath}.tmp`;
        fs.writeFileSync(tmp, prepared.payload, "utf8");
        fs.renameSync(tmp, this.filePath);
        this.lastWritten = prepared.body;
      }
      this.saveSucceeded();
    } catch (err) {
      this.saveFailed(err);
    }
  }
}
