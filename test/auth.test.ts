import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

// Set before the hub modules load: they resolve the data directory at import time.
process.env.RTM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "rtm-auth-test-"));
delete process.env.RTM_UI_KEY;

const { AgentHubServer } = await import("../src/hub/server.js");
const { HubAuth } = await import("../src/hub/auth.js");

const hub = new AgentHubServer({ baseCwd: process.env.RTM_DATA_DIR!, writeRuntimeFile: false, persistState: false });
let url = "";
const key = () => hub.getUiKey();
const asUi = () => ({ Authorization: `Bearer ${key()}` });

before(async () => {
  url = await hub.start(0);
});
after(async () => {
  await hub.stop();
});

test("the API refuses callers without a credential", async () => {
  for (const [method, route] of [["GET", "/api/board"], ["POST", "/api/permissions/mode"], ["GET", "/api/messages?groupId=grp-default"]] as const) {
    const res = await fetch(url + route, { method, body: method === "POST" ? "{}" : undefined });
    assert.equal(res.status, 401, `${method} ${route}`);
  }
  assert.equal((await fetch(url + "/api/board", { headers: { Authorization: "Bearer wrong" } })).status, 401);
});

test("the liveness probe is open but says nothing about tasks", async () => {
  const body = (await (await fetch(url + "/api/health")).json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ["ok", "port", "url"]);
  const full = (await (await fetch(url + "/api/health", { headers: asUi() })).json()) as Record<string, unknown>;
  assert.ok(Array.isArray(full.taskGroups));
});

test("opening /?k=<key> signs the browser in with a cookie", async () => {
  const gate = await fetch(url + "/", { redirect: "manual" });
  assert.equal(gate.status, 401);
  assert.match(await gate.text(), /name="k"/);

  const wrong = await fetch(url + "/?k=nope", { redirect: "manual" });
  assert.equal(wrong.status, 401);

  const signIn = await fetch(`${url}/?k=${encodeURIComponent(key())}&group=g1`, { redirect: "manual" });
  assert.equal(signIn.status, 302);
  assert.equal(signIn.headers.get("location"), "/?group=g1");
  const cookie = signIn.headers.get("set-cookie") ?? "";
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);

  const page = await fetch(url + "/", { headers: { Cookie: cookie.split(";")[0]! } });
  assert.equal(page.status, 200);
  const api = await fetch(url + "/api/board", { headers: { Cookie: cookie.split(";")[0]! } });
  assert.equal(api.status, 200);
});

test("static assets need no credential", async () => {
  assert.equal((await fetch(url + "/ui/app.js")).status, 200);
});

test("an agent token opens the workbench routes and nothing else", async () => {
  const auth = (hub as unknown as { auth: InstanceType<typeof HubAuth> }).auth;
  const token = auth.issueAgentToken({ sessionKey: "mock:s1", agent: "mock-a", groupId: "grp-default", depth: 1 });
  const asAgent = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  assert.equal((await fetch(url + "/api/context?groupId=grp-default", { headers: asAgent })).status, 200);
  for (const [route, body] of [
    ["/api/permissions/mode", { mode: "approve-all" }],
    ["/api/permissions/resolve", { requestId: "x", optionId: "allow" }],
    ["/api/settings", {}],
    ["/api/system/shutdown", {}],
  ] as const) {
    const res = await fetch(url + route, { method: "POST", headers: asAgent, body: JSON.stringify(body) });
    assert.equal(res.status, 403, route);
  }
  assert.equal((await fetch(url + "/", { headers: asAgent })).status, 401);
  // Only the lead (depth 0) may answer a question for the user.
  const resolve = await fetch(url + "/api/questions/resolve", { method: "POST", headers: asAgent, body: JSON.stringify({ questionId: "q", answers: {} }) });
  assert.equal(resolve.status, 403);

  auth.revokeAgentToken("mock:s1");
  assert.equal((await fetch(url + "/api/context?groupId=grp-default", { headers: asAgent })).status, 401);
});

test("the caller's identity comes from the token, not from the request body", () => {
  const auth = new HubAuth("k".repeat(32));
  const identity = { sessionKey: "codex:real", agent: "codex", groupId: "grp-1", depth: 2 };
  assert.deepEqual(
    auth.bindIdentity("/api/peer/dispatch", { callerAgent: "user", callerSession: "main", depth: 0, groupId: "grp-9", prompt: "p" }, identity),
    { callerAgent: "codex", callerSession: "codex:real", depth: 2, groupId: "grp-1", prompt: "p" },
  );
  assert.deepEqual(auth.bindIdentity("/api/progress", { updatedBy: "claude", goal: "g" }, identity), {
    updatedBy: "codex",
    goal: "g",
    groupId: "grp-1",
  });
});

test("the workbench MCP server reaches the hub with its session token, and not without one", async () => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const { resolvePeerMcpLaunch } = await import("../src/hub/process-tree.js");
  const auth = (hub as unknown as { auth: InstanceType<typeof HubAuth> }).auth;

  const call = async (token: string | undefined) => {
    const launch = resolvePeerMcpLaunch({ hubUrl: url, callerAgent: "mock-a", callerSession: "mock:e2e", depth: 0, groupId: "grp-default", token });
    const client = new Client({ name: "auth-test", version: "0" });
    await client.connect(new StdioClientTransport({ command: launch.command, args: launch.args, stderr: "ignore" }));
    try {
      // progress_update writes through POST /api/progress, a route only a signed caller may use.
      const result = await client.callTool({ name: "progress_update", arguments: { goal: "token check", items: [{ title: "one", status: "pending" }] } });
      return { isError: Boolean(result.isError), text: JSON.stringify(result.content) };
    } catch (err) {
      return { isError: true, text: String(err) };
    } finally {
      await client.close();
    }
  };

  const withToken = await call(auth.issueAgentToken({ sessionKey: "mock:e2e", agent: "mock-a", groupId: "grp-default", depth: 0 }));
  assert.equal(withToken.isError, false, withToken.text);
  assert.equal(hub.getProgress("grp-default")?.goal, "token check");

  const withoutToken = await call(undefined);
  assert.equal(withoutToken.isError, true);
  assert.match(withoutToken.text, /Not signed in/);
});
