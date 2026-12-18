import "../scripts/isolate-data.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import JSZip from "jszip";
import { extractSource, selectRelease, verifyPackage } from "../src/update-package.js";
import { DesktopUpdates, Installations } from "../src/updates.js";
import { AgentHubServer } from "../src/hub/server.js";

const tmp = () => fs.mkdtempSync(path.join(process.env.RTM_DATA_DIR!, "update-"));
const release = (version: string) => ({ tag_name: "v" + version, assets: [] });

test("stable, preview, drafts and off never select a downgrade", () => {
  const list = [
    release("0.3.2"), release("0.3.10"), release("0.4.0-rc.2"), release("0.4.0-rc.11"),
    { ...release("0.3.11"), prerelease: true }, { ...release("1.0.0"), draft: true }, release("1.0.1/other"),
  ];
  assert.equal(selectRelease(list, "stable", "0.3.0")?.tag_name, "v0.3.10");
  assert.equal(selectRelease(list, "preview", "0.3.0")?.tag_name, "v0.4.0-rc.11");
  assert.equal(selectRelease(list, "stable", "0.3.10"), undefined);
  assert.equal(selectRelease(list, "preview", "0.4.0"), undefined);
  assert.equal(selectRelease([release("0.4.0")], "stable", "0.4.0-rc.11")?.tag_name, "v0.4.0");
  assert.equal(selectRelease(list, "off", "0.3.0"), undefined);
});

test("verify both checksums and require an exact asset name", () => {
  const bytes = Buffer.from("test");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const sums = hash + "  rtm-1.2.3-source.zip\r\n";
  assert.equal(verifyPackage(bytes, "1.2.3", sums, "sha256:" + hash), hash);
  assert.throws(() => verifyPackage(bytes, "1.2.4", sums));
  assert.throws(() => verifyPackage(bytes, "1.2.3", sums, "sha256:bad"));
  assert.throws(() => verifyPackage(Buffer.from("changed"), "1.2.3", sums));
});

test("only release code is extracted and unsafe or mismatched packages fail", async () => {
  const zip = new JSZip();
  const folder = zip.folder("rtm-1.0.0")!;
  folder.file("package.json", JSON.stringify({ name: "rtm", version: "1.0.0" }));
  for (const name of ["src/index.ts", "src/ui/index.html", "package-lock.json", "tsconfig.json", ".rtm/auth.json"]) {
    folder.file(name, "test");
  }
  const bytes = await zip.generateAsync({ type: "nodebuffer" });
  const dir = tmp();
  await extractSource(bytes, "1.0.0", dir);
  assert.equal(fs.existsSync(path.join(dir, ".rtm")), false);
  await assert.rejects(extractSource(bytes, "1.0.1", tmp()), /Wrong package version/);
  folder.file("../escape", "x");
  await assert.rejects(extractSource(await zip.generateAsync({ type: "nodebuffer" }), "1.0.0", tmp()), /Invalid archive/);
});

test("redirected profiles preserve the last valid pointer if a copy is interrupted", t => {
  const repo = new Installations(tmp());
  const active = { version: "1.0.0", id: "build-111111" };
  t.mock.method(fs, "renameSync", () => { throw Object.assign(new Error("redirected"), { code: "EXDEV" }); });
  repo.save({ channel: "stable", active });
  repo.save({ channel: "preview", active });
  assert.equal(repo.read().channel, "preview");
  fs.writeFileSync(path.join(repo.root, "versions.json"), "{");
  assert.deepEqual(repo.read(), { channel: "stable", active });
  repo.save({ channel: "off", active });
  assert.equal(repo.read().channel, "off");
});

test("stage a verified release, retain the running version, roll back and suppress retry", async t => {
  const repo = new Installations(tmp());
  const old = { version: "1.0.0", id: "build-111111" };
  const next = { version: "1.1.0", id: "build-222222" };
  repo.save({ channel: "stable", active: old });
  const updates = new DesktopUpdates(repo, old.version);
  const bytes = Buffer.from("archive");
  const sums = createHash("sha256").update(bytes).digest("hex") + "  rtm-1.1.0-source.zip";
  const feed = [{ ...release(next.version), assets: [{ name: "rtm-1.1.0-source.zip" }, { name: "SHA256SUMS.txt" }] }];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.startsWith("https://api.github.com/")) return Response.json(feed);
    return new Response(url.endsWith(".zip") ? bytes : sums);
  });
  const stage = t.mock.method(repo, "stage", async () => next);
  await updates.check();
  assert.equal(updates.status().phase, "ready");
  assert.deepEqual(repo.read().active, old);
  assert.deepEqual(repo.read().pending, next);
  repo.promote(next);
  assert.deepEqual(repo.read().previous, old);
  repo.rollback(next);
  await updates.check();
  assert.equal(stage.mock.callCount(), 1);
  assert.equal(updates.status().phase, "rollback");
  assert.deepEqual(repo.read().active, old);
  await updates.check(true);
  assert.equal(stage.mock.callCount(), 2);
  updates.setChannel("off");
  assert.equal(repo.read().pending, undefined);
  assert.equal(updates.status().phase, "off");
});

test("only the authenticated UI can change the update channel, never the download URL", async () => {
  const repo = new Installations(tmp());
  repo.save({ channel: "off" });
  const updates = new DesktopUpdates(repo, "1.0.0");
  const hub = new AgentHubServer({ baseCwd: tmp(), writeRuntimeFile: false, updates });
  try {
    const url = await hub.start(0) + "/api/updates";
    assert.equal((await fetch(url, { headers: { authorization: "Bearer invalid" } })).status, 401);
    assert.equal((await fetch(url, { method: "POST", body: JSON.stringify({ check: true, url: "https://example.com" }) })).ok, false);
    assert.equal((await fetch(url, { method: "POST", body: JSON.stringify({ channel: "dev" }) })).ok, false);
    assert.equal((await (await fetch(url)).json()).phase, "off");
  } finally {
    await hub.stop();
  }
});
