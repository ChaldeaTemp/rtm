import {allowedPeers, delegateLabel, editDelegates} from "./delegates.js";
import { apiFetch, t } from "./i18n.js";
import { activity, esc, graph, project, statusLabel, themeIcon, themeTitle, tr } from "./terminal-flow.js";
import { icon } from "./terminal-icons.js";
import { createSearch } from "./terminal-search.js";

const active = () => !document.body.dataset.skin;
const byId = (id) => document.getElementById(id);
let app, s, els, actions, search, bar, drawer, popup, sessionButton, toolButton;
let pinned = false;
const button = (id, name, title) =>
  `<button type="button" class="term-btn" data-term="${id}" title="${esc(title)}" aria-label="${esc(title)}">${icon(name)}</button>`;

function mount(api) {
  app = window.HUB_APP;
  ({ STATE: s, els } = app);
  actions = api;
  search = createSearch(app, actions);
  bar = document.createElement("nav");
  bar.className = "term-only term-bar";
  els.workbench.prepend(bar);
  drawer = document.createElement("aside");
  drawer.className = "term-only term-drawer";
  drawer.hidden = true;
  els.workbench.append(drawer);
  popup = document.createElement("div");
  popup.className = "term-only term-popup";
  popup.hidden = true;
  document.body.append(popup);
  const model = els.workbench.querySelector(".composer-model-bar");
  model.insertAdjacentHTML(
    "afterbegin",
    `<button type="button" class="term-only term-btn term-tools">${icon("plus")}</button>`,
  );
  toolButton = model.firstElementChild;
  toolButton.onclick = () => (els.composerSuggest.hidden ? actions.suggest() : actions.closeComposerSuggest());
  model.insertAdjacentHTML("beforeend", '<button type="button" class="term-only term-btn term-sessions"></button>');
  sessionButton = model.lastElementChild;
  sessionButton.onclick = () => menu(sessionButton, sessionItems());
  bar.onclick = (e) => {
    const target = e.target.closest("[data-term]");
    if (!target) return;
    switch (target.dataset.term) {
      case "back":
        app.setScreenMode("board");
        break;
      case "theme":
        els.themeToggleBtn.click();
        refresh();
        break;
      case "search":
        search.search("all");
        break;
      case "branch":
        drawer.hidden = !drawer.hidden;
        refresh();
        break;
      case "more":
        menu(target, moreItems());
        break;
    }
  };
  drawer.onclick = (e) => {
    const target = e.target.closest("[data-term]");
    if (!target) return;
    const id = target.dataset.term;
    if (id === "pin") pinned = !pinned;
    else if (id === "close") {
      pinned = false;
      drawer.hidden = true;
    } else if (id === "flow") app.setStageView("workflow");
    else selectStream(id);
    refresh();
  };
  document.addEventListener("pointerdown", (e) => {
    if (!active()) return;
    if (!e.target.closest(".term-popup,.term-sessions,[data-term=more]")) popup.hidden = true;
    if (!els.composerSuggest.hidden && !e.target.closest(".composer-suggest,.term-tools,#promptInput,#sendBtn"))
      actions.closeComposerSuggest();
    if (!e.target.closest(".sidebar,.inspector,.alma-modal-backdrop,dialog,.settings-backdrop")) closePanels();
  });
  window.addEventListener("resize", () => (popup.hidden = true));
  els.groupList.addEventListener("click", (e) => {
    if (active() && e.target.closest(".group-card") && !e.target.closest(".group-actions")) closePanels();
  });
}

function selectStream(key) {
  if (!pinned || matchMedia("(max-width:920px)").matches) drawer.hidden = true;
  app.selectGroup(s.activeGroupId, key);
}
function closePanels() {
  els.workbench.classList.remove("term-tasks-open", "term-info-open");
}
function sidebar() {
  if (document.body.dataset.screen !== "workbench") app.setScreenMode("workbench");
  els.workbench.classList.add("term-tasks-open");
}
function screenChanged() {
  if (active()) actions.closeComposerSuggest();
  popup.hidden = true;
  closePanels();
  if (!pinned) drawer.hidden = true;
}
function skinChanged() {
  screenChanged();
  actions.closeComposerSuggest();
  if (!els.quickSwitcherBackdrop.hidden) actions.closeQuickSwitcher();
  if (active()) refresh();
  if (s.activeGroupId && document.body.dataset.screen === "workbench") app.renderAll();
}
function refresh() {
  if (!active() || document.body.dataset.screen !== "workbench") return;
  const group = actions.getActiveGroup();
  const cwd = group?.cwd || s.baseCwd;
  const header = `${button("back", "arrow-left", t("backToBoard"))}
    <span title="${esc(cwd)}">RTM　/　${esc(project(cwd))}</span>
    ${button("theme", document.body.classList.contains("dark") ? "sun" : "moon", themeTitle())}
    ${button("search", "search", t("search"))}<kbd>Ctrl K</kbd>
    ${group && s.stageView === "chat" ? button("branch", "git-branch", tr("协作", "Collaboration")) : ""}
    ${button("more", "dots", tr("更多", "More"))}`;
  if (bar.markup !== header) {
    bar.innerHTML = header;
    bar.markup = header;
  }
  const branch = bar.querySelector("[data-term=branch]");
  branch?.setAttribute("aria-pressed", String(!drawer.hidden));
  els.workbench.classList.toggle("term-split", !!branch && !drawer.hidden);
  if (!group) return;
  toolButton.title = tr("工具和命令", "Tools and commands");
  const current = actions.getActiveStreamSession();
  sessionButton.textContent =
    (s.activeStreamKey?.startsWith("sub:")
      ? app.agentName(current?.agent) + " · " + (current?.label || current?.name || t("subsession2"))
      : tr("主会话", "Main")) + " ▾";
  if (!branch || drawer.hidden) return;
  const { rows } = activity(group);
  const markup = `<header>${tr("协作", "Collaboration")}<span></span>${button("pin", pinned ? "pin-off" : "pin", pinned ? tr("取消固定", "Unpin") : tr("固定", "Pin"))}${button("close", "x", tr("关闭", "Close"))}</header>
    <h4>${tr("任务流转", "Task flow")}</h4><div class="term-graph-scroll"><div></div></div>
    <h4>${tr("当前任务", "Current task")}</h4>
    ${rows
      .map(
        (
          row,
        ) => `<button class="term-row" data-term="${esc(row.key)}" aria-current="${row.key === s.activeStreamKey}">
      <span><strong>${esc(row.name)}</strong>　${row.index && row.status === "completed" ? icon("check") : row.index && row.status === "running" ? '<i class="dot running"></i>' : ""} ${row.index ? esc(statusLabel(row.status)) : tr("主会话", "Main")}</span>
      <small title="${esc(row.text.slice(0, 300))}">${esc(row.text.slice(0, 120))}</small>${icon("chevron-right")}</button>`,
      )
      .join("")}
    <button class="term-btn" data-term="flow">${tr("查看工作流", "Workflow")} ${icon("arrow-up-right")}</button>`;
  const key = markup + themeIcon() + rows.map((r) => r.parent?.index).join(",");
  if (key === drawer.markup) return;
  drawer.markup = key;
  drawer.innerHTML = markup;
  graph(drawer.querySelector(".term-graph-scroll > div"), rows, true);
}

function menu(anchor, items) {
  if (!popup.hidden && popup.anchor === anchor) {
    popup.hidden = true;
    return;
  }
  popup.anchor = anchor;
  popup.replaceChildren();
  for (const [label, run] of items) {
    const btn = document.createElement("button");
    btn.textContent = label;
    btn.onclick = () => {
      popup.hidden = true;
      run();
    };
    popup.append(btn);
  }
  popup.hidden = false;
  const r = anchor.getBoundingClientRect();
  popup.style.left = Math.max(8, Math.min(r.left, innerWidth - popup.offsetWidth - 8)) + "px";
  popup.style.top = (r.top > innerHeight / 2 ? Math.max(8, r.top - popup.offsetHeight - 6) : r.bottom + 5) + "px";
  popup.firstElementChild?.focus();
}
function sessionItems() {
  const { rows } = activity(actions.getActiveGroup());
  return rows.map((r) => [
    r.name + " · " + (r.index ? r.text.slice(0, 48) : tr("主会话", "Main")),
    () => selectStream(r.key),
  ]);
}
function moreItems() {
  const g = actions.getActiveGroup();
  const items = [
    [t("tasks"), sidebar],
    [t("newTask"), actions.openNewTaskPopover],
    [tr("归档", "Archive"), () => search.search("archive")],
  ];
  if (g) {
    items.push(
      [tr("查找本会话　Ctrl F", "Find here　Ctrl F"), () => search.search("current")],
      [t("workflow"), () => app.setStageView("workflow")],
      [t("usage"), () => app.setStageView("telemetry")],
      [t("inspector"), () => els.workbench.classList.add("term-info-open")],
      [t("directories"), () => byId("pickCwdBtn").click()],
      [t("export"), () => actions.exportGroupMarkdown()],
    );
    if (!g.archived) items.push([delegateLabel(g.subAgents),()=>editDelegates(g)]);
    if (!g.archived)
      items.push([
        t("toolApprovalPolicy") + " · " + els.permSelect.selectedOptions[0]?.textContent,
        () => {
          menu(
            bar.querySelector("[data-term=more]"),
            [...els.permSelect.options].map((opt) => [
              opt.textContent,
              () => {
                els.permSelect.value = opt.value;
                els.permSelect.dispatchEvent(new Event("change"));
              },
            ]),
          );
        },
      ]);
    items.push([g.archived ? t("restoreTask") : t("archiveTask"), () => actions.toggleArchiveTaskGroup(g)]);
  }
  items.push([t("settings"), () => app.openSettings("general")]);
  return items;
}

async function subTask() {
  const group = actions.getActiveGroup();
  if (!group || group.archived) return;
  if(!allowedPeers(group).length) return editDelegates(group);
  const dialog = document.createElement("dialog");
  dialog.className = "term-only term-sub";
  dialog.innerHTML = `<form><h3>${tr("创建子会话", "New subsession")}</h3>
    <select required aria-label="Agent"></select>
    <textarea rows="5" required placeholder="${tr("输入子任务…", "Describe the subtask…")}"></textarea>
    <span role="alert"></span><footer><button type="button" class="alma-btn">${t("cancel")}</button>
    <button class="alma-btn alma-btn-primary">${t("send")}</button></footer></form>`;
  const select = dialog.querySelector("select");
  for (const { agent } of allowedPeers(group)) {
    if (!group.modelAllowlist || group.modelAllowlist[agent]?.length)
      select.add(new Option(app.agentName(agent), agent));
  }
  const form = dialog.querySelector("form");
  const output = form.querySelector("span");
  const submit = form.querySelector("button:last-child");
  form.querySelector("button").onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const prompt = form.querySelector("textarea").value.trim();
    const target = s.taskGroups.get(group.groupId);
    if (!target || target.archived) {
      output.textContent = tr("任务已关闭", "Task closed");
      return;
    }
    if (!prompt || submit.disabled) return;
    submit.disabled = true;
    try {
      const res = await apiFetch("/api/peer/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          groupId: group.groupId,
          targetAgent: select.value,
          prompt,
          session: "sub-" + crypto.randomUUID().slice(0, 8),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.task) throw Error(data.error || res.statusText);
      if (dialog.open && group.groupId === s.activeGroupId) {
        drawer.hidden = false;
        refresh();
      }
      dialog.close();
    } catch (err) {
      output.textContent = err.message;
      submit.disabled = false;
    }
  };
  document.body.append(dialog);
  dialog.showModal();
}
function context() {
  app.setStageView("workflow");
  const box = byId("wfContextBox");
  if (box) {
    box.open = true;
    box.scrollIntoView({ block: "nearest" });
  }
}
function commands(q, agentCommands) {
  const section = tr("RTM 工具", "RTM Tools");
  const tools = [
    ["sub", "git-branch", tr("创建子会话", "New subsession"), subTask],
    ["flow", "sitemap", t("workflow"), () => app.setStageView("workflow")],
    ["context", "book", t("sharedContext"), context],
    ["usage", "chart-bar", tr("用量统计", "Usage"), () => app.setStageView("telemetry")],
    ["export", "download", tr("导出会话", "Export"), () => actions.exportGroupMarkdown()],
    ["attach", "paperclip", t("attach"), () => els.attachImageBtn.click()],
  ].filter(([name, , title]) => name.includes(q) || title.toLowerCase().includes(q));
  const group = actions.getActiveGroup();
  if (!group || group.archived) return [];
  const agent = actions.getActiveStreamSession()?.agent || group.leadAgent;
  return [
    ...tools.map(([name, glyph, desc, run]) => ({ section, glyph, desc, run, label: "/" + name })),
    ...agentCommands.map((c) => ({
      ...c,
      glyph: "terminal",
      section: tr("Agent 命令", "Agent commands") + " · " + app.agentName(agent),
    })),
  ];
}
function suggestion(item, i, prev, cls) {
  return `${prev?.section !== item.section ? `<small>${esc(item.section)}</small>` : ""}
    <button type="button" class="composer-suggest-item${cls}" data-suggest-idx="${i}">
    ${icon(item.glyph)}<span>${esc(item.desc || item.label)}</span><code>${esc(item.label)}</code></button>`;
}
function key(e) {
  if (document.querySelector("dialog[open],#settingsBackdrop:not([hidden])")) return true;
  if (search.key(e)) return true;
  if (e.key === "Escape" && !els.composerSuggest.hidden) {
    actions.closeComposerSuggest();
    e.preventDefault();
    return true;
  }
  if (
    (e.ctrlKey || e.metaKey) &&
    e.key.toLowerCase() === "f" &&
    s.activeGroupId &&
    document.body.dataset.screen === "workbench"
  ) {
    e.preventDefault();
    search.search("current");
    return true;
  }
  if (
    e.key !== "Escape" ||
    !els.quickSwitcherBackdrop.hidden ||
    !els.appModalBackdrop.hidden ||
    !els.newTaskPopover.hidden
  )
    return false;
  if (!popup.hidden) {
    popup.hidden = true;
    popup.anchor?.focus();
  } else if (els.workbench.matches(".term-tasks-open,.term-info-open")) closePanels();
  else if (!drawer.hidden && !pinned) {
    drawer.hidden = true;
    refresh();
  } else return false;
  e.preventDefault();
  return true;
}
export const terminal = {
  active,
  mount,
  closePanels,
  screenChanged,
  skinChanged,
  refresh,
  sidebar,
  key,
  commands,
  suggestion,
  search: (scope) => search.search(scope),
  results: () => search.results(),
  query: () => search.query(),
  closeSearch: () => search.closeSearch(),
  placeholder: () => tr("继续输入指令…", "Enter a command…"),
};
