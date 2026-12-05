import { t } from "./i18n.js";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Every git call here is asynchronous: a slow repository must not stall the hub's event loop,
// which is also streaming every agent's output to the page.

export interface WorkspaceResolution {
  baseCwd: string;
  effectiveCwd: string;
  isWorktree: boolean;
  branch?: string;
}

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    windowsHide: true,
  });
  return stdout.trim();
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.promises.access(target);
    return true;
  } catch {
    return false;
  }
}

function sanitizeName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "session";
}

async function ensureWorktreeExclude(repoRoot: string): Promise<void> {
  const excludePath = path.join(repoRoot, ".git", "info", "exclude");
  if (!(await pathExists(path.dirname(excludePath)))) {
    return;
  }
  const existing = await fs.promises.readFile(excludePath, "utf8").catch(() => "");
  const lines = existing.split(/\r?\n/).map((line) => line.trim());
  if (!lines.includes(".rtm-worktrees/")) {
    const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
    await fs.promises.appendFile(excludePath, `${prefix}.rtm-worktrees/\n`, "utf8");
  }
}

/** The workspace of a session that works directly in the task's directory. Needs no git. */
export function sharedWorkspace(baseCwd: string): WorkspaceResolution {
  const resolvedBase = path.resolve(baseCwd);
  return { baseCwd: resolvedBase, effectiveCwd: resolvedBase, isWorktree: false };
}

/**
 * Resolves either a shared cwd or an isolated git worktree directory for a session.
 */
export async function ensureSessionWorkspace(
  baseCwd: string,
  sessionName: string,
  isolateWorktree: boolean,
): Promise<WorkspaceResolution> {
  const resolvedBase = path.resolve(baseCwd);
  if (!isolateWorktree) {
    return sharedWorkspace(baseCwd);
  }

  let repoRoot: string;
  try {
    repoRoot = await runGit(resolvedBase, ["rev-parse", "--show-toplevel"]);
  } catch (err) {
    throw new Error(
      `Cannot enable isolate_worktree because "${resolvedBase}" is not inside a git repository: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  try {
    await runGit(repoRoot, ["rev-parse", "--verify", "HEAD"]);
  } catch {
    throw new Error(
      `Cannot enable isolate_worktree in "${repoRoot}" because the repository has no commits yet. Create an initial commit first.`,
    );
  }

  await ensureWorktreeExclude(repoRoot);

  const safeName = sanitizeName(sessionName);
  const worktreesRoot = path.join(repoRoot, ".rtm-worktrees");
  const targetDir = path.join(worktreesRoot, safeName);
  const branch = `agent-hub/${safeName}`;

  if (await pathExists(targetDir)) {
    let activeBranch = branch;
    try {
      activeBranch = await runGit(targetDir, ["rev-parse", "--abbrev-ref", "HEAD"]) || branch;
    } catch {
      // Keep expected branch name
    }
    return {
      baseCwd: resolvedBase,
      effectiveCwd: targetDir,
      isWorktree: true,
      branch: activeBranch,
    };
  }

  await fs.promises.mkdir(worktreesRoot, { recursive: true });
  await runGit(repoRoot, ["worktree", "add", "-B", branch, targetDir, "HEAD"]);

  return {
    baseCwd: resolvedBase,
    effectiveCwd: targetDir,
    isWorktree: true,
    branch,
  };
}

export interface WorktreeInspection {
  branch: string;
  clean: boolean;
  statusLines: string[];
  diffStat: string;
  diff: string;
  truncated: boolean;
}

export interface WorktreeMergeResult {
  merged: boolean;
  alreadyUpToDate?: boolean;
  branch: string;
  commit?: string;
  summary: string;
}

const MAX_DIFF_CHARS = 60_000;

async function runGitWithBuffer(cwd: string, args: string[], maxBuffer = 8 * 1024 * 1024): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    maxBuffer,
    windowsHide: true,
  });
  return stdout;
}

function assertWorktreeInsideRepo(repoRoot: string, worktreePath: string): string {
  const resolvedTarget = path.resolve(worktreePath);
  const allowedParents = [
    path.resolve(repoRoot, ".rtm-worktrees"),
    path.resolve(repoRoot, ".agent-hub-worktrees"),
  ];
  const normTarget = process.platform === "win32" ? resolvedTarget.toLowerCase() : resolvedTarget;
  const insideAllowed = allowedParents.some((parent) => {
    const normParent = process.platform === "win32" ? parent.toLowerCase() : parent;
    return normTarget.startsWith(normParent + path.sep);
  });
  if (!insideAllowed) {
    throw new Error(t("accessDeniedToWorktreeOutsideTheManaged", resolvedTarget));
  }
  return resolvedTarget;
}

/**
 * Removes a previously created git worktree directory if it exists under .rtm-worktrees
 * (or legacy .agent-hub-worktrees), and best-effort deletes its `agent-hub/*` branch.
 */
export async function removeSessionWorktree(baseCwd: string, worktreePath: string): Promise<void> {
  const repoRoot = await runGit(path.resolve(baseCwd), ["rev-parse", "--show-toplevel"]);
  const resolvedTarget = assertWorktreeInsideRepo(repoRoot, worktreePath);
  let branchName = "";
  if (await pathExists(resolvedTarget)) {
    try {
      branchName = await runGit(resolvedTarget, ["rev-parse", "--abbrev-ref", "HEAD"]);
    } catch {
      // Ignore branch detection errors
    }
  }
  try {
    await runGit(repoRoot, ["worktree", "remove", "--force", resolvedTarget]);
  } catch (err) {
    if (await pathExists(resolvedTarget)) {
      throw err;
    }
  }
  const fallbackBranch = `agent-hub/${path.basename(resolvedTarget)}`;
  const targetBranch =
    branchName.startsWith("agent-hub/") ? branchName : fallbackBranch;
  if (targetBranch.startsWith("agent-hub/")) {
    try {
      await runGit(repoRoot, ["branch", "-D", targetBranch]);
    } catch {
      // Branch may already be deleted or checked out elsewhere
    }
  }
}

/**
 * Inspects committed and uncommitted changes in an isolated session worktree compared against
 * the main workspace HEAD.
 */
export async function inspectWorktreeChanges(baseCwd: string, worktreePath: string): Promise<WorktreeInspection> {
  const repoRoot = await runGit(path.resolve(baseCwd), ["rev-parse", "--show-toplevel"]);
  const resolvedTarget = assertWorktreeInsideRepo(repoRoot, worktreePath);
  if (!(await pathExists(resolvedTarget))) {
    throw new Error(t("theWorktreeForThisSessionNoLonger"));
  }

  const branch = await runGit(resolvedTarget, ["rev-parse", "--abbrev-ref", "HEAD"]) || "(detached)";
  const statusRaw = await runGit(resolvedTarget, ["status", "--short"]);
  const statusLines = statusRaw
    ? statusRaw.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean)
    : [];
  const baseHead = await runGit(repoRoot, ["rev-parse", "--verify", "HEAD"]);

  let diffStat = "";
  let diff = "";
  try {
    diffStat = (await runGitWithBuffer(resolvedTarget, ["diff", "--stat", baseHead])).trim();
    diff = await runGitWithBuffer(resolvedTarget, ["diff", baseHead]);
  } catch {
    diffStat = "";
    diff = "";
  }

  const untracked = statusLines
    .filter((l) => l.startsWith("?? "))
    .map((l) => l.slice(3).trim().replace(/^"(.*)"$/, "$1"));
  const untrackedChunks: string[] = [];
  for (const relPath of untracked.slice(0, 12)) {
    const absPath = path.join(resolvedTarget, relPath);
    try {
      const stat = await fs.promises.stat(absPath);
      if (!stat.isFile() || stat.size > 64 * 1024) {
        untrackedChunks.push(t("untrackedFileDiff", relPath, stat.size));
        continue;
      }
      const raw = await fs.promises.readFile(absPath);
      if (raw.includes(0)) {
        untrackedChunks.push(t("untrackedBinaryDiff", relPath, stat.size));
        continue;
      }
      const lines = raw.toString("utf8").split(/\r?\n/);
      const preview = lines.slice(0, 200).map((line) => `+${line}`).join("\n");
      const more = lines.length > 200 ? t("diffLineLimit", lines.length) : "";
      untrackedChunks.push(`diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lines.length} @@\n${preview}${more}`);
    } catch {
      // Ignore unreadable untracked entry
    }
  }

  let combined = [diff.trimEnd(), ...untrackedChunks].filter(Boolean).join("\n\n");
  let truncated = false;
  if (combined.length > MAX_DIFF_CHARS) {
    combined = t("diffCharacterLimit", combined.slice(0, MAX_DIFF_CHARS), MAX_DIFF_CHARS);
    truncated = true;
  }

  const clean = statusLines.length === 0 && combined.length === 0;
  return {
    branch,
    clean,
    statusLines,
    diffStat,
    diff: combined,
    truncated,
  };
}

/**
 * Snapshots uncommitted worktree changes onto its branch and merges into the main repo HEAD.
 * Automatically aborts on conflict so the main working tree stays clean.
 */
export async function mergeSessionWorktree(baseCwd: string, worktreePath: string): Promise<WorktreeMergeResult> {
  const repoRoot = await runGit(path.resolve(baseCwd), ["rev-parse", "--show-toplevel"]);
  const resolvedTarget = assertWorktreeInsideRepo(repoRoot, worktreePath);
  if (!(await pathExists(resolvedTarget))) {
    throw new Error(t("cannotMergeBecauseTheSessionsWorktreeNo"));
  }

  const branch = await runGit(resolvedTarget, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!branch || branch === "HEAD") {
    throw new Error(t("cannotMergeAutomaticallyFromADetachedHead"));
  }

  const worktreeStatus = await runGit(resolvedTarget, ["status", "--short"]);
  if (worktreeStatus) {
    await runGit(resolvedTarget, ["add", "-A"]);
    await runGit(resolvedTarget, ["commit", "-m", "chore(rtm): snapshot worktree changes before merge"]);
  }

  const baseHead = await runGit(repoRoot, ["rev-parse", "--verify", "HEAD"]);
  const worktreeHead = await runGit(resolvedTarget, ["rev-parse", "--verify", "HEAD"]);

  try {
    await execFileAsync("git", ["-C", repoRoot, "merge-base", "--is-ancestor", worktreeHead, baseHead], {
      windowsHide: true,
    });
    return {
      merged: false,
      alreadyUpToDate: true,
      branch,
      commit: baseHead,
      summary: t("theWorktreeBranchHasNoChangesTo"),
    };
  } catch {
    // Has new commits ahead of baseHead; proceed to merge
  }

  try {
    const mergeOutput = (await runGitWithBuffer(repoRoot, ["merge", "--no-edit", branch])).trim();
    const newHead = await runGit(repoRoot, ["rev-parse", "--verify", "HEAD"]);
    return {
      merged: true,
      branch,
      commit: newHead,
      summary: mergeOutput || t("mergedBranchIntoTheCurrentMainBranch", branch),
    };
  } catch (err) {
    try {
      await runGit(repoRoot, ["merge", "--abort"]);
    } catch {
      // Ignore if merge state did not enter conflicted state (e.g., dirty worktree error)
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(t("couldNotMergeBranchTheMergeWas", branch, detail));
  }
}

/**
 * Produces a concise git branch, status, and diff summary for a workspace.
 */
export async function summarizeWorkspaceChanges(cwd: string): Promise<string> {
  try {
    const branch = await runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const status = await runGit(cwd, ["status", "--short"]);
    const diffStat = await runGit(cwd, ["diff", "--stat"]);
    const lines = [`Branch: ${branch || "(detached)"}`];
    lines.push(status ? `Status:\n${status}` : "Status: clean");
    if (diffStat) {
      lines.push(`Diff stat:\n${diffStat}`);
    }
    return lines.join("\n");
  } catch {
    return "Workspace: (not a git repository or git status unavailable)";
  }
}
