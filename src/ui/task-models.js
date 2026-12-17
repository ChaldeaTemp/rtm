import { t, th } from "./i18n.js";

export function modelsForTask(group, agent, catalog) {
  const models = catalog?.models ?? [];
  if (!group?.modelAllowlist) return models;
  return (group.modelAllowlist[agent] ?? []).map(id => models.find(m => m.id === id) ?? { id });
}

export function modelLimitLabel(list) {
  return list ? t("taskModelsCount", Object.values(list).flat().length) : t("taskModelsOff");
}

// Workbench creation and board publishing have independent drafts. Closing without applying
// never changes the caller's selection, even if a catalog request is still in flight.
export function chooseTaskModels(lead, current, apply, batch = false) {
  const app = window.HUB_APP;
  const dialog = document.createElement("dialog");
  dialog.className = "task-model-dialog";
  dialog.setAttribute("aria-labelledby", "taskModelHeading");
  dialog.innerHTML = `
    <header><h2 id="taskModelHeading">${th("taskModels")}</h2>
      <p>${th("taskModelsHint")} ${batch ? th("taskModelsBatch") : ""}</p></header>
    <div class="task-model-list"></div>
    <label class="task-primary">${th("taskModelsPrimary")}<select class="text-input"></select></label>
    <footer>
      <button type="button" class="alma-btn" data-reset>${th("taskModelsReset")}</button>
      <button type="button" class="alma-btn" data-cancel>${th("cancel")}</button>
      <button type="button" class="alma-btn alma-btn-primary" data-apply>${th("taskModelsApply")}</button>
    </footer>`;
  const body = dialog.querySelector(".task-model-list");
  const primary = dialog.querySelector("select");
  const submit = dialog.querySelector("[data-apply]");
  const selected = new Map();
  const agents = [...app.getEnabledAgents()].sort((a,b) => Number(b.agent === lead) - Number(a.agent === lead));
  const refresh = () => {
    const previous = primary.value || current?.leadModel;
    const ids = [...(selected.get(lead) ?? [])];
    primary.replaceChildren(...ids.map(id => new Option(id, id)));
    if (ids.includes(previous)) primary.value = previous;
    if (!ids.length) primary.add(new Option(t("taskModelsMissing", app.agentName(lead)), ""));
    primary.disabled = submit.disabled = !ids.length;
  };
  for (const agent of agents) {
    const id = agent.agent;
    const checked = new Set(current?.modelAllowlist?.[id] ?? []);
    selected.set(id, checked);
    const section = document.createElement("section");
    const heading = document.createElement("strong");
    heading.textContent = app.agentName(id) + (lead === id ? " · " + t("taskModelsLead") : "");
    const choices = document.createElement("div");
    const load = document.createElement("button");
    load.type = "button";
    load.className = "alma-btn alma-btn-outline alma-btn-sm";
    const render = (attempted = false) => {
      const catalog = app.getAgentModelCatalog(id);
      const ids = new Set((catalog?.models ?? []).map(m => m.id).filter(Boolean));
      if (!ids.size) for (const model of agent.models ?? []) ids.add(model);
      if (!ids.size && agent.defaultModel) ids.add(agent.defaultModel);
      for (const model of checked) ids.add(model);
      choices.replaceChildren();
      if (!ids.size && attempted) choices.textContent = t("taskModelsEmpty");
      for (const model of ids) {
        const label = document.createElement("label");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.value = model;
        input.dataset.agent = id;
        input.checked = checked.has(model);
        input.onchange = () => {
          if (input.checked) checked.add(model);
          else checked.delete(model);
          refresh();
        };
        label.append(input, model);
        choices.append(label);
      }
      load.textContent = t("taskModelsDiscover");
      load.disabled = false;
    };
    load.onclick = async () => {
      load.disabled = true;
      load.textContent = t("loadingModels");
      await app.ensureAgentModelsLoaded(id, true);
      if (dialog.open) render(true);
    };
    section.append(heading, load, choices);
    body.append(section);
    render();
  }
  refresh();
  dialog.querySelector("[data-reset]").onclick = () => { apply(undefined); dialog.close(); };
  dialog.querySelector("[data-cancel]").onclick = () => dialog.close();
  submit.onclick = () => {
    const list = Object.fromEntries([...selected].filter(([, ids]) => ids.size).map(([id, ids]) => [id, [...ids]]));
    apply({ modelAllowlist: list, leadModel: primary.value });
    dialog.close();
  };
  dialog.addEventListener("keydown", event => event.stopPropagation());
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

// Changing the lead never silently clears an existing restriction.
export function modelOptionsForLead(options, lead) {
  if (!options) return {};
  const models = options.modelAllowlist[lead];
  if (!models?.length) throw new Error(t("taskModelsMissing", window.HUB_APP.agentName(lead)));
  return { ...options, leadModel: models.includes(options.leadModel) ? options.leadModel : models[0] };
}
