// Chaldea terminal. Keep scheduler actions, publisher and dossier in the board controller.
import { getLocale, t, th } from "./i18n.js";
import { esc, tr, statusLabel } from "./terminal-flow.js";
import { leadIdentity, leadSession, sessionProgress, subSessions } from "./session-groups.js";
import { gallery, portrait, paintPortraits } from "./roundtable-portraits.js";
import { landscape, banner, constellation, globe } from "./roundtable-art.js";
import {
  ATTENTION_REASONS,
  CLASSIC_GROUPS,
  attentionReason,
  buildClassicModel,
  categoryIndex,
} from "./board-classic-model.js";
import { CONFIG_KEYS, createSceneConfig } from "./board-scene-config.js";

const GROUP_LABEL = { queued: "boardColQueued", running: "boardColRunning", attention: "classicAttention" };
const REASON_LABEL = { decision: "boardColDecision", review: "boardColReview", failed: "boardColFailed" };
const SUPPORT = {
  agents: { label: "rtRoster", tab: "agents" },
  resources: { label: "classicResources", tab: "resources" },
  rules: { label: "rtRules", tab: "resources" },
  mcp: { label: "rtMcp", tab: "mcp" },
};

const reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
const pad2 = (n) => String(n).padStart(2, "0");

const EMBLEM = `<svg class="rt-emblem" viewBox="0 0 100 100" aria-hidden="true">
  <circle cx="50" cy="50" r="46" fill="none" stroke="currentColor" stroke-opacity=".7"/>
  <circle cx="50" cy="50" r="38" fill="none" stroke="currentColor" stroke-opacity=".35" stroke-dasharray="1 5"/>
  <path d="M50 10 L78 50 50 90 22 50Z" fill="currentColor" fill-opacity=".08" stroke="currentColor"/>
  <path d="M50 26 L66 50 50 74 34 50Z M50 10 V90 M22 50 H78" fill="none" stroke="currentColor" stroke-opacity=".55"/>
</svg>`;

export function createRoundtableBoard(api) {
  let active = false,
    root,
    closing,
    projectOptions = "",
    model = buildClassicModel([]);
  let selected = "",
    paused = reducedMotion(),
    all = [],
    current,
    subjects = [],
    page = 0;
  const dom = {};
  const config = createSceneConfig({
    getState: () => api.getState(),
    getCards: () => api.getCards(),
    getProject: () => api.getProject(),
    getPublishCwd: () => api.getPublishCwd(),
    projectKey: (value) => api.projectKey(value),
    apiFetch: (...args) => api.apiFetch(...args),
    onUpdate: () => active && api.renderBody(),
  });

  function mount() {
    if (root) return;
    root = document.createElement("section");
    root.className = "rt-terminal";
    root.innerHTML = `
      <div class="st-tools r">
        <select id="rtProject" aria-label="${th("workingDirectory")}"></select>
        <button data-op="support">${th("rtSupportTitle")}</button>
        <button data-op="gallery">${tr("角色立绘", "Portraits")}</button>
        <button class="end" data-op="archive"></button>
        <button data-op="finished" data-scene-key="finished"></button>
        <button data-op="motion"></button>
        <button data-op="new" class="cut" data-scene-key="intake">＋ ${th("newTask")}</button>
      </div>
      <div class="st-stage">
        <canvas class="panorama" aria-hidden="true"></canvas>
        <div class="realm"></div>
        <div class="board"><div class="kicker">QUEST BOARD</div>
          <div class="missions"></div><button class="dispatch" data-op="detail"></button>
        </div>
      </div>
      <div class="foot r"></div>
      <dialog class="rt-subs"></dialog>`;
    api.screen.querySelector(".board-main").before(root);
    const find = (s) => root.querySelector(s);
    dom.stage = find(".st-stage");
    dom.realm = find(".realm");
    dom.project = find("select");
    dom.missions = find(".missions");
    dom.detail = find(".dispatch");
    dom.foot = find(".foot");
    dom.subs = find("dialog");
    dom.project.onchange = () => {
      api.setProject(dom.project.value);
      selected = "";
      api.renderBody();
    };
    root.onclick = (e) => {
      if (!(e.target instanceof Element)) return;
      const btn = e.target.closest("button");
      if (!btn) return;
      const { op, stream, sceneKey } = btn.dataset;
      if (stream && current) {
        dom.subs.close();
        api.openStream(current.groupId, stream);
      } else if (op === "new") openPanel({ type: "dispatch" }, btn, "intake");
      else if (op === "support") openSupport("agents", btn, "support");
      else if (op === "gallery") gallery();
      else if (op === "motion") {
        paused = !paused;
        render();
      } else if (op === "finished") openArchive("done", "", btn, "finished");
      else if (op === "archive")
        openArchive(
          model.groups.attention.length ? "attention" : model.groups.queued.length ? "queued" : "running",
          "",
          btn,
          "archive",
        );
      else if (op === "more") {
        page = (page + 1) % Math.ceil(all.length / 3);
        selected = all[page * 3].groupId;
        render();
      } else if (op === "pick") {
        const id = sceneKey.slice(5);
        if (id === selected) detail(btn);
        else {
          selected = id;
          render();
        }
      } else if (op === "detail") detail(btn);
      else if (op === "enter") api.openWorkbench(current?.groupId);
      else if (op === "subs" || op === "past") {
        dom.subs.dataset.mode = op;
        renderSubs();
        dom.subs.showModal();
      } else if (op === "dismiss") dom.subs.close();
    };
    new ResizeObserver(() => {
      if (active) paint();
    }).observe(dom.stage);
  }

  function detail(origin) {
    if (!current) return;
    if (current.workbenchOnly) api.openWorkbench(current.groupId);
    else openTask(current, origin);
  }
  function deactivate() {
    if (!active) return;
    active = false;
    root.hidden = true;
    dom.subs.close();
    config.reset();
  }
  function fill(node, html) {
    if (node._markup === html) return false;
    node.innerHTML = html;
    node._markup = html;
    return true;
  }
  function progress(card) {
    const s = api.getState(),
      group = s.taskGroups.get(card.groupId) || card;
    const { progress: p, items: steps, done, now } = sessionProgress(s, group, leadSession(s, group));
    const text =
      now?.title ||
      (steps.length && steps.length === done
        ? t("complete")
        : p?.summary || p?.goal || reasonText(card) || statusLabel(card.board.status));
    return { text, steps, ratio: steps.length ? done + " / " + steps.length : "" };
  }
  function identity(card) {
    const s = api.getState();
    return leadIdentity(s, s.taskGroups.get(card.groupId) || card, api.getLeadLabel(card));
  }
  function renderSubs() {
    const past = dom.subs.dataset.mode === "past";
    const list = subjects.filter((r) => !past || r.state === "completed");
    if (
      fill(
        dom.subs,
        "<header><strong>" +
          esc(past ? tr("已回传", "Returned") : t("subagents")) +
          " · " +
          list.length +
          '</strong><button data-op="dismiss" aria-label="' +
          th("close") +
          '">×</button></header>' +
          list
            .map(
              (r) =>
                '<button class="st-sub" data-stream="' +
                esc(r.key) +
                '" title="' +
                esc(r.tip) +
                '">' +
                portrait(r.identity) +
                "<span>" +
                esc(r.identity.name + " · " + r.name) +
                "</span><small>" +
                esc(statusLabel(r.state)) +
                "</small></button>",
            )
            .join(""),
      )
    )
      paintPortraits(dom.subs);
  }
  function paint() {
    const { clientWidth: w, clientHeight: h } = dom.stage;
    if (!w || !h) return;
    if (dom.size !== w + "x" + h) {
      landscape(dom.stage);
      dom.size = w + "x" + h;
    }
    dom.missions.querySelectorAll("canvas").forEach((cv) => {
      const f = cv.parentElement,
        key = f.clientWidth + "x" + f.clientHeight;
      if (f.clientWidth && cv.dataset.size !== key) {
        banner(cv, +cv.dataset.art);
        cv.dataset.size = key;
      }
    });
    if (!current) return;
    const priority = { waiting: 0, running: 1, failed: 2, idle: 3, completed: 4 };
    const spread = subjects
      .filter((r) => r.state !== "completed" && r.state !== "cancelled")
      .sort((a, b) => (priority[a.state] ?? 3) - (priority[b.state] ?? 3))
      .slice(0, 5);
    if (spread.length === 5) spread.unshift(...spread.splice(1, 2));
    const lead = { key: "lead:" + current.groupId, identity: identity(current), tip: api.getCardTitle(current) };
    const signature = JSON.stringify([
      dom.realm.clientWidth,
      dom.realm.clientHeight,
      lead,
      spread.map((r) => [r.key, r.identity, r.tip, r.state]),
    ]);
    if (dom.signature !== signature) {
      dom.signature = signature;
      constellation(dom.realm, lead, spread);
    }
  }
  function render() {
    if (api.screen.hidden) {
      deactivate();
      return;
    }
    mount();
    const becameVisible = !active;
    active = true;
    root.hidden = false;
    model = buildClassicModel(api.getCards(), { project: api.getProject(), projectKey: api.projectKey });
    if (becameVisible || config.currentScope() !== config.scope) config.ensure(becameVisible);
    const state = api.getState();
    renderChrome(state);
    all = [...model.groups.running, ...model.groups.attention, ...model.groups.queued, ...model.idle];
    current = all.find((c) => c.groupId === selected) || all[0];
    selected = current?.groupId || "";
    page = Math.max(0, Math.floor(all.indexOf(current) / 3));
    const id = current?.groupId;
    if (dom.subs.open && dom.group !== id) dom.subs.close();
    dom.group = id;
    subjects = current ? subSessions(state, id, api.agentName).sort((a, b) => b.createdAt - a.createdAt) : [];
    if (dom.subs.open) renderSubs();
    root.classList.toggle("quiet", paused);
    root.querySelector('[data-op="motion"]').textContent = paused ? tr("继续动效", "Play") : tr("暂停动效", "Pause");
    root.querySelector('[data-op="archive"]').textContent =
      tr("待处理 ", "Attention ") +
      model.groups.attention.length +
      " · " +
      tr("排队 ", "Queue ") +
      model.groups.queued.length;
    root.querySelector('[data-op="finished"]').textContent = t("rtFinished", model.done.length);
    const cards = all
      .slice(page * 3, page * 3 + 3)
      .map((card, i) => {
        const p = progress(card),
          on = card === current;
        const name = api.getCardTitle(card),
          lead = identity(card).name;
        return `<button class="mission" data-op="pick" data-scene-key="task:${esc(card.groupId)}" aria-pressed="${on}" title="${esc(name + " · " + p.text)}">
        <span class="banner"><canvas data-art="${i}" aria-hidden="true"></canvas></span>
        ${on ? '<span class="now">NOW</span>' : ""}<span class="n">${["Ⅰ", "Ⅱ", "Ⅲ"][i]}</span>
        <span class="caption"><b>${esc(name)}</b><small>${esc(lead)} · ${esc(p.text)}</small></span>
        <span class="stat">${esc(p.ratio || statusLabel(card.board.status))}</span></button>`;
      })
      .join("");
    fill(
      dom.missions,
      cards +
        (all.length > 3
          ? '<button data-op="more">' +
            (page + 1) +
            " / " +
            Math.ceil(all.length / 3) +
            "　" +
            tr("下一组 →", "Next →") +
            "</button>"
          : ""),
    );
    dom.detail.hidden = !current;
    if (current) {
      const p = progress(current),
        wait = subjects.find((r) => r.state === "waiting"),
        reason = reasonText(current);
      const note = wait?.body || current.board.failReason || current.board.summary || p.text;
      fill(
        dom.detail,
        '<span class="' +
          (wait || reason ? "warn" : "info") +
          '">' +
          esc(reason || (wait ? statusLabel("waiting") : tr("详情", "Details"))) +
          "</span><span>" +
          esc(note.slice(0, 140)) +
          "</span>",
      );
      dom.detail.title = note.slice(0, 500);
      const returned = subjects.filter((r) => r.state === "completed").length;
      fill(
        dom.foot,
        `<button class="track" data-op="detail"><span class="r"><b>STEP</b><span class="step-name">${esc(p.text)}</span><em class="end">${p.ratio}</em></span>
       <span class="meter">${p.steps.map((step) => '<i class="' + (step.status === "completed" ? "ok" : step.status === "blocked" ? "blocked" : step.status === "in_progress" ? "nowstep" : "") + '"></i>').join("")}</span></button>
       <div class="r end"><button data-op="subs">${th("subagents")} <em>${subjects.length}</em></button><button data-op="past">${tr("已回传", "Returned")} <em>${returned}</em></button></div>
       <button data-op="enter" class="cut">${th("openWorkbench")} →</button>`,
      );
    } else {
      dom.signature = "";
      dom.realm.innerHTML = '<div class="st-idle"><canvas></canvas></div>';
      globe(dom.realm.querySelector("canvas"), 158);
      fill(dom.missions, '<button data-op="new" class="cut">＋ ' + th("newTask") + "</button>");
      fill(dom.foot, '<button data-op="enter" class="end">' + th("openWorkbench") + " →</button>");
    }
    paint();
  }

  function renderChrome(state) {
    const paths = new Map();
    for (const project of state.projects || [])
      if (project?.path) paths.set(api.projectKey(project.path), project.path);
    for (const card of api.getCards()) if (card.cwd) paths.set(api.projectKey(card.cwd), card.cwd);
    const current = api.getProject();
    if (current && !paths.has(current)) paths.set(current, current);
    const choices = [...paths].sort(
      ([, a], [, b]) => api.getProjectLabel(a).localeCompare(api.getProjectLabel(b)) || a.localeCompare(b),
    );
    const options =
      `<option value="">${th("boardAllProjects")}</option>` +
      choices
        .map(
          ([key, cwd]) =>
            `<option value="${api.escapeHtml(key)}" title="${api.escapeHtml(cwd)}">${api.escapeHtml(api.getProjectLabel(cwd))}</option>`,
        )
        .join("");
    if (options !== projectOptions) {
      dom.project.innerHTML = options;
      projectOptions = options;
    }
    dom.project.value = current;
    dom.project.title = config.currentScope();
  }
  function reasonText(card) {
    const reason = attentionReason(card);
    if (reason === "decision") return api.getWaitingBadgeInfo(card).text;
    return reason ? t(REASON_LABEL[reason]) : "";
  }

  // ---- Dialogs ---------------------------------------------------------------------------

  function openPanel(panel, origin, originKey) {
    api.openOverlay({ panel, originKey }, origin);
    if (panel.type === "dispatch") api.getDialog().querySelector(".board-brief-input")?.focus();
  }

  function openArchive(tab, reason, origin, originKey) {
    openPanel({ type: "archive", tab, reason, query: "" }, origin, originKey);
  }

  function openSupport(section, origin, originKey, item = "") {
    if (section !== "agents") config.ensure(true);
    openPanel({ type: "support", section, item }, origin, originKey);
  }

  function openTask(card, origin) {
    api.openOverlay(
      { groupId: card.groupId, originGroupId: card.groupId, originKey: `task:${card.groupId}`, tab: "overview" },
      origin,
    );
  }

  function sheet(kind, crumb, aside, main, footer = "") {
    return `<div class="rt-sheet rt-${kind}">
      <header class="rt-sheet-head">
        <span class="rt-crumb"><i aria-hidden="true">◆</i>${crumb}</span>
        <button type="button" class="rt-close" data-board-overlay-ui="close" aria-label="${th("close")}">&times;</button>
      </header>
      <div class="rt-sheet-grid">
        <aside class="rt-aside">${aside}</aside>
        <section class="rt-main">${main}</section>
      </div>
      ${footer}
    </div>`;
  }

  function statusChip(key) {
    const label =
      key === "done"
        ? t("boardColConfirmed")
        : key === "waiting"
          ? t("boardColDecision")
          : key === "delivered"
            ? t("boardColReview")
            : key === "failed"
              ? t("boardColFailed")
              : t(GROUP_LABEL[key] || "boardColQueued");
    return `<span class="rt-chip is-${api.escapeHtml(key)}">${api.escapeHtml(label)}</span>`;
  }

  function formatTime(ms) {
    return ms ? new Date(ms).toLocaleString(getLocale(), { dateStyle: "medium", timeStyle: "short" }) : "";
  }

  // Task dossier: archive sidebar, tabbed content, command area. Actions stay the shared ones.
  function taskMarkup(model, detail, card) {
    const e = api.escapeHtml;
    if (!card) {
      return sheet(
        "dossier",
        "MISSION DOSSIER",
        `${EMBLEM}<p class="rt-aside-note">${th("boardTaskUnavailable")}</p>`,
        `<p class="rt-eyebrow">MISSION BRIEFING</p><h2 id="boardOverlayTitle" tabindex="-1">${e(model.title)}</h2>
         <div class="board-overlay-body"><p role="status">${th("boardTaskUnavailable")}</p></div>`,
      );
    }
    const parts = model.parts;
    const info = card.board;
    const key = model.key;
    const number = api.getCardNumber(card);
    const tab = ["overview", "record", "deliverables"].includes(detail.tab) ? detail.tab : "overview";
    const tabs = [
      ["overview", t("rtTabOverview")],
      ["record", t("rtTabRecord")],
      ["deliverables", t("rtTabDeliverables", parts.deliverableCount)],
    ]
      .map(
        ([id, label]) =>
          `<button type="button" role="tab" class="rt-tab" aria-selected="${tab === id}" data-board-overlay-ui="rt-tab:${id}">${e(label)}</button>`,
      )
      .join("");
    const timeline = [
      [t("rtRecQueued"), info.queuedAt],
      [t("rtRecStarted"), info.startedAt],
      [t("rtRecDelivered"), info.deliveredAt],
      [t("rtRecClosed"), info.closedAt],
    ]
      .filter(([, at]) => at)
      .map(([label, at]) => `<li><span>${e(label)}</span><time>${e(formatTime(at))}</time></li>`)
      .join("");
    const record = `
      <ol class="rt-timeline">${timeline}</ol>
      ${info.rejectCount ? `<p class="rt-note">${th("boardRejectCountBadge", info.rejectCount)}</p>` : ""}
      ${parts.progress || ""}`;
    const content =
      tab === "record"
        ? record
        : tab === "deliverables"
          ? parts.deliverables || `<p class="rt-empty">${th("rtNoDeliverables")}</p>`
          : `${parts.decision}${parts.failure}${parts.brief}${parts.rejectNote}${parts.directory}`;
    const commandTitle =
      {
        queued: "rtCmdQueued",
        running: "rtCmdRunning",
        waiting: "rtCmdWaiting",
        delivered: "rtCmdDelivered",
        failed: "rtCmdFailed",
        done: "rtCmdDone",
      }[key] || "rtCmdRunning";
    const aside = `${EMBLEM}
      <p class="rt-aside-project">${e(api.getProjectLabel(card.cwd))}</p>
      <p class="rt-aside-number">${e(number)}</p>
      <p class="rt-aside-note">${th("rtDossierNote")}</p>
      <dl class="rt-aside-meta"><dt>${th("lead")}</dt><dd>${e(api.getLeadLabel(card))}</dd><dt>${th("rtState")}</dt><dd>${statusChip(key)}</dd></dl>`;
    const main = `
      <div class="rt-dossier-body">
        <div class="rt-dossier-content">
          <p class="rt-eyebrow">MISSION BRIEFING</p>
          <h2 id="boardOverlayTitle" tabindex="-1">${e(model.title)}</h2>
          <div class="rt-meta">${statusChip(key)}<span><small>${th("lead")}</small>${e(api.getLeadLabel(card))}</span><span><small>${th("project")}</small>${e(api.getProjectLabel(card.cwd))}</span></div>
          <div class="rt-tabs" role="tablist">${tabs}</div>
          <div class="board-overlay-body rt-tabpanel" role="tabpanel">${content}</div>
        </div>
        <aside class="rt-command">
          <p class="rt-eyebrow is-gold">MASTER COMMAND</p>
          <h3>${th(commandTitle)}</h3>
          <p class="rt-command-hint">${e(parts.hint || "")}</p>
          ${parts.prompt}
          ${model.error ? `<p role="alert" class="board-publish-error board-overlay-error">${e(model.error)}</p>` : ""}
          <div class="board-card-actions rt-command-actions">${parts.actions}</div>
          <div class="board-card-actions rt-command-nav">${parts.workbench}${parts.back}</div>
        </aside>
      </div>`;
    return sheet("dossier", `MISSION DOSSIER / ${e(number)}`, aside, main);
  }

  function panelView(panel) {
    return `${panel.type}:${panel.type === "archive" ? "" : panel.section || ""}`;
  }

  function renderPanel(detail, dialog) {
    const panel = detail.panel;
    const view = panelView(panel);
    if (dialog.dataset.rtView !== view) {
      api.restorePublisher();
      dialog.dataset.rtView = view;
      dialog.innerHTML = panelShell(panel);
      if (panel.type === "dispatch") api.mountPublisher(dialog.querySelector(".rt-publish-host"));
      const search = dialog.querySelector(".rt-search");
      if (search) {
        search.value = panel.query || "";
        search.addEventListener("input", () => {
          panel.query = search.value;
          updateArchive(panel, dialog);
        });
      }
    }
    if (panel.type === "archive") updateArchive(panel, dialog);
    if (panel.type === "support") updateSupport(panel, dialog);
  }

  function panelShell(panel) {
    if (panel.type === "dispatch") {
      return sheet(
        "dispatch",
        `NEW MISSION / ${th("rtDispatchTitle")}`,
        `${EMBLEM}<h3 class="rt-aside-title">${th("rtDispatchTitle")}</h3><p class="rt-aside-note">${th("rtDispatchNote")}</p>
         <ol class="rt-steps"><li class="is-current">${th("rtStepFill")}</li><li>${th("rtStepQueue")}</li><li>${th("rtStepRun")}</li></ol>`,
        `<p class="rt-eyebrow">MISSION REGISTRATION</p>
         <h2 id="boardOverlayTitle" tabindex="-1">${th("rtDispatch")}</h2>
         <p class="rt-note">${th("classicPublishNote")}</p>
         <div class="board-overlay-body rt-publish-host"></div>
         <div class="rt-destination"><p class="rt-eyebrow">DESTINATION</p><strong>${th("rtDestination")}</strong><span>${th("rtDestinationNote")}</span></div>`,
      );
    }
    if (panel.type === "support") {
      return sheet(
        "support",
        `CHALDEA SUPPORT / ${th("rtSupportTitle")}`,
        `<p class="rt-eyebrow">SUPPORT TERMINAL</p><h3 class="rt-aside-title">${th("rtSupportTitle")}</h3>
         <nav class="rt-support-nav" data-rt-panel="nav"></nav>`,
        `<p class="rt-eyebrow" data-rt-panel="eyebrow"></p>
         <h2 id="boardOverlayTitle" tabindex="-1"><span data-rt-panel="title"></span><small data-rt-panel="count"></small></h2>
         <p class="rt-note" data-rt-panel="note"></p>
         <div class="board-overlay-body rt-support-body" data-rt-panel="body"></div>`,
        `<footer class="rt-sheet-foot"><span data-rt-panel="foot"></span><button type="button" class="rt-btn" data-rt-ui="settings">${th("classicOpenSettings")}</button></footer>`,
      );
    }
    return sheet(
      "archive",
      `MISSION ARCHIVE / ${th("rtArchiveTitle")}`,
      `${EMBLEM}<h3 class="rt-aside-title">${th("rtArchiveTitle")}</h3><p class="rt-aside-note">${th("rtArchiveNote")}</p>
       <div class="rt-aside-total"><span>${th("rtActiveTasks")}</span><strong data-rt-panel="active"></strong><small data-rt-panel="scope"></small></div>`,
      `<p class="rt-eyebrow">MISSION ARCHIVE</p>
       <h2 id="boardOverlayTitle" tabindex="-1"><span data-rt-panel="title"></span><small data-rt-panel="count"></small></h2>
       <div class="rt-archive-bar">
         <div class="rt-tabs" role="tablist" data-rt-panel="tabs"></div>
         <input class="rt-search" type="search" autocomplete="off" placeholder="${th("rtArchiveSearch")}" aria-label="${th("rtArchiveSearch")}" />
       </div>
       <div class="rt-chips" data-rt-panel="chips"></div>
       <div class="rt-table-head" aria-hidden="true"><span>${th("rtColNumber")}</span><span>${th("rtColTask")}</span><span>${th("lead")}</span><span>${th("rtColState")}</span></div>
       <div class="board-overlay-body rt-rows" data-rt-panel="rows"></div>
       <p class="rt-note rt-archive-foot" data-rt-panel="foot"></p>`,
    );
  }

  function rowSearchText(card) {
    return [
      api.getCardTitle(card),
      api.getCardNumber(card),
      card.groupId,
      api.getProjectLabel(card.cwd),
      card.cwd,
      api.getLeadLabel(card),
      reasonText(card),
      card.board.failReason,
    ]
      .filter(Boolean)
      .join(" ")
      .toLocaleLowerCase();
  }

  function setText(dialog, name, text) {
    const node = dialog.querySelector(`[data-rt-panel="${name}"]`);
    if (node && node.textContent !== text) node.textContent = text;
  }

  function setHtml(dialog, name, html) {
    const node = dialog.querySelector(`[data-rt-panel="${name}"]`);
    if (!node || node.dataset.markup === html) return node;
    const focusedUi =
      document.activeElement instanceof HTMLElement && node.contains(document.activeElement)
        ? document.activeElement.dataset.rtUi +
          "|" +
          (document.activeElement.dataset.value || document.activeElement.dataset.boardTask || "")
        : "";
    const scroll = node.scrollTop;
    node.innerHTML = html;
    node.dataset.markup = html;
    node.scrollTop = scroll;
    if (focusedUi) {
      const [ui, value] = focusedUi.split("|");
      const target = [...node.querySelectorAll(`[data-rt-ui="${CSS.escape(ui)}"]`)].find(
        (item) => (item.dataset.value || item.dataset.boardTask || "") === value,
      );
      target?.focus({ preventScroll: true });
    }
    return node;
  }

  function updateArchive(panel, dialog) {
    const e = api.escapeHtml;
    const tabKeys = [...CLASSIC_GROUPS, "done"];
    const tab = tabKeys.includes(panel.tab) ? panel.tab : "queued";
    const cards = tab === "done" ? model.done : model.groups[tab];
    const byReason =
      tab === "attention" && panel.reason ? cards.filter((card) => attentionReason(card) === panel.reason) : cards;
    const query = String(panel.query || "")
      .trim()
      .toLocaleLowerCase();
    const list = query ? byReason.filter((card) => rowSearchText(card).includes(query)) : byReason;
    const label = (key) => (key === "done" ? t("rtFinishedTab") : t(GROUP_LABEL[key]));
    setText(dialog, "title", label(tab));
    setText(dialog, "count", t("classicTaskCount", cards.length));
    setText(dialog, "active", pad2(model.active));
    setText(dialog, "scope", api.getProject() ? api.getProjectLabel(config.currentScope()) : t("boardAllProjects"));
    setHtml(
      dialog,
      "tabs",
      tabKeys
        .map((key) => {
          const n = key === "done" ? model.done.length : model.groups[key].length;
          return `<button type="button" role="tab" class="rt-tab" aria-selected="${key === tab}" data-rt-ui="archive-tab" data-value="${key}">${e(label(key))}<small>${n}</small></button>`;
        })
        .join(""),
    );
    setHtml(
      dialog,
      "chips",
      tab === "attention"
        ? ["", ...ATTENTION_REASONS]
            .map((reason) => {
              const n = reason ? model.reasons[reason] : cards.length;
              return `<button type="button" class="rt-chip-btn" aria-pressed="${(panel.reason || "") === reason}" data-rt-ui="reason" data-value="${reason}">${e(reason ? t(REASON_LABEL[reason]) : t("classicAllReasons"))} ${n}</button>`;
            })
            .join("")
        : "",
    );
    setHtml(
      dialog,
      "rows",
      list.length
        ? list
            .map((card) => {
              const reason = attentionReason(card);
              const state = reason
                ? `<span class="rt-chip is-${reason}">${e(reasonText(card))}</span>`
                : statusChip(tab === "done" ? "done" : tab);
              return `<button type="button" class="rt-row" data-rt-ui="open-task" data-board-task="${e(card.groupId)}">
        <span class="rt-row-id">${e(api.getCardNumber(card))}</span>
        <span class="rt-row-title"><b>${e(api.getCardTitle(card))}</b><small title="${e(card.cwd || "")}">${e(api.getProjectLabel(card.cwd))}</small></span>
        <span class="rt-row-agent">◇ ${e(api.getLeadLabel(card))}</span>
        <span class="rt-row-state">${state}</span></button>`;
            })
            .join("")
        : `<p class="rt-empty">${th(cards.length ? "classicNoMatches" : tab === "done" ? "rtFinishedEmpty" : "boardEmptyColumn")}</p>`,
    );
    setText(dialog, "foot", t("rtShowing", list.length, cards.length));
  }

  function excludedText(reason, item) {
    if (reason === "untrusted") return t("classicWhyUntrusted");
    if (reason === "missingEnv") return t("classicWhyMissingEnv", (item.missingEnv || []).join(", "));
    return t("classicWhyDisabled");
  }

  function itemId(section, item) {
    return section === "agents" ? item.agent : item.id;
  }

  function itemName(section, item) {
    return section === "agents" ? api.agentName(item.agent) || item.label || item.agent : item.name;
  }

  function itemSubtitle(section, item) {
    if (section === "agents") {
      return t(!item.available ? "classicAgentMissing" : item.authReady ? "classicAgentReady" : "classicAgentNoAuth");
    }
    if (section === "mcp") return `${item.source} · ${item.transport}`;
    return item.scope === "project" ? t("project") : t("global");
  }

  function names(list) {
    return (list || []).map((id) => api.agentName(id) || id).join(", ");
  }

  // Configuration details. Never prints env/header values, commands or URLs of MCP servers.
  function itemDetail(section, item, reasons) {
    const e = api.escapeHtml;
    const rows = [];
    if (section === "agents") {
      rows.push([t("rtFieldId"), item.agent], [t("rtFieldHealth"), itemSubtitle(section, item)]);
      if (item.defaultModel) rows.push([t("rtFieldModel"), item.defaultModel]);
      if (item.authHint && !item.authReady) rows.push([t("rtFieldAuth"), item.authHint]);
      rows.push([t("rtFieldKind"), item.builtin ? t("rtBuiltin") : t("rtCustom")]);
    } else if (section === "mcp") {
      rows.push(
        [t("rtFieldSource"), item.source],
        [t("rtFieldTransport"), item.transport],
        [t("rtFieldRoles"), (item.roles || []).join(" / ")],
      );
      if (item.nativeAgents?.length) rows.push([t("rtFieldNative"), names(item.nativeAgents)]);
      if (item.disabledAgents?.length) rows.push([t("rtFieldOffFor"), names(item.disabledAgents)]);
      rows.push([t("rtFieldTrusted"), item.trusted ? t("rtYes") : t("rtNo")]);
      if (item.missingEnv?.length) rows.push([t("rtFieldMissing"), item.missingEnv.join(", ")]);
    } else {
      rows.push(
        [t("rtFieldScope"), itemSubtitle(section, item)],
        [t("rtFieldKind"), section === "rules" ? t("rtRule") : t("rtSkill")],
      );
      if (item.origin) rows.push([t("rtFieldSource"), item.origin]);
      if (item.nativeAgents?.length) rows.push([t("rtFieldNative"), names(item.nativeAgents)]);
      if (item.bridgedAgents?.length) rows.push([t("rtFieldBridged"), names(item.bridgedAgents)]);
      if (item.disabledAgents?.length) rows.push([t("rtFieldOffFor"), names(item.disabledAgents)]);
      if (item.primaryPath) rows.push([t("rtFieldPath"), item.primaryPath]);
    }
    return `<div class="rt-detail">
      <p class="rt-eyebrow">CONFIGURATION</p>
      <h3>${e(itemName(section, item))}</h3>
      ${reasons?.length ? `<p class="rt-why">${e(reasons.map((r) => excludedText(r, item)).join(" · "))}</p>` : ""}
      <dl>${rows.map(([k, v]) => `<dt>${e(k)}</dt><dd>${e(v)}</dd>`).join("")}</dl>
      ${item.description ? `<p class="rt-detail-desc">${e(item.description)}</p>` : ""}
    </div>`;
  }

  function updateSupport(panel, dialog) {
    const e = api.escapeHtml;
    const section = SUPPORT[panel.section] ? panel.section : "agents";
    const counts = config.counts();
    setHtml(
      dialog,
      "nav",
      CONFIG_KEYS.map((key) => {
        const n = counts[key].value === null ? "—" : pad2(counts[key].value);
        return `<button type="button" class="rt-nav-item" aria-current="${key === section}" data-rt-ui="section" data-value="${key}"><span>${e(t(SUPPORT[key].label))}</span><b>${n}</b></button>`;
      }).join(""),
    );
    const { status, error, summary } = config.summarize(section);
    setText(
      dialog,
      "eyebrow",
      { agents: "AGENT ROSTER", resources: "ARCHIVE", rules: "PROTOCOL", mcp: "COMMUNICATION" }[section],
    );
    setText(dialog, "title", t(SUPPORT[section].label));
    setText(dialog, "count", summary ? String(summary.included.length) : "—");
    setText(
      dialog,
      "note",
      t(
        {
          agents: "classicAgentsNote",
          resources: "classicResourcesNote",
          rules: "classicRulesNote",
          mcp: "classicMcpNote",
        }[section],
      ),
    );
    setText(dialog, "foot", section === "agents" ? t("rtScopeHub") : t("classicModuleScopeLine", config.scope || "—"));
    const included = summary?.included || [];
    const excluded = summary?.excluded || [];
    const all = [...included.map((item) => ({ item, reasons: null })), ...excluded];
    const selected = all.find(({ item }) => itemId(section, item) === panel.item) || all[0];
    let state = "";
    if (status === "loading" && !summary) state = `<p class="rt-note" role="status">${th("classicLoading")}</p>`;
    if (status === "error") {
      state = `<div class="rt-error" role="alert"><span>${th("classicLoadFailedDetail", error)}</span><button type="button" class="rt-btn" data-rt-ui="retry">${th("classicRetry")}</button></div>${summary ? `<p class="rt-note">${th("classicStaleNote")}</p>` : ""}`;
    }
    const item = (entry) => {
      const id = itemId(section, entry.item);
      return `<button type="button" class="rt-item${entry.reasons ? " is-excluded" : ""}" aria-current="${selected && itemId(section, selected.item) === id}" data-rt-ui="item" data-value="${e(id)}">
        <span><b>${e(itemName(section, entry.item))}</b><small>${e(entry.reasons ? entry.reasons.map((r) => excludedText(r, entry.item)).join(" · ") : itemSubtitle(section, entry.item))}</small></span><i aria-hidden="true">›</i></button>`;
    };
    const lists = summary
      ? `
      <div class="rt-items">
        ${
          included.length
            ? included
                .map((item) => ({ item, reasons: null }))
                .map(item)
                .join("")
            : `<p class="rt-empty">${th("classicEmptyModule")}</p>`
        }
        ${excluded.length ? `<p class="rt-items-label">${th("classicExcluded", excluded.length)}</p>${excluded.map(item).join("")}` : ""}
      </div>
      ${selected ? itemDetail(section, selected.item, selected.reasons) : `<div class="rt-detail"><p class="rt-empty">${th("classicEmptyModule")}</p></div>`}`
      : "";
    setHtml(dialog, "body", `${state}<div class="rt-support-split">${lists}</div>`);
  }

  function onOverlayClick(event) {
    const detail = api.getOverlay();
    if (!detail) return false;
    const tabControl = event.target.closest('[data-board-overlay-ui^="rt-tab:"]');
    if (tabControl && detail.groupId) {
      detail.tab = tabControl.dataset.boardOverlayUi.slice("rt-tab:".length);
      api.renderOverlay();
      return true;
    }
    const control = event.target.closest("[data-rt-ui]");
    if (!control || !detail.panel) return false;
    const ui = control.dataset.rtUi;
    const value = control.dataset.value ?? "";
    if (ui === "open-task") {
      const id = control.dataset.boardTask;
      if (all.find((card) => card.groupId === id)?.workbenchOnly) {
        api.closeOverlay({ animate: false });
        api.openWorkbench(id);
        return;
      }
      detail.groupId = id;
      detail.tab = "overview";
      api.renderOverlay();
      api.getDialog().querySelector("#boardOverlayTitle")?.focus();
    } else if (ui === "archive-tab") {
      Object.assign(detail.panel, { tab: value, reason: "" });
      api.renderOverlay();
    } else if (ui === "reason") {
      detail.panel.reason = value;
      api.renderOverlay();
    } else if (ui === "section") {
      Object.assign(detail.panel, { section: value, item: "" });
      if (value !== "agents") config.ensure(false);
      api.renderOverlay();
    } else if (ui === "item") {
      detail.panel.item = value;
      api.renderOverlay();
    } else if (ui === "retry") {
      config.ensure(true);
      api.renderOverlay();
    } else if (ui === "settings") {
      const tab = SUPPORT[detail.panel.section]?.tab || "agents";
      api.closeOverlay();
      api.openSettings(tab);
    }
    return true;
  }

  // ---- Dialog motion and focus return ----------------------------------------------------

  function animateOpen(dialog, origin) {
    if (reducedMotion() || !origin?.getBoundingClientRect) return;
    const from = origin.getBoundingClientRect();
    const to = dialog.getBoundingClientRect();
    dialog.animate(
      [
        {
          transform: `translate(${from.left + from.width / 2 - (to.left + to.width / 2)}px, ${from.top + from.height / 2 - (to.top + to.height / 2)}px) scale(.08)`,
          opacity: 0,
        },
        { transform: "none", opacity: 1 },
      ],
      { duration: 330, easing: "cubic-bezier(.16,1,.3,1)" },
    );
  }

  function cancelClosing() {
    closing?.cancel();
    closing = null;
  }

  function focusTarget(detail) {
    if (!root || root.hidden) return null;
    const find = (key) => key && root.querySelector(`[data-scene-key="${CSS.escape(key)}"]`);
    const preferred = find(detail.focusKey);
    if (preferred) return preferred;
    if (detail.origin?.isConnected && root.contains(detail.origin)) return detail.origin;
    const id = detail.groupId || detail.originGroupId;
    const task = id && find(`task:${id}`);
    if (task) return task;
    const key = id && categoryIndex(model).get(id);
    return (
      find(detail.originKey) ||
      (key === "done" ? find("finished") : key && (find(`more:${key}`) || find(`zone:${key}`))) ||
      dom.stage
    );
  }

  async function closeOverlay(dialog, detail, animate) {
    const target = focusTarget(detail);
    if (animate && target && !reducedMotion() && dialog.open) {
      const from = dialog.getBoundingClientRect();
      const to = target.getBoundingClientRect();
      const anim = dialog.animate(
        [
          { transform: "none", opacity: 1 },
          {
            transform: `translate(${to.left + to.width / 2 - (from.left + from.width / 2)}px, ${to.top + to.height / 2 - (from.top + from.height / 2)}px) scale(.08)`,
            opacity: 0,
          },
        ],
        { duration: 240, easing: "ease-in", fill: "forwards" },
      );
      closing = anim;
      // A hidden or throttled page may not advance frames; never leave the dialog open.
      const guard = setTimeout(() => anim.playState === "running" && anim.finish(), 450);
      try {
        await anim.finished;
      } catch {
        return; // reopened while collapsing
      } finally {
        clearTimeout(guard);
      }
      if (closing !== anim) return;
      closing = null;
      dialog.close();
      anim.cancel();
    } else {
      dialog.close();
    }
    delete dialog.dataset.rtView;
    if (target === dom.stage) dom.stage.tabIndex = -1;
    target?.focus({ preventScroll: true });
  }

  // ---- Publishing ------------------------------------------------------------------------

  function onPublished(ids) {
    selected = ids[0] || "";
    api.renderBody();

    const detail = api.getOverlay();
    if (detail?.panel?.type === "dispatch") {
      detail.focusKey = selected ? `task:${selected}` : "";
      api.closeOverlay({ animate: true });
    }
  }

  return {
    render,
    deactivate,
    renderPanel,
    taskMarkup,
    onOverlayClick,
    animateOpen,
    cancelClosing,
    closeOverlay,
    onPublished,
    onConfigChanged() {
      if (active) config.ensure(true);
    },
    debug: () => ({ model, selected, scope: config.scope }),
  };
}
