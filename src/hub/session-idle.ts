import type { PendingPermission, PendingUserQuestion, SessionRecord } from "../types.js";
import { clampIdleLeadMinutes } from "./task-board.js";

export const DEFAULT_IDLE_SUB_MINUTES = 15;

export function clampIdleSubMinutes(value: unknown): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 0) return DEFAULT_IDLE_SUB_MINUTES;
  return Math.min(n, 240);
}

/** Pending requests protect their own session and the lead responsible for the group. */
export function sessionWaits(
  questions: Iterable<Pick<PendingUserQuestion, "sessionKey" | "groupId">>,
  permissions: Iterable<Pick<PendingPermission, "sessionKey" | "requestId">>,
  groupForPermission: (key: string, requestId: string) => string | undefined,
) {
  const sessions = new Set<string>();
  const questionGroups = new Set<string>();
  const permissionGroups = new Set<string>();
  for (const question of questions) {
    sessions.add(question.sessionKey);
    questionGroups.add(question.groupId);
  }
  for (const permission of permissions) {
    sessions.add(permission.sessionKey);
    const groupId = groupForPermission(permission.sessionKey, permission.requestId);
    if (groupId) permissionGroups.add(groupId);
  }
  return { sessions, questionGroups, permissionGroups };
}

export type SessionWaits = ReturnType<typeof sessionWaits>;

export function idleSessions(
  sessions: SessionRecord[],
  role: SessionRecord["role"],
  configuredMinutes: number | undefined,
  underPressure: boolean,
  now: number,
  waits: SessionWaits,
  active: (key: string) => boolean,
): SessionRecord[] {
  const lead = role === "lead";
  const normal = lead ? clampIdleLeadMinutes(configuredMinutes) : clampIdleSubMinutes(configuredMinutes);
  const minutes = underPressure ? (lead ? 10 : 1) : normal;
  if (!minutes) return [];
  return sessions.filter((session) =>
    session.role === role && session.status === "idle" && now - session.updatedAt >= minutes * 60_000 &&
    !active(session.sessionKey) && !waits.sessions.has(session.sessionKey) &&
    !(lead && (waits.questionGroups.has(session.groupId) || waits.permissionGroups.has(session.groupId))),
  );
}
