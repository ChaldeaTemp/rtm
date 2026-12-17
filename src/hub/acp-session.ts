import path from "node:path";
import { setImmediate } from "node:timers/promises";
import * as acp from "@agentclientprotocol/sdk";
import type { SessionRecord } from "../types.js";

export function recoverableId(previous: SessionRecord | undefined, current: SessionRecord): string | undefined {
  if (!previous?.acpSessionId || previous.sessionKey !== current.sessionKey ||
      previous.groupId !== current.groupId || previous.agent !== current.agent ||
      previous.role !== current.role || previous.isWorktree !== current.isWorktree ||
      path.relative(previous.baseCwd, current.baseCwd) ||
      path.relative(previous.effectiveCwd, current.effectiveCwd)) return;
  // A warm start that never received a prompt has no history to restore.
  if (!previous.tokenTotals?.turns) return;
  return previous.acpSessionId;
}

export async function openAcpSession(
  conn: acp.ClientConnection,
  capabilities: acp.AgentCapabilities | undefined,
  request: acp.NewSessionRequest,
  previousId: string | undefined,
  cancelled: () => boolean,
) {
  const methods = acp.methods.agent.session;
  if (previousId) {
    const params = { ...request, sessionId: previousId };
    for (const mode of ["resume", "load"] as const) {
      if (mode === "resume" ? !capabilities?.sessionCapabilities?.resume : !capabilities?.loadSession) continue;
      try {
        const response = await conn.agent.request(methods[mode], params);
        // Drain notifications from the load response before a prompt can start.
        await setImmediate();
        return { mode, response: { ...response, sessionId: previousId } };
      } catch (err) {
        // A missing transcript or an unsupported method can fall back. Never retry a prompt.
        if (cancelled() || conn.signal.aborted) throw err;
      }
    }
  }
  try {
    const response = await conn.agent.request<acp.NewSessionResponse>(methods.new, request);
    return { mode: "new" as const, response };
  } catch (err) {
    if (!request.systemPrompt || cancelled() || conn.signal.aborted) throw err;
    const { systemPrompt, ...plain } = request;
    const response = await conn.agent.request<acp.NewSessionResponse>(methods.new, plain);
    return { mode: "new" as const, response, prefixInstead: true };
  }
}

/** One connection per process. Listen through the public SDK for both new and restored sessions. */
export class TurnUpdates {
  private active?: (update: acp.SessionUpdate) => void;
  private pending = new Map<string, acp.SessionUpdate>();

  constructor(app: acp.ClientApp, private record: SessionRecord) {
    app.onNotification(acp.methods.client.session.update, ({ params }) => {
      if (params.sessionId !== record.acpSessionId) return;
      const update = params.update;
      if (this.active) this.active(update);
      // An adapter can advertise commands and settings between turns. Never buffer transcript
      // replay from session/load as a reply, a tool call or usage for the next prompt.
      else if (update.sessionUpdate === "available_commands_update" || update.sessionUpdate === "config_option_update") {
        this.pending.set(update.sessionUpdate, update);
      }
    });
  }

  async prompt(
    conn: acp.ClientConnection,
    content: string | acp.ContentBlock[],
    receive: (update: acp.SessionUpdate) => void,
    beforeSend: () => void,
  ) {
    const sessionId = this.record.acpSessionId!;
    this.active = receive;
    try {
      for (const update of this.pending.values()) receive(update);
      this.pending.clear();
      beforeSend(); // A queued config update can have changed the active model.
      const response = await conn.agent.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: typeof content === "string" ? [{ type: "text", text: content }] : content,
      });
      // The SDK resolves the response inline but dispatches notifications through async
      // handlers. Let the last batch of chunks finish before checking for an empty reply.
      await setImmediate();
      return response;
    } finally {
      this.active = undefined;
    }
  }
}
