import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { readRuntimeFile } from "./hub/runtime-file.js";
import { Installations, packageVersion, updateRoot } from "./updates.js";
import { compareVersions } from "./update-package.js";
import { installDataDir } from "./hub/data-dir.js";
import { killProcessTree, PROJECT_ROOT } from "./hub/process-tree.js";

/**
 * Keeps the desktop hub alive. The hub runs in a child process; when that child dies without
 * having been asked to (a crash, an out-of-memory abort, being killed), the supervisor writes
 * down what happened, cleans up the agent processes the dead hub left behind, and starts it
 * again. The window that is already open reconnects on its own and the hub restores its state
 * from disk. A clean exit (window closed, Ctrl+C) ends the supervisor too.
 */

/** Set in the child's environment so it runs the hub instead of supervising again. */
export const SUPERVISED_ENV = "RTM_SUPERVISED";

const MAX_CRASHES = 5;
const CRASH_WINDOW_MS = 10 * 60 * 1000;
const STDERR_TAIL_CHARS = 4000;

export function crashLogPath(): string {
  return path.join(installDataDir(PROJECT_ROOT), "crash.log");
}

/** Appends one entry to the crash log. Never throws: this runs while things are going wrong. */
export function appendCrashLog(title: string, detail?: string): void {
  try {
    const lines = [`[${new Date().toISOString()}] ${title}`];
    if (detail?.trim()) lines.push(detail.trim().replace(/^/gm, "    "));
    fs.appendFileSync(crashLogPath(), `${lines.join("\n")}\n`, "utf8");
  } catch {
    // Nothing more we can do.
  }
}

const LOG_ROTATE_BYTES = 2 * 1024 * 1024;

/**
 * Opens a log file for appending, moving it aside first once it has grown large. The hub
 * writes its own logs instead of relying on the launcher's shell redirection: a redirect
 * holds the file exclusively on Windows, so a second launch (which should only open another
 * window) could not start at all, and each start wiped the previous run's output.
 */
export function openLogFile(name: string): number | undefined {
  try {
    const file = path.join(installDataDir(PROJECT_ROOT), name);
    try {
      if (fs.statSync(file).size > LOG_ROTATE_BYTES) fs.renameSync(file, `${file}.1`);
    } catch {
      // No log yet, or it is in use: keep appending to it.
    }
    return fs.openSync(file, "a");
  } catch {
    return undefined;
  }
}

/** Direct children of a process that may itself be gone already. */
export function listChildPids(parentPid: number): number[] {
  try {
    const out =
      process.platform === "win32"
        ? spawnSync(
            "powershell.exe",
            [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              `Get-CimInstance Win32_Process -Filter "ParentProcessId=${parentPid}" | ForEach-Object { $_.ProcessId }`,
            ],
            { encoding: "utf8", windowsHide: true, timeout: 15000 },
          ).stdout
        : spawnSync("pgrep", ["-P", String(parentPid)], { encoding: "utf8", timeout: 5000 }).stdout;
    return String(out ?? "")
      .split(/\s+/)
      .map((s) => Number(s))
      .filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid);
  } catch {
    return [];
  }
}

/** Decides whether to restart after a crash: at most MAX_CRASHES within CRASH_WINDOW_MS. */
export function shouldRestart(crashTimes: number[], now: number): boolean {
  return crashTimes.filter((t) => now - t < CRASH_WINDOW_MS).length <= MAX_CRASHES;
}

export async function superviseDesktop(argv: string[]): Promise<number> {
  const crashTimes: number[] = [];
  let stopping = false;
  let currentChild: ReturnType<typeof spawn> | undefined;

  const stop = () => {
    stopping = true;
    if (currentChild?.pid) killProcessTree(currentChild.pid);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  const outFd = openLogFile("desktop.stdout.log");
  const errFd = openLogFile("desktop.stderr.log");
  const stamp = `\n[${new Date().toISOString()}] launch (supervisor pid ${process.pid})\n`;
  if (outFd !== undefined) fs.writeSync(outFd, stamp);

  const data = installDataDir(PROJECT_ROOT);
  const installs = new Installations(updateRoot(data));
  const baseVersion = packageVersion(PROJECT_ROOT);
  // Never switch a live hub, including crash recovery and second-window launches.
  const runtime = readRuntimeFile();
  let maySwitch = !process.env.RTM_DISABLE_UPDATES;
  if (runtime?.pid) {
    try { process.kill(runtime.pid, 0); maySwitch = false; } catch { /* stale record */ }
  }
  let extraArgs: string[] = [];
  for (;;) {
    let entry: string | undefined;
    let build: { version: string; id: string } | undefined;
    let trial = false;
    try {
      const { active, pending } = installs.read();
      trial = Boolean(maySwitch && pending && compareVersions(pending.version, baseVersion) >= 0);
      build = trial ? pending : active;
      if (build && compareVersions(build.version, baseVersion) < 0) build = undefined;
      if (build) entry = installs.entry(build);
    } catch (error) {
      appendCrashLog("update unavailable", String(error));
      if (build) {
        try { installs.rollback(build); continue; } catch { /* use the bundled version */ }
      }
      trial = false;
      build = undefined;
    }
    maySwitch = false;
    const start = Date.now();
    let ready = false;
    const args = entry ? [entry] : [...process.execArgv, process.argv[1]!];
    const child = spawn(process.execPath, [...args, ...argv, ...extraArgs], {
      env: { ...process.env, RTM_INSTALL_ROOT: PROJECT_ROOT, RTM_DATA_DIR: data, [SUPERVISED_ENV]: "1" },
      stdio: ["ignore", outFd ?? "inherit", "pipe", "ipc"],
      windowsHide: true,
    });
    currentChild = child;
    const timeout = trial && !argv.includes("--choose-dir") ? setTimeout(() => {
      if (!ready && child.pid) killProcessTree(child.pid);
    }, 90_000) : undefined;
    child.on("message", message => {
      if (message !== "rtm-ready" || ready) return;
      ready = true;
      clearTimeout(timeout);
      if (build && trial) {
        try { installs.promote(build); } catch (err) { appendCrashLog("cannot record update", String(err)); }
      }
    });
    let stderrTail = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      if (errFd !== undefined) {
        try {
          fs.writeSync(errFd, chunk);
        } catch {
          // Disk full or file gone: the tail below still reaches crash.log.
        }
      } else {
        process.stderr.write(chunk);
      }
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-STDERR_TAIL_CHARS);
    });

    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.once("error", (err) => {
        stderrTail += `\n${err.message}`;
        resolve({ code: 1, signal: null });
      });
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });

    clearTimeout(timeout);
    if (stopping || exit.code === 0) {
      return 0;
    }

    const now = Date.now();
    crashTimes.push(now);
    appendCrashLog(
      `hub exited unexpectedly (pid ${child.pid ?? "?"}, code ${exit.code ?? "none"}, signal ${exit.signal ?? "none"})`,
      stderrTail || "(nothing on stderr: the process was killed from outside or ran out of memory)",
    );

    // Agent processes started by the dead hub keep running and keep their memory; the new hub
    // cannot reach them, so they go.
    if (child.pid) {
      for (const orphan of listChildPids(child.pid)) killProcessTree(orphan);
    }

    if (build && (!ready || (trial && now - start < 30_000))) {
      try {
        installs.rollback(build);
        appendCrashLog("rolled back RTM " + build.version);
      } catch (err) { appendCrashLog("rollback failed", String(err)); }
    }
    if (!shouldRestart(crashTimes, now)) {
      appendCrashLog(`giving up: ${MAX_CRASHES + 1} crashes within ${CRASH_WINDOW_MS / 60000} minutes`);
      return 1;
    }
    appendCrashLog("restarting hub");
    // The window from the first launch is still there and reconnects by itself.
    if (ready) extraArgs = ["--no-open"];
    await new Promise((r) => setTimeout(r, 1500));
  }
}
