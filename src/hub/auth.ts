import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";

/**
 * Who is calling the hub.
 *
 * The hub listens on loopback only, but every agent it starts runs on the same machine with a
 * shell, so "it came from localhost" says nothing about who sent a request. Two kinds of
 * credential tell callers apart:
 *
 * - The workbench page holds the UI key. It reaches the browser once, through the URL the
 *   launcher opens (`/?k=...`), and is then kept in an HttpOnly cookie.
 * - Each agent session gets its own token for the workbench MCP server. It only opens the
 *   routes that server needs, and the caller's identity is taken from the token rather than
 *   from what the request claims.
 *
 * This keeps an agent from approving its own permission requests with a plain HTTP call. It is
 * not a sandbox: an agent that goes looking through the user's files can still find the key.
 */

export interface AgentIdentity {
  sessionKey: string;
  agent: string;
  groupId?: string;
  depth: number;
}

export type Caller = { role: "ui" } | { role: "agent"; identity: AgentIdentity };

/** Routes the workbench MCP server (src/mcp/peer-mcp-server.ts) calls. Nothing else is open to agents. */
const AGENT_ROUTES = new Set([
  "GET /api/health",
  "GET /api/peer/status",
  "GET /api/context",
  "GET /api/resources",
  "GET /api/resources/content",
  "POST /api/peer/ask",
  "POST /api/peer/dispatch",
  "POST /api/peer/cancel",
  "POST /api/questions/ask",
  "POST /api/questions/resolve",
  "POST /api/workflows/continue",
  "POST /api/workflows/save",
  "POST /api/lead/handoff",
  "POST /api/board/report",
  "POST /api/progress",
  "POST /api/context",
  "POST /api/artifacts",
]);

/**
 * Body fields that name the caller, per route. They are overwritten from the token, so a
 * session cannot speak as another agent or lower its own delegation depth.
 */
const IDENTITY_FIELDS: Record<string, Partial<Record<keyof AgentIdentity, string>>> = {
  "/api/peer/ask": { agent: "callerAgent", sessionKey: "callerSession", depth: "depth" },
  "/api/peer/dispatch": { agent: "callerAgent", sessionKey: "callerSession", depth: "depth" },
  "/api/workflows/continue": { depth: "depth" },
  "/api/workflows/save": { agent: "proposedBy" },
  "/api/lead/handoff": { agent: "from", depth: "depth" },
  "/api/board/report": { depth: "depth" },
  "/api/progress": { agent: "updatedBy" },
  "/api/context": { agent: "updatedBy", depth: "depth" },
  "/api/artifacts": { agent: "agent", sessionKey: "sessionKey" },
  "/api/questions/ask": { agent: "agent", sessionKey: "sessionKey" },
};

/** Reachable without a credential: static page assets, the liveness probe, and capability URLs. */
export function isPublicPath(method: string, pathname: string): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  return (
    pathname === "/api/health" ||
    pathname === "/favicon.ico" ||
    pathname.startsWith("/ui/") ||
    // Artifact and upload names are random and only ever handed to the page that shows them.
    pathname.startsWith("/artifacts/") ||
    pathname.startsWith("/uploads/")
  );
}

function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function newSecret(): string {
  return randomBytes(24).toString("base64url");
}

/** The UI key saved in the data directory, created on first use. Stable across restarts. */
export function readOrCreateUiKey(dataDirPath: string): string {
  const file = path.join(dataDirPath, "auth.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { uiKey?: unknown };
    if (typeof parsed.uiKey === "string" && parsed.uiKey.length >= 24) return parsed.uiKey;
  } catch {
    // Missing or unreadable: a new key is written below.
  }
  const uiKey = newSecret();
  try {
    fs.mkdirSync(dataDirPath, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ uiKey }, null, 2), { encoding: "utf8", mode: 0o600 });
  } catch {
    // The key still works for this run; the next start makes a new one.
  }
  return uiKey;
}

/** The key of the hub that runs from this data directory: RTM_UI_KEY when set, else the saved one. */
export function installUiKey(dataDirPath: string): string {
  return process.env.RTM_UI_KEY?.trim() || readOrCreateUiKey(dataDirPath);
}

/** The address to open in a browser: carries the key once, the hub swaps it for a cookie. */
export function withUiKey(url: string, uiKey: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("k", uiKey);
  return parsed.toString();
}

export class HubAuth {
  private readonly agentTokens = new Map<string, AgentIdentity>();
  private readonly tokenBySession = new Map<string, string>();

  constructor(readonly uiKey: string) {}

  cookieName(port: number): string {
    // Cookies ignore the port, so two hubs on one machine need different names.
    return `rtm_ui_${port}`;
  }

  /** `Set-Cookie` value that signs this browser in. */
  cookieHeader(port: number): string {
    return `${this.cookieName(port)}=${this.uiKey}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 90}`;
  }

  isUiKey(candidate: string | null | undefined): boolean {
    return typeof candidate === "string" && candidate.length > 0 && sameSecret(candidate, this.uiKey);
  }

  /** A token for one agent session's workbench tools. Asking again replaces the earlier one. */
  issueAgentToken(identity: AgentIdentity): string {
    this.revokeAgentToken(identity.sessionKey);
    const token = `agt_${newSecret()}`;
    this.agentTokens.set(token, { ...identity });
    this.tokenBySession.set(identity.sessionKey, token);
    return token;
  }

  revokeAgentToken(sessionKey: string): void {
    const token = this.tokenBySession.get(sessionKey);
    if (!token) return;
    this.tokenBySession.delete(sessionKey);
    this.agentTokens.delete(token);
  }

  identify(req: IncomingMessage, port: number): Caller | undefined {
    const header = req.headers.authorization;
    const bearer = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (bearer) {
      const identity = this.agentTokens.get(bearer);
      if (identity) return { role: "agent", identity };
      return this.isUiKey(bearer) ? { role: "ui" } : undefined;
    }
    const name = `${this.cookieName(port)}=`;
    for (const part of String(req.headers.cookie ?? "").split(";")) {
      const trimmed = part.trim();
      if (trimmed.startsWith(name) && this.isUiKey(trimmed.slice(name.length))) {
        return { role: "ui" };
      }
    }
    return undefined;
  }

  agentMayCall(method: string, pathname: string, identity: AgentIdentity): boolean {
    if (!AGENT_ROUTES.has(`${method} ${pathname}`)) return false;
    // Answering a sub-session's question on the user's behalf is the lead's call alone.
    if (pathname === "/api/questions/resolve" && identity.depth > 0) return false;
    return true;
  }

  /** Replaces the caller-naming fields of a request body with what the token says. */
  bindIdentity(pathname: string, body: unknown, identity: AgentIdentity): unknown {
    if (!body || typeof body !== "object" || Array.isArray(body)) return body;
    const bound = { ...(body as Record<string, unknown>) };
    const fields = IDENTITY_FIELDS[pathname] ?? {};
    for (const [key, field] of Object.entries(fields) as Array<[keyof AgentIdentity, string]>) {
      bound[field] = identity[key];
    }
    // A session works inside its own task and nowhere else.
    if (identity.groupId && pathname !== "/api/peer/cancel" && pathname !== "/api/questions/resolve") {
      bound.groupId = identity.groupId;
    }
    return bound;
  }
}

/** Shown when the workbench is opened without the key (a bookmarked or hand-typed address). */
export function renderKeyGatePage(locale: string): string {
  const zh = locale.toLowerCase().startsWith("zh");
  const text = zh
    ? {
        title: "需要从 RTM 打开",
        body: "这个地址需要访问密钥。请从 RTM 的启动入口（桌面快捷方式、`rtm desktop`，或终端里打印的带密钥地址）打开工作台。",
        hint: "也可以把密钥粘贴到这里：",
        go: "进入",
      }
    : {
        title: "Open this from RTM",
        body: "This address needs an access key. Open the workbench from RTM itself: the desktop shortcut, `rtm desktop`, or the keyed address printed in the terminal.",
        hint: "Or paste the key here:",
        go: "Continue",
      };
  return `<!doctype html><html lang="${zh ? "zh-CN" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RTM</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d1326;color:#e8e6dc;font:15px/1.6 system-ui,sans-serif}
main{max-width:440px;padding:32px;border:1px solid #3a4468;background:#131a33}h1{font-size:18px;margin:0 0 12px;color:#e3c46e}
p{margin:0 0 14px;color:#b8bdd0}form{display:flex;gap:8px}input{flex:1;min-width:0;padding:8px 10px;background:#0d1326;border:1px solid #3a4468;color:inherit;font:inherit}
button{padding:8px 16px;background:#e3c46e;border:0;color:#1a1a1a;font:inherit;font-weight:600;cursor:pointer}</style></head>
<body><main><h1>${text.title}</h1><p>${text.body}</p><p>${text.hint}</p>
<form method="get" action="/"><input name="k" type="password" autocomplete="off" autofocus><button type="submit">${text.go}</button></form></main></body></html>`;
}
