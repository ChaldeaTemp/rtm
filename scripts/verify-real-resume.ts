import "./isolate-data.js";

// Real-agent check of the three things mock agents cannot prove: that shared context reaches a
// sub-session, that a sub-session woken after sleeping can carry on, and that a lead picks a
// task up again after the hub restarts. Not part of verify:mock: it needs a logged-in agent
// and spends real tokens.
//
// Usage: tsx scripts/verify-real-resume.ts [agent] [model]      (default agent: opencode)
// Pass a model when the agent's default one is not usable on this machine.
// A custom agent is looked up in this install's .rtm/agents.json.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AgentHubServer } from "../src/hub/server.js";

type Json = Record<string, any>;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const agent = process.argv[2] || "opencode";
const model = process.argv[3] || undefined;
const TURN_SECONDS = 300;

const project = fs.mkdtempSync(path.join(os.tmpdir(), "rtm-real-resume-"));
fs.writeFileSync(path.join(project, "README.md"), "# Scratch project for the resume check\n");

let failures = 0;
function check(name: string, ok: boolean, detail?: string): void {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `\n       ${detail.replace(/\s+/g, " ").slice(0, 300)}` : ""}`);
}

function customAgentDefinition(): Json | undefined {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(ROOT, ".rtm", "agents.json"), "utf8")) as Json;
    return (saved.customAgents as Json[] | undefined)?.find((a) => a.id === agent);
  } catch {
    return undefined;
  }
}

async function startHub(): Promise<{ hub: AgentHubServer; post: (p: string, body: unknown) => Promise<Json> }> {
  const hub = new AgentHubServer({
    baseCwd: project,
    writeRuntimeFile: false,
    persistState: true,
    defaultLead: agent,
    permissionMode: "approve-all",
  });
  const url = await hub.start(0);
  const post = (p: string, body: unknown): Promise<Json> =>
    fetch(url + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(
      (r) => r.json() as Promise<Json>,
    );
  const custom = customAgentDefinition();
  if (custom) {
    const saved = await post("/api/agents/save", {
      id: custom.id,
      label: custom.label ?? custom.id,
      description: custom.description ?? "",
      enabled: true,
      command: custom.command,
      args: custom.args ?? [],
      env: custom.env ?? {},
    });
    if (saved.ok !== true) throw new Error(`Could not register ${agent}: ${saved.error}`);
  }
  return { hub, post };
}

async function waitForTask(hub: AgentHubServer, taskId: string): Promise<Json> {
  const deadline = Date.now() + TURN_SECONDS * 1000;
  for (;;) {
    const task = (await hub.waitForTask(taskId, 20)) as Json | undefined;
    if (task && task.status !== "running" && task.status !== "queued") return task;
    if (Date.now() > deadline) return task ?? { status: "timeout", outputText: "" };
  }
}

const started = Date.now();
console.log(`agent: ${agent}${model ? ` (${model})` : ""}   project: ${project}`);

let { hub, post } = await startHub();
let groupId = "";
try {
  const created = await post("/api/groups", { title: "resume check", leadAgent: agent, cwd: project });
  groupId = created.group?.groupId;
  if (!groupId) throw new Error(`Could not create the task: ${created.error}`);
  const leadSession = `${agent}:${groupId}__lead`;

  console.log("\n=== 1. Shared context reaches a sub-session ===");
  await post("/api/context", { groupId, key: "common", content: "The release codename of this task is HERON-41." });
  await post("/api/context", {
    groupId,
    key: "deploy-notes",
    summary: "Where staging listens",
    content: "The staging service listens on port 7341.",
  });
  const first = await waitForTask(
    hub,
    hub.dispatchPeerTask({
      targetAgent: agent,
      groupId,
      session: "helper",
      callerAgent: agent,
      callerSession: leadSession,
      depth: 0,
      isolateWorktree: false,
      model,
      prompt:
        "Two short questions. (1) What is the release codename of this task? (2) Read the shared context section named deploy-notes with the context_get tool and tell me which port staging listens on. Answer in two lines.",
    }).taskId,
  );
  const helperKey = first.targetSessionKey as string;
  check("the sub-session finished its first request", first.status === "completed", `${first.status}: ${first.error ?? first.outputText}`);
  check("it knows the shared background without being told in the prompt", /HERON-41/.test(first.outputText ?? ""), first.outputText);
  check("it read a named section through the workbench tool", /7341/.test(first.outputText ?? ""), first.outputText);

  console.log("\n=== 2. A sub-session woken after sleeping carries on ===");
  const second = await waitForTask(
    hub,
    hub.dispatchPeerTask({
      targetAgent: agent,
      groupId,
      session: "helper",
      callerAgent: agent,
      callerSession: leadSession,
      depth: 0,
      isolateWorktree: false,
      model,
      prompt: "Create a file named notes.txt in the working directory containing exactly one line: KESTREL-77. Then reply DONE.",
    }).taskId,
  );
  check("it wrote the file it was asked for", fs.existsSync(path.join(project, "notes.txt")), `${second.status}: ${second.outputText}`);
  const sessions = (): Json[] => (hub as unknown as { listVisibleSessions(): Json[] }).listVisibleSessions();
  // A task is reported done a moment before its session goes idle; only an idle one is released.
  const pidBefore = sessions().find((s) => s.sessionKey === helperKey)?.pid as number | undefined;
  let released = false;
  const sleepDeadline = Date.now() + 15_000;
  while (!released && Date.now() < sleepDeadline) {
    released = hub.sweepIdleSubSessions(Date.now() + 16 * 60_000).includes(helperKey);
    if (!released) await new Promise((r) => setTimeout(r, 300));
  }
  check("the idle sub-session was put to sleep", released);
  let processGone = false;
  const goneDeadline = Date.now() + 15_000;
  while (!processGone && Date.now() < goneDeadline) {
    const closed = sessions().find((s) => s.sessionKey === helperKey)?.status === "closed";
    let alive = false;
    if (pidBefore) {
      try {
        process.kill(pidBefore, 0);
        alive = true;
      } catch {
        alive = false;
      }
    }
    processGone = closed && !alive;
    if (!processGone) await new Promise((r) => setTimeout(r, 300));
  }
  // Without this the next answer could come from the agent's own memory and prove nothing.
  check("its agent process is gone", processGone, `pid ${pidBefore ?? "unknown"}`);
  const woke = await hub.runSubSessionChat({
    sessionKey: helperKey,
    model,
    prompt:
      "Do not read any file and do not call any tool. From what you know of this session: what were the two questions you were first asked, and which file did you create afterwards? Answer briefly.",
  });
  check("after waking it still knows its first request", /codename|HERON-41|deploy-notes|port/i.test(woke.outputText), woke.outputText);
  check("after waking it knows which file it changed", /notes\.txt/.test(woke.outputText), woke.outputText);

  console.log("\n=== 3. The lead picks the task up again after a hub restart ===");
  const before = await hub.runLeadChat({
    groupId,
    model,
    prompt:
      "Three things. (1) Remember that the review meeting is on Thursday with Dana. (2) Create a file named plan.md in the working directory containing the line: step 1: draft. (3) Call the progress_update tool with the goal \"Ship the plan\" and two items: \"draft\" as completed and \"review\" as pending. Then reply DONE.",
  });
  check("the lead wrote its file", fs.existsSync(path.join(project, "plan.md")), before.outputText);
  check("the lead updated the progress panel through the workbench tool", hub.getProgress(groupId)?.goal === "Ship the plan", JSON.stringify(hub.getProgress(groupId) ?? null));

  await hub.stop();
  ({ hub, post } = await startHub());
  check("the task is still there after the restart", Boolean(hub.getGroup(groupId)));

  const after = await hub.runLeadChat({
    groupId,
    model,
    prompt:
      "Do not read any file and do not call any tool. From what you were told about this task: (a) who is the review meeting with and on which day, (b) which file did the lead create earlier, (c) which progress item is still pending, (d) what is the release codename? Answer in four short lines.",
  });
  const answer = after.outputText;
  check("it knows what was said before the restart", /Dana/i.test(answer) && /Thursday|周四|星期四/i.test(answer), answer);
  check("it knows which file was changed", /plan\.md/.test(answer), answer);
  check("it knows the progress state", /review/i.test(answer), answer);
  check("it knows the shared background", /HERON-41/.test(answer), answer);
} catch (err) {
  failures += 1;
  console.log(`FAIL the run stopped: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
} finally {
  await hub.stop().catch(() => {});
}

console.log(`\n${failures === 0 ? "All real-agent resume checks passed" : `${failures} check(s) failed`} in ${Math.round((Date.now() - started) / 1000)}s`);
process.exit(failures === 0 ? 0 : 1);
