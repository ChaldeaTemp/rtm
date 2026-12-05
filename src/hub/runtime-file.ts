import fs from "node:fs";
import path from "node:path";
import { installDataDir } from "./data-dir.js";
import { PROJECT_ROOT } from "./paths.js";

/** Where a running hub publishes its address, so a second launch can find it. */
export const RUNTIME_FILE = path.join(installDataDir(PROJECT_ROOT), "runtime.json");

export interface RuntimeFileInfo {
  url: string;
  port: number;
  pid: number;
  baseCwd: string;
  startedAt: number;
}

export function readRuntimeFile(): RuntimeFileInfo | undefined {
  if (!fs.existsSync(RUNTIME_FILE)) {
    return undefined;
  }
  try {
    return JSON.parse(fs.readFileSync(RUNTIME_FILE, "utf8")) as RuntimeFileInfo;
  } catch {
    return undefined;
  }
}
