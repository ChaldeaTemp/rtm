import "../scripts/isolate-data.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AgentRegistry } from "../src/hub/agent-registry.js";
import { AgentHubServer } from "../src/hub/server.js";

const flash = "xiaomi-token-plan-cn/mimo-v2.6-flash";
const pro = "xiaomi-token-plan-cn/mimo-v2.6-pro";
const old = flash + "/high";
const catalog = (...ids: string[]) => ({
  agent: "mimo", updatedAt: Date.now(), models: ids.map(id => ({ id, name: id })),
});

test("MiMo aliases require the same provider and model, and a removed variant", () => {
  const registry = new AgentRegistry(process.env.RTM_DATA_DIR!, { persistCache: false });
  assert.equal(registry.compatibleModelId("mimo", old), old);
  registry.updateModelCatalog(catalog(flash, old));
  assert.equal(registry.compatibleModelId("mimo", old), old);
  registry.updateModelCatalog(catalog(flash, "deepseek/deepseek-flash", "xiaomi/mimo-v2.6-pro"));
  assert.equal(registry.compatibleModelId("codex", old), old);
  assert.equal(registry.compatibleModelId("mimo", "xiaomi/mimo-v2.6-pro/low"), "xiaomi/mimo-v2.6-pro");
  assert.deepEqual(registry.compatibleMimoModels([old, flash, flash + "/medium", pro + "/high",
    flash + "/max", "deepseek/deepseek-flash/high"]),
    [flash, pro + "/high", flash + "/max", "deepseek/deepseek-flash/high"]);
});

test("MiMo refresh and restart migrate task selections without widening the whitelist", async () => {
  const baseCwd = fs.mkdtempSync(path.join(os.tmpdir(), "rtm-mimo-"));
  const stateFile = path.join(baseCwd, "state.json");
  const create = () => new AgentHubServer({
    baseCwd, writeRuntimeFile: false, persistState: true, stateFile,
  });
  let hub = create();
  try {
    hub.registry.upsertAgent({ id: "mimo", label: "MiMo", command: "mimo", enabled: true,
      defaultModel: old, models: [old, pro + "/high"] });
    const input = { leadAgent: "mimo", leadModel: old, modelAllowlist: { mimo: [old] } };
    const { groupId } = hub.createGroup(input);
    assert.equal(hub.getGroup(groupId)?.leadModel, old);
    const latest = catalog(pro, flash, "xiaomi/mimo-v2.6-flash");
    hub.registry.updateModelCatalog(latest);
    hub.pool.emit("hub_event", { type: "models_updated", agent: "mimo", catalog: latest, timestamp: Date.now() });
    assert.equal(hub.registry.getDefinition("mimo")?.defaultModel, flash);
    assert.deepEqual(hub.registry.getDefinition("mimo")?.models, [flash, pro]);
    assert.deepEqual(hub.getGroup(groupId)?.modelAllowlist, { mimo: [flash] });
    assert.equal(hub.getGroup(groupId)?.leadModel, flash);
    assert.equal((await hub.setGroupModel(groupId, { model: old })).group.agentModels?.mimo, flash);
    await assert.rejects(hub.setGroupModel(groupId, { model: pro + "/high" }));
    await assert.rejects(hub.setGroupModel(groupId, { model: "xiaomi/mimo-v2.6-flash" }));
    assert.equal(hub.createGroup(input).leadModel, flash);
    assert.deepEqual(input.modelAllowlist.mimo, [old]);
    hub.registry.updateModelCatalog(catalog(old, flash));
    const saved = hub.createGroup(input);
    assert.equal(saved.leadModel, old);
    await hub.stop();
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    state.sessions.push({
      groupId: saved.groupId, agent: "mimo", sessionKey: "mimo:legacy", status: "closed",
      currentModelId: old, modelCatalog: catalog(old, flash), usage: { modelId: old },
    });
    fs.writeFileSync(stateFile, JSON.stringify(state));
    fs.writeFileSync(path.join(baseCwd, ".rtm", "models-cache.json"), JSON.stringify({ mimo: latest }));
    hub = create();
    assert.equal(hub.getGroup(saved.groupId)?.leadModel, flash);
    assert.deepEqual(hub.getGroup(saved.groupId)?.modelAllowlist, { mimo: [flash] });
    hub.flushState();
    const restored = JSON.parse(fs.readFileSync(stateFile, "utf8")).sessions[0];
    assert.equal(restored.currentModelId, flash);
    assert.equal(restored.modelCatalog.currentModelId, flash);
    assert.equal(restored.usage.modelId, old);
  } finally {
    await hub.stop();
  }
});
