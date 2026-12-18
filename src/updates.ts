import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { availableRelease, extractSource, fetchPackage, preparePackage, validVersion, type Channel } from "./update-package.js";

const slot = z.object({ version: z.string().refine(validVersion), id: z.string().regex(/^build-[A-Za-z0-9]{6}$/) });
const schema = z.object({
  channel: z.enum(["stable", "preview", "off"]).default("stable"),
  active: slot.optional(), pending: slot.optional(), previous: slot.optional(),
  blocked: z.string().optional(), checked: z.number().optional(),
});
type State = z.infer<typeof schema>;
type Slot = z.infer<typeof slot>;
type Phase = "idle" | "checking" | "downloading" | "preparing" | "ready" | "current" | "error" | "rollback" | "off";

export function updateRoot(data: string) {
  // Keep executable code outside project checkouts and their task data.
  const key = createHash("sha256").update(path.resolve(data)).digest("hex").slice(0, 24);
  return path.join(process.env.LOCALAPPDATA || os.homedir(), ".rtm-versions", key);
}

export function packageVersion(root: string): string {
  const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
  if (!validVersion(version)) throw new Error("Invalid RTM version");
  return version;
}

export class Installations {
  constructor(readonly root: string) {}

  read(): State {
    const file = path.join(this.root, "versions.json");
    const load = (name: string) => schema.parse(JSON.parse(fs.readFileSync(name, "utf8")));
    try {
      return load(file);
    } catch (error) {
      if (fs.existsSync(file + ".bak")) return load(file + ".bak");
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { channel: "stable" };
      throw error;
    }
  }

  save(state: State) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const file = path.join(this.root, "versions.json");
    const tmp = file + "." + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(schema.parse(state), null, 2), { mode: 0o600 });
    try {
      fs.renameSync(tmp, file);
    } catch (error) {
      // Redirected Windows profiles can report EXDEV even within the same folder.
      // Preserve the last valid state in case the non-atomic copy is interrupted.
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      fs.writeFileSync(file + ".bak", JSON.stringify(this.read()), { mode: 0o600, flush: true });
      fs.copyFileSync(tmp, file);
      fs.unlinkSync(tmp);
    }
  }

  async stage(bytes: Buffer, version: string, signal: AbortSignal) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const dir = fs.mkdtempSync(path.join(this.root, "build-"));
    try {
      await extractSource(bytes, version, dir);
      await preparePackage(dir, signal);
      signal.throwIfAborted();
      return { id: path.basename(dir), version };
    } catch (error) {
      // Only the private directory allocated for this attempt can be removed.
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      throw error;
    }
  }

  entry(build: Slot) {
    const dir = path.join(this.root, slot.parse(build).id);
    if (packageVersion(dir) !== build.version) throw new Error("Version mismatch");
    const entry = path.join(dir, "dist", "index.js");
    if (!fs.statSync(entry).isFile()) throw new Error("Missing desktop entry");
    return entry;
  }

  // Called only by the supervisor, after the new hub has started listening.
  promote(build: Slot) {
    const state = this.read();
    if (state.pending?.id !== build.id) return;
    this.save({ ...state, previous: state.active, active: build, pending: undefined, blocked: undefined });
  }

  rollback(build: Slot) {
    const state = this.read();
    if (state.pending?.id === build.id) state.pending = undefined;
    else if (state.active?.id === build.id) {
      state.active = state.previous;
      state.previous = undefined;
    } else return;
    this.save({ ...state, blocked: build.version });
  }
}

export class DesktopUpdates {
  private phase: Phase = "idle";
  private controller?: AbortController;
  private target?: string;
  constructor(readonly installs: Installations, readonly version: string) {}

  status() {
    const state = this.installs.read();
    const phase = state.channel === "off" ? "off" : state.pending ? "ready" :
      state.blocked && (this.phase === "current" || this.phase === "idle") ? "rollback" : this.phase;
    return { version: this.version, channel: state.channel, phase, target: state.pending?.version ??
      (phase === "rollback" ? state.blocked : this.target), checked: state.checked };
  }

  setChannel(channel: Channel) {
    const state = this.installs.read();
    if (channel === state.channel) return;
    this.stop();
    this.installs.save({ ...state, channel, pending: undefined });
    this.phase = "idle";
    this.target = undefined;
    void this.check();
  }

  stop() {
    this.controller?.abort();
    this.controller = undefined;
  }

  async check(manual = false) {
    if (this.controller) return;
    const ctl = this.controller = new AbortController();
    const { signal } = ctl;
    try {
      const state = this.installs.read();
      if (state.channel === "off" || state.pending) return;
      this.phase = "checking";
      this.target = undefined;
      const release = await availableRelease(state.channel, this.version, signal);
      signal.throwIfAborted();
      this.installs.save({ ...state, checked: Date.now() });
      const version = release?.tag_name.slice(1);
      if (!version || !release || (state.blocked === version && !manual)) {
        this.phase = "current";
        return;
      }
      this.target = version;
      this.phase = "downloading";
      const bytes = await fetchPackage(release, signal);
      signal.throwIfAborted();
      this.phase = "preparing";
      const pending = await this.installs.stage(bytes, version, signal);
      signal.throwIfAborted();
      const latest = this.installs.read();
      if (latest.channel !== state.channel || latest.pending) return;
      this.installs.save({ ...latest, pending });
      this.phase = "ready";
    } catch (error) {
      if (signal.aborted) return;
      this.phase = "error";
      console.warn("[update]", error instanceof Error ? error.message : String(error));
    } finally {
      if (this.controller === ctl) this.controller = undefined;
    }
  }
}
