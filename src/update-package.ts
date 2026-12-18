import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import JSZip from "jszip";

export const repository = "ChaldeaTemp/rtm";
export type Channel = "stable" | "preview" | "off";
type Asset = { name: string; digest?: string };
type Release = { tag_name: string; draft?: boolean; prerelease?: boolean; assets: Asset[] };
const maxZip = 32 * 1024 * 1024;

export function validVersion(value: unknown): value is string {
  return typeof value === "string" && value.length <= 80 &&
    /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/.test(value);
}

// Release tags use vMAJOR.MINOR.PATCH with optional prerelease identifiers.
export function compareVersions(a: string, b: string): number {
  const split = (s: string) => s.replace("-", ".").split(".");
  const left = split(a), right = split(b);
  for (let i = 0; i < Math.max(left.length, right.length); ++i) {
    const x = left[i], y = right[i];
    if (x === y) continue;
    if (x === undefined) return i === 3 ? 1 : -1;
    if (y === undefined) return i === 3 ? -1 : 1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx !== ny) return nx ? -1 : 1;
    if (nx) {
      const delta = BigInt(x) - BigInt(y);
      if (delta) return delta > 0 ? 1 : -1;
    } else return x > y ? 1 : -1;
  }
  return 0;
}

export function selectRelease(releases: Release[], channel: Channel, current: string) {
  if (channel === "off") return;
  return releases.filter(r => {
    const v = r.tag_name?.slice(1);
    return !r.draft && r.tag_name?.startsWith("v") && validVersion(v) &&
      (channel === "preview" || (!r.prerelease && !v.includes("-"))) &&
      compareVersions(v, current) > 0;
  }).sort((a, b) => compareVersions(b.tag_name.slice(1), a.tag_name.slice(1)))[0];
}

async function download(url: string, limit: number, signal: AbortSignal) {
  const response = await fetch(url, {
    headers: { "User-Agent": "RTM-Desktop" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(limit === maxZip ? 120_000 : 20_000)]),
  });
  if (!response.ok || !response.body) throw new Error("HTTP " + response.status);
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) throw new Error("Download too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function availableRelease(channel: Channel, current: string, signal: AbortSignal) {
  const list = await download("https://api.github.com/repos/" + repository + "/releases?per_page=100", 4_000_000, signal);
  return selectRelease(JSON.parse(list.toString()), channel, current);
}

export function verifyPackage(bytes: Buffer, version: string, sums: string, digest?: string) {
  const name = "rtm-" + version + "-source.zip";
  const hashes = sums.split(/\r?\n/).map(l => /^([a-fA-F0-9]{64})\s+\*?(\S+)$/.exec(l.trim()))
    .filter(m => m?.[2] === name);
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (hashes.length !== 1 || hashes[0]?.[1]?.toLowerCase() !== hash || (digest && digest !== "sha256:" + hash)) {
    throw new Error("SHA-256 mismatch");
  }
  return hash;
}

export async function fetchPackage(release: Release, signal: AbortSignal) {
  const version = release.tag_name.slice(1);
  if (!validVersion(version)) throw new Error("Invalid tag");
  const name = "rtm-" + version + "-source.zip";
  const asset = release.assets.find(a => a.name === name);
  if (!asset || !release.assets.some(a => a.name === "SHA256SUMS.txt")) throw new Error("Missing release assets");
  const base = "https://github.com/" + repository + "/releases/download/v" + version + "/";
  const sums = await download(base + "SHA256SUMS.txt", 65536, signal);
  const bytes = await download(base + name, maxZip, signal);
  verifyPackage(bytes, version, sums.toString(), asset.digest);
  return bytes;
}

/** Extract only runtime source into a fresh directory. Never unpack over the installation. */
export async function extractSource(bytes: Buffer, version: string, dir: string) {
  const zip = await JSZip.loadAsync(bytes);
  const files = Object.values(zip.files);
  if (files.length > 3000) throw new Error("Too many files");
  const manifest = files.filter(f => /^([^/]+\/)?package\.json$/.test(f.name));
  if (manifest.length !== 1) throw new Error("Expected one package");
  const prefix = manifest[0]!.name.slice(0, -"package.json".length);
  let size = 0;
  for (const file of files) {
    if (file.dir) continue;
    const name = file.name.slice(prefix.length);
    if (!file.name.startsWith(prefix) || file.unsafeOriginalName !== file.name ||
        !/^[\w./@+-]+$/.test(name) || name.includes("//") ||
        name.split("/").some(p => !p || p.endsWith(".") || p === "node_modules") ||
        (typeof file.unixPermissions === "number" && (file.unixPermissions & 0o170000) === 0o120000)) {
      throw new Error("Invalid archive path");
    }
    if (!/^(src\/|bridges\/|package(-lock)?\.json$|tsconfig\.json$|LICENSE$)/.test(name)) continue;
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const data: Buffer[] = [];
    for await (const chunk of new Readable().wrap(file.nodeStream("nodebuffer"))) {
      size += chunk.length;
      if (size > 96 * 1024 * 1024) throw new Error("Expanded package too large");
      data.push(Buffer.from(chunk));
    }
    fs.writeFileSync(target, Buffer.concat(data), { flag: "wx" });
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  if (pkg.name !== "rtm" || pkg.version !== version || !validVersion(version)) throw new Error("Wrong package version");
  for (const name of ["src/index.ts", "src/ui/index.html", "package-lock.json", "tsconfig.json"]) {
    if (!fs.statSync(path.join(dir, name)).isFile()) throw new Error("Incomplete package");
  }
}

function run(dir: string, command: string, args: string[], signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: dir, windowsHide: true, stdio: "ignore", timeout: 300_000, signal,
      env: { ...process.env, RTM_DATA_DIR: path.join(dir, ".probe") },
    });
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolve() : reject(new Error("Preparation failed (" + code + ")")));
  });
}

export async function preparePackage(dir: string, signal: AbortSignal) {
  const args = ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--include=dev", "--prefer-offline"];
  const npm = path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
  if (fs.existsSync(npm)) {
    await run(dir, process.execPath, [npm, ...args], signal);
  } else if (process.platform === "win32") {
    await run(dir, process.env.ComSpec || "cmd.exe", ["/d", "/c", "npm.cmd", ...args], signal);
  } else await run(dir, "npm", args, signal);
  await run(dir, process.execPath, ["node_modules/typescript/bin/tsc"], signal);
  // Isolate the probe from the live task store. No agents or windows are started.
  await run(dir, process.execPath, ["dist/index.js", "desktop", "--cwd", dir, "--dry-run"], signal);
}
