import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Opens an OS-native folder selection dialog and returns the selected directory path.
 */
export async function pickNativeDirectory(
  initialDir?: string,
): Promise<{ cancelled: boolean; path?: string }> {
  const resolvedInitial = initialDir ? path.resolve(initialDir) : process.cwd();
  const safeInitial = fs.existsSync(resolvedInitial) ? resolvedInitial : process.cwd();

  if (process.platform === "win32") {
    const psScript = [
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
      "Add-Type -AssemblyName System.Windows.Forms",
      "$owner = New-Object System.Windows.Forms.Form",
      "$owner.TopMost = $true",
      "$owner.ShowInTaskbar = $false",
      "$owner.StartPosition = 'Manual'",
      "$owner.Location = New-Object System.Drawing.Point(-32000, -32000)",
      "$dlg = New-Object System.Windows.Forms.FolderBrowserDialog",
      "$dlg.Description = 'RTM Workspace'",
      "$dlg.ShowNewFolderButton = $true",
      `$initPath = ${JSON.stringify(safeInitial)}`,
      "if (Test-Path -LiteralPath $initPath -PathType Container) { $dlg.SelectedPath = $initPath }",
      "$res = $dlg.ShowDialog($owner)",
      "if ($res -eq [System.Windows.Forms.DialogResult]::OK -and $dlg.SelectedPath) {",
      "  @{ cancelled = $false; path = $dlg.SelectedPath } | ConvertTo-Json -Compress",
      "} else {",
      "  @{ cancelled = $true } | ConvertTo-Json -Compress",
      "}",
      "$dlg.Dispose()",
      "$owner.Dispose()",
    ].join("; ");

    return await new Promise<{ cancelled: boolean; path?: string }>((resolve, reject) => {
      const child = spawn(
        "powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Sta", "-Command", psScript],
        {
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.once("error", reject);
      child.once("exit", (code) => {
        if (code !== 0) {
          reject(new Error(`Folder dialog failed (${code}): ${stderr.trim() || "unknown error"}`));
          return;
        }
        try {
          const line = stdout.trim().split(/\r?\n/).pop() || "{}";
          const parsed = JSON.parse(line) as { cancelled?: boolean; path?: string };
          resolve({
            cancelled: Boolean(parsed.cancelled || !parsed.path),
            path: parsed.path ? path.resolve(parsed.path) : undefined,
          });
        } catch (err) {
          reject(
            new Error(
              `Failed to parse folder dialog output: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
        }
      });
    });
  }

  if (process.platform === "darwin") {
    return await new Promise<{ cancelled: boolean; path?: string }>((resolve) => {
      const child = spawn("osascript", ["-e", "POSIX path of (choose folder)"], {
        stdio: ["ignore", "pipe", "ignore"],
      });
      let stdout = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.once("exit", (code) => {
        const picked = stdout.trim();
        if (code === 0 && picked) {
          resolve({ cancelled: false, path: path.resolve(picked) });
        } else {
          resolve({ cancelled: true });
        }
      });
    });
  }

  return { cancelled: true };
}
