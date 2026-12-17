import type { BoardWaitingReason, TaskGroup } from "../types.js";
import type { SessionWaits } from "./session-idle.js";
import { clampBoardParallel, pickToStart } from "./task-board.js";

export function boardWaiting(group: TaskGroup | undefined, waits: SessionWaits): BoardWaitingReason | undefined {
  if (group?.board?.status !== "running") return;
  if (group.board.interrupted) return "interrupted";
  if (group.board.stalled) return "stalled";
  if (waits.questionGroups.has(group.groupId)) return "question";
  if (waits.permissionGroups.has(group.groupId)) return "permission";
}

interface BoardHost {
  groups: ReadonlyMap<string, TaskGroup>;
  parallel: () => number | undefined;
  underPressure: () => boolean;
  waits: () => SessionWaits;
  changed: (group: TaskGroup) => void;
  dispatch: (groupId: string, brief: string, rejectNote?: string) => Promise<unknown>;
}

export class BoardScheduler {
  private pumping = false;
  private pending = false;

  constructor(private host: BoardHost) {}

  /** Status broadcasts can request another pass synchronously. Reserve slots before dispatch. */
  pump(): void {
    if (this.pumping) {
      this.pending = true;
      return;
    }
    this.pumping = true;
    try {
      do {
        this.pending = false;
        if (this.host.underPressure()) return;
        const groups = [...this.host.groups.values()];
        const waits = this.host.waits();
        const waiting = new Set(groups.filter((g) => boardWaiting(g, waits)).map((g) => g.groupId));
        for (const id of pickToStart(groups, waiting, clampBoardParallel(this.host.parallel()))) {
          const group = this.host.groups.get(id);
          if (!group || group.archived || group.board?.status !== "queued") continue;
          const board = group.board;
          board.status = "running";
          board.startedAt = Date.now();
          this.host.changed(group);
          void this.host.dispatch(id, board.brief, board.rejectNote).catch((err) => {
            // A late error from an earlier attempt must not fail a retry or an archived task.
            if (group.archived || group.board !== board || board.status !== "running" || board.interrupted) return;
            board.status = "failed";
            board.failReason = err instanceof Error ? err.message : String(err);
            board.closedAt = Date.now();
            this.host.changed(group);
          });
        }
      } while (this.pending);
    } finally {
      this.pumping = false;
    }
  }
}
