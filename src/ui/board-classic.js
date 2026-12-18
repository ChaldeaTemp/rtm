import { activity, esc, statusLabel, tr } from "./terminal-flow.js";
import { getLocale,t,th } from "./i18n.js";
import { ATTENTION_REASONS,attentionReason,buildClassicModel,summarizeAgents,summarizeMcp,summarizeResources } from "./board-classic-model.js";
import { paintLoom } from "./loom.js";

const GROUP_LABEL = { queued: "boardColQueued", running: "boardColRunning", attention: "classicAttention" };
const REASON_LABEL = { decision: "boardColDecision", review: "boardColReview", failed: "boardColFailed" };
const MODULES = {
  agents: { title: "classicAgentsTitle", note: "classicAgentsNote", tab: "agents", name: "classicCpuName" },
  resources: { title: "classicResourcesTitle", note: "classicResourcesNote", tab: "resources", name: "classicResources" },
  rules: { title: "classicRulesTitle", note: "classicRulesNote", tab: "resources", name: "classicRules" },
  mcp: { title: "classicMcpTitle", note: "classicMcpNote", tab: "mcp", name: "classicMcpTitle" },
};

const reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
const pad2 = (n) => String(n).padStart(2, "0");
export function createClassicBoard(api) {
  const dom={},config={scope:"",seq:0,entries:new Map()};
  let closing,root,model,projectOptions="",active=false,focused="",raf=0,last=0,lanes=[],paused=false,elapsed=0;
  const panel=(kind,label,count)=>`<section class="loom-box ${kind}"><button type="button" class="loom-label" data-cb-command="${kind}">[ ${label} · ${count} ]</button><div class="loom-stack"></div></section>`;
  function mount(){
    if(root)return;
    root=document.createElement("div");
    root.className="cb-root loom";
    root.innerHTML=`<nav class="loom-nav">
      <select id="cbProject"></select><div class="loom-config"></div>
      <div class="loom-quick"></div>
      <button data-cb-command="finished"></button>
      <button data-cb-command="pause"></button>
      <div class="loom-modes"><button data-cb-command="all"></button><button data-cb-command="focus"></button></div>
      <button class="loom-new" data-cb-command="publish"></button></nav>
      <section class="loom-box loom-live"><span class="loom-label"></span><span class="loom-count"></span><div class="loom-tracks"></div></section>
      <div class="loom-lists">${panel("attention","",0)}${panel("queued","",0)}</div>`;
    api.screen.querySelector(".board-main").before(root);
    dom.project=root.querySelector("select");
    dom.tracks=root.querySelector(".loom-tracks");
    dom.tracks.onscroll=requestPaint;
    dom.tracks.addEventListener("transitionend",requestPaint);
    new ResizeObserver(requestPaint).observe(dom.tracks);
    dom.project.onchange=()=>{api.setProject(dom.project.value);focused="";api.renderBody()};
    function dismissStreams(){
      root.querySelectorAll(".loom-children:not([hidden])").forEach(el=>el.hidden=true);
      root.querySelectorAll('[data-cb-command=streams][aria-expanded=true]').forEach(el=>el.setAttribute("aria-expanded","false"));
    }
    document.addEventListener("pointerdown",e=>{
      if(active&&!e.target.closest(".loom-children,[data-cb-command=streams]"))dismissStreams();
    });
    document.addEventListener("keydown",e=>{
      if(active&&e.key==="Escape"&&root.querySelector(".loom-children:not([hidden])")){
        e.preventDefault();dismissStreams();
      }
    },true);
    root.onclick=e=>{
      const origin=e.target.closest("button");
      if(!origin)return;
      const key=origin.dataset.cbCommand,id=origin.closest("[data-track]")?.dataset.track||origin.dataset.task;
      if(key==="streams"){
        const list=origin.closest(".loom-track").querySelector(".loom-children");
        const show=list.hidden;
        dismissStreams();
        list.hidden=!show;
        origin.setAttribute("aria-expanded",String(show));
        return;
      }
      if(key==="open"){api.openWorkbench(id);return}
      if(key==="detail"){api.openOverlay({groupId:id,originGroupId:id},origin);return}
      if(key==="publish"||key==="finished"){openPanel({type:key,query:""},origin);return}
      if(key==="attention"||key==="queued"){openPanel({type:"group",key,query:""},origin);return}
      if(Object.hasOwn(MODULES,key)){openModule(key,origin);return}
      if(key==="pause")paused=!paused;
      if(key==="all")focused="";
      if(key==="focus")focused=focused||lanes.find(l=>!l.idle&&!l.warning)?.id||lanes[0]?.id||"";
      if(key==="toggle")focused=focused===id?"":id;
      render();
      if(focused)root.querySelector(".is-focus")?.scrollIntoView({block:"nearest",behavior:reducedMotion()?"instant":"smooth"});
    };
  }
  function deactivate(){
    active=false;
    if(root)root.hidden=true;
    cancelAnimationFrame(raf);raf=0;last=0;
    config.controller?.abort();config.seq++;config.scope="";
  }
  function paint(now){
    raf=0;
    if(!active||api.screen.hidden)return;
    const still=paused||reducedMotion()||lanes.every(item=>item.idle);
    if(!still)elapsed+=Math.min(60,now-(last||now))/1000;
    last=now;
    const bounds=dom.tracks.getBoundingClientRect();
    for(const item of lanes){
      item.still=still;
      const rect=item.canvas.getBoundingClientRect();
      if(rect.bottom>bounds.top && rect.top<bounds.bottom)paintLoom(item,elapsed);
    }
    if(!still&&lanes.length)raf=requestAnimationFrame(paint);
  }
  function requestPaint(){if(active&&!raf)raf=requestAnimationFrame(paint)}
  function fill(node,html){
    if(node._markup!==html){node.innerHTML=html;node._markup=html}
  }
  function render(){
    mount();
    if(api.screen.hidden){deactivate();return}
    active=true;root.hidden=false;
    const state=api.getState();
    model=buildClassicModel(api.getCards(),{project:api.getProject(),projectKey:api.projectKey});
    renderToolbar(state);
    if(currentScope()!==config.scope)ensureConfig();
    const counts=moduleCounts(state);
    fill(root.querySelector(".loom-config"),Object.entries(counts).map(([key,a])=>
      `<button data-cb-command="${key}">${key==="agents"?"Agent":key==="mcp"?"MCP":t(key==="rules"?"rules":"skillIndex")} ${a.text}</button>`).join(""));
    const waiting=model.groups.attention.filter(c=>c.board.status==="running"&&!c.board.interrupted&&!c.board.stalled);
    const live=[...model.groups.running,...waiting].sort((a,b)=>a.board.queuedAt-b.board.queuedAt);
    const shown=[...live,...model.idle];
    if(!shown.some(c=>c.groupId===focused))focused="";
    root.classList.toggle("loom-focused",!!focused);
    fill(root.querySelector(".loom-quick"),focused?["attention","queued"].filter(k=>model.groups[k].length)
      .map(k=>`<button data-cb-command="${k}">${esc(t(GROUP_LABEL[k]))} ${model.groups[k].length}</button>`).join(""):"");
    const label=(cmd,str)=>{const el=root.querySelector('[data-cb-command="'+cmd+'"]');el.textContent=str;return el};
    label("finished",t("classicDone")+" "+model.done.length);
    label("publish","+ "+t("newTask"));
    label("pause",paused?tr("继续动效","Play"):tr("暂停动效","Pause")).disabled=reducedMotion();
    label("all",tr("总览","Overview")).ariaPressed=String(!focused);
    label("focus",tr("聚焦","Focus")).ariaPressed=String(!!focused);
    root.querySelector(".loom-live .loom-label").textContent=tr("[ 任务调度 ]","[ Tasks ]");
    for(const key of ["attention","queued"]){
      const list=model.groups[key];
      root.querySelector("."+key+" .loom-label").textContent="[ "+t(GROUP_LABEL[key])+" · "+pad2(list.length)+" ]";
      fill(root.querySelector("."+key+" .loom-stack"),list.map((card,i)=>
        `<button class="loom-list-row" data-cb-command="detail" data-task="${esc(card.groupId)}">
        <span class="${attentionReason(card)||""}">${esc(key==="queued"?pad2(i+1):reasonText(card))}</span>
        <strong>${esc(api.getCardTitle(card))}</strong><small>${esc(key==="queued"?api.getLeadLabel(card):api.getCardNumber(card))}</small></button>`).join("")||'<small>—</small>');
    }
    const old=new Map(lanes.map(l=>[l.id,l]));
    let children=0;
    const track=dom.tracks;
    track.classList.toggle("has-focus",!!focused);
    if(shown.length)track.querySelector(".loom-empty")?.remove();
    lanes=shown.map((card,i)=>{
      const idle=card.board.status==="idle";
      const id=card.groupId,focus=focused===id;
      const rows=activity(card).rows;
      const main=rows.shift();
      for(const row of rows){
        const sess=state.sessions.get(row.sessionKey);
        if(sess?.status==="busy"||sess?.status==="starting")row.status="running";
        if(sess?.status==="error")row.status="failed";
        if([...state.pendingPermissions.values(),...state.pendingQuestions.values()].some(p=>p.sessionKey===row.sessionKey))row.status="waiting";
        row.text=sess?.lastTool||sess?.label||row.text||row.name;
      }
      children+=rows.length;
      let item=old.get(id);
      if(!item){
        const el=document.createElement("article");
        el.className="loom-track";el.dataset.track=id;
        el.innerHTML='<button data-cb-command="open"></button><button class="loom-art" data-cb-command="toggle"><canvas></canvas></button><div class="loom-output"><button data-cb-command="detail"></button><button data-cb-command="streams" hidden aria-expanded="false"></button></div><div class="loom-children" hidden></div>';
        item={id,el,canvas:el.querySelector("canvas")};
      }
      old.delete(id);
      const {el}=item;
      const [lead,art,output,extra]=el.children;
      const [end,streams]=output.children;
      el.classList.toggle("is-focus",focus);
      if(track.children[i]!==el)track.insertBefore(el,track.children[i]||null);
      const done=rows.filter(r=>r.status==="completed").length;
      const warning=card.waiting||rows.some(r=>r.status==="waiting");
      const summary=idle?tr("可继续","Ready to resume"):warning?reasonText(card)||tr("待确认","Waiting"):rows.some(r=>r.status==="running")?tr("并行执行","Running"):
        !card.workbenchOnly&&done&&done===rows.length?tr("汇总中","Collecting"):t("inProgress");
      const title=api.getCardTitle(card);
      lead.title=t("openWorkbench")+" · "+title;
      fill(lead,`<small>${esc(api.getCardNumber(card))}</small><strong>${esc(title)}</strong><span>● ${esc(api.getLeadLabel(card))}</span>`);
      art.title=focus?tr("返回总览","Overview"):tr("聚焦","Focus");
      art.setAttribute("aria-label",title+" · "+art.title);
      end.classList.toggle("waiting",!!warning);
      const returned=tr("已回传 ","Returned ")+done+" / "+rows.length;
      fill(end,`<strong>${esc(summary)}</strong>`+(focus&&rows.length?"":`<small>${rows.length?returned:tr("主会话","Lead")}</small>`));
      streams.hidden=!focus||!rows.length;
      fill(streams,`<span>${tr("已回传 ","Returned ")}</span>${done} / ${rows.length} ▾`);
      streams.title=tr("查看全部子会话","All child sessions");
      if(streams.hidden){extra.hidden=true;streams.setAttribute("aria-expanded","false")}
      // Focus uses the available line slots for live work, not older completed turns.
      const priority={running:0,waiting:1,queued:2,failed:3,cancelled:4,idle:5,completed:6};
      const ordered=focus?[...rows].sort((a,b)=>(priority[a.status]??4)-(priority[b.status]??4)):rows;
      const current=ordered.filter(row=>["running","waiting","queued"].includes(row.status));
      const leadOnly=!rows.length || (!current.length && (focus||card.workbenchOnly&&!idle));
      if(leadOnly) main.text=idle?summary:state.sessions.get(main.sessionKey)?.lastTool||summary;
      if(focus&&done>0&&(!item.focus||done>item.returned))item.foldAt=elapsed;
      Object.assign(item,{focus,idle,compact:!!focused&&!focus,rows:leadOnly?[main]:focus?current:rows,
        returned:done,warning,mainOnly:leadOnly});
      fill(extra,focus?ordered.map(row=>{
        const rec=state.sessions.get(row.sessionKey);
        const label=rec?.label||rec?.name||row.name;
        return `<button data-stream="${esc(row.key)}"><b>${esc(row.name)} · ${esc(label)}</b><span>${esc(statusLabel(row.status))}</span><small>${esc(rec?.lastTool||row.text)}</small></button>`;
      }).join(""):"");
      extra.onclick=e=>{
        const key=e.target.closest("button")?.dataset.stream;
        if(key){extra.hidden=true;streams.setAttribute("aria-expanded","false");api.openWorkbench(id);window.HUB_APP.selectGroup(id,key)}
      };
      return item;
    });
    for(const item of old.values())item.el.remove();
    if(!lanes.length)fill(track,`<div class="loom-empty"><button data-cb-command="publish">＋ ${t("newTask")}</button><span>${state.boardLoaded?tr("暂无运行中的任务","No running tasks"):t("classicStatusWaiting")}</span></div>`);
    else track._markup=null;
    root.querySelector(".loom-count").textContent=shown.length+tr(" 个主会话   /   "," leads   /   ")+children+tr(" 个子会话"," delegates");
    requestPaint();
  }

  function renderToolbar(state, loaded) {
    const cards = api.getCards();
    const paths = new Map();
    for (const project of state.projects || []) if (project?.path) paths.set(api.projectKey(project.path), project.path);
    for (const card of cards) if (card.cwd) paths.set(api.projectKey(card.cwd), card.cwd);
    const current = api.getProject();
    if (current && !paths.has(current)) paths.set(current, current);
    const choices = [...paths].sort(([, a], [, b]) => api.getProjectLabel(a).localeCompare(api.getProjectLabel(b)) || a.localeCompare(b));
    const options = `<option value="">${th("boardAllProjects")}</option>` +
      choices.map(([key, cwd]) => `<option value="${api.escapeHtml(key)}" title="${api.escapeHtml(cwd)}">${api.escapeHtml(api.getProjectLabel(cwd))}</option>`).join("");
    if (options !== projectOptions) {
      dom.project.innerHTML = options;
      projectOptions = options;
    }
    dom.project.value = current;
    dom.project.title=currentScope()||t("workingDirectory");
  }

  function reasonText(card) {
    const reason = attentionReason(card);
    if (reason === "decision") return api.getWaitingBadgeInfo(card).text;
    return reason ? t(REASON_LABEL[reason]) : "";
  }

  function currentScope() {
    const project = api.getProject();
    if (project) {
      const state = api.getState();
      const fromCards = api.getCards().find((card) => card.cwd && api.projectKey(card.cwd) === project)?.cwd;
      const fromProjects = (state.projects || []).find((item) => item?.path && api.projectKey(item.path) === project)?.path;
      return fromCards || fromProjects || project;
    }
    return String(api.getPublishCwd() || api.getState().baseCwd || "").trim();
  }

  async function fetchJson(url, signal) {
    const res = await api.apiFetch(url, { signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.ok !== true) throw new Error(data?.error || `HTTP ${res.status}`);
    return data;
  }

  function ensureConfig(force = false) {
    const scope = currentScope();
    if (!scope) return;
    if (!force && scope === config.scope) return;
    config.controller?.abort();
    const controller = new AbortController();
    const seq = ++config.seq;
    config.scope = scope;
    config.controller = controller;
    let entry = config.entries.get(scope);
    if (!entry) {
      entry = { resources: { status: "loading", data: null, error: "" }, mcp: { status: "loading", data: null, error: "" } };
      config.entries.set(scope, entry);
    } else {
      for (const part of [entry.resources, entry.mcp]) part.status = "loading";
    }
    const query = `?cwd=${encodeURIComponent(scope)}`;
    const load = (part, url, pick) => fetchJson(url, controller.signal).then((data) => {
      if (seq !== config.seq) return;
      Object.assign(part, { status: "ok", data: pick(data), error: "" });
    }, (err) => {
      if (seq !== config.seq) return;
      Object.assign(part, { status: "error", error: err?.message || String(err) });
    });
    void Promise.all([
      load(entry.resources, `/api/resources${query}`, (data) => (Array.isArray(data.resources) ? data.resources : [])),
      load(entry.mcp, `/api/mcp${query}`, (data) => (Array.isArray(data.servers) ? data.servers : [])),
    ]).then(() => {
      if (seq === config.seq && active) api.renderBody();
    });
  }

  function configPart(key) {
    const entry = config.entries.get(config.scope);
    return key === "mcp" ? entry?.mcp : entry?.resources;
  }

  function summarize(key, state) {
    if (key === "agents") {
      const agents = Array.isArray(state.agents) ? state.agents : [];
      return { status: agents.length ? "ok" : "loading", error: "", summary: agents.length ? summarizeAgents(agents) : null };
    }
    const part = configPart(key);
    if (!part) return { status: "loading", error: "", summary: null };
    const summary = part.data
      ? key === "mcp" ? summarizeMcp(part.data) : summarizeResources(part.data, key === "rules" ? "rule" : "skill")
      : null;
    return { status: part.status, error: part.error, summary };
  }

  function moduleCounts(state) {
    const out = {};
    for (const key of Object.keys(MODULES)) {
      const { status, summary } = summarize(key, state);
      const value = summary ? summary.included.length : null;
      // Unknown or failed counts never show as 0.
      const shown = status === "ok" ? "ok" : summary ? (status === "error" ? "stale" : "ok") : status;
      out[key] = { value, text: value === null ? "--" : pad2(value), state: shown };
    }
    return out;
  }

  // ---- Panels inside the shared board dialog ----------------------------------------------

  function openPanel(panel, origin, originKey) {

    api.openOverlay({ panel, originKey }, origin);
    if (panel.type === "publish") {
      api.getDialog().querySelector(".board-brief-input")?.focus();
    }
  }

  function openModule(key, origin) {
    if (key !== "agents") ensureConfig(true);
    openPanel({ type: "module", key }, origin, `module:${key}`);
  }

  function panelView(panel) {
    return `${panel.type}:${panel.key || ""}`;
  }

  function header(crumb, title, count) {
    return `
      <header class="board-overlay-header">
        <button type="button" class="board-overlay-close" data-board-overlay-ui="close" aria-label="${th("close")}">&times;</button>
        <div class="board-overlay-meta cb-crumb">${api.escapeHtml(crumb)}</div>
        <h2 id="boardOverlayTitle" tabindex="-1">${api.escapeHtml(title)}<span class="cb-title-count" data-cb-panel="count">${api.escapeHtml(count)}</span></h2>
      </header>`;
  }

  function renderPanel(detail, dialog) {
    const panel = detail.panel;
    const view = panelView(panel);
    if (dialog.dataset.classicView !== view) {
      api.restorePublisher();
      dialog.dataset.classicView = view;
      dialog.dataset.cbMarkup = "";
      dialog.innerHTML = panelShell(panel);
      if (panel.type === "publish") api.mountPublisher(dialog.querySelector(".cb-publish-host"));
      const search = dialog.querySelector(".cb-search");
      if (search) {
        search.value = panel.query || "";
        search.addEventListener("input", () => {
          panel.query = search.value;
          updateList(panel, dialog);
        });
      }
    }
    if (panel.type === "group" || panel.type === "finished") updateList(panel, dialog);
    if (panel.type === "module") updateModule(panel, dialog);
  }

  function panelShell(panel) {
    if (panel.type === "publish") {
      return `${header(`${t("classicIntake")} / ${t("boardColQueued")}`, t("classicPublishTitle"), "")}
        <div class="board-overlay-body"><p class="cb-note">${th("classicPublishNote")}</p><div class="cb-publish-host"></div></div>`;
    }
    if (panel.type === "module") {
      const info = MODULES[panel.key];
      return `${header(`${t("classicCpuName")} / ${panel.key === "agents" ? t("classicCpuCaption") : panel.key === "mcp" ? "MCP" : t(info.name)}`, t(info.title), "")}
        <div class="board-overlay-body" data-cb-panel="module"></div>
        <footer class="board-overlay-footer"><span></span><div class="board-card-actions">
          <button type="button" class="board-card-btn" data-classic-ui="settings" data-tab="${info.tab}">${th("classicOpenSettings")}</button>
        </div></footer>`;
    }
    const finished = panel.type === "finished";
    const crumb = finished ? t("classicFinishedTitle") : t(GROUP_LABEL[panel.key]);
    const chips = panel.key === "attention"
      ? `<div class="cb-chips" role="group">${["", ...ATTENTION_REASONS].map((reason) =>
        `<button type="button" class="cb-chip" data-classic-ui="reason" data-reason="${reason}"></button>`).join("")}</div>`
      : "";
    return `${header(crumb, finished ? t("classicFinishedTitle") : t(GROUP_LABEL[panel.key]), "")}
      <div class="board-overlay-body cb-list-body">
        <p class="cb-note">${th(finished ? "classicFinishedNote" : "classicGroupNote")}</p>
        ${chips}
        <input class="text-input cb-search" type="search" autocomplete="off" placeholder="${th("classicSearch")}" aria-label="${th("classicSearch")}" />
        <div class="cb-rows" data-cb-panel="rows"></div>
      </div>`;
  }

  function rowSearchText(card) {
    return [api.getCardTitle(card), api.getCardNumber(card), card.groupId, api.getProjectLabel(card.cwd), card.cwd, reasonText(card), card.board.failReason]
      .filter(Boolean).join(" ").toLocaleLowerCase();
  }

  function updateList(panel, dialog) {
    const cards = panel.type === "finished" ? model.done : model.groups[panel.key] || [];
    const byReason = panel.reason ? cards.filter((card) => attentionReason(card) === panel.reason) : cards;
    const query = String(panel.query || "").trim().toLocaleLowerCase();
    const list = query ? byReason.filter((card) => rowSearchText(card).includes(query)) : byReason;
    const count = dialog.querySelector('[data-cb-panel="count"]');
    if (count) count.textContent = t("classicTaskCount", cards.length);
    for (const chip of dialog.querySelectorAll('[data-classic-ui="reason"]')) {
      const reason = chip.dataset.reason;
      const n = reason ? model.reasons[reason] : cards.length;
      chip.textContent = `${reason ? t(REASON_LABEL[reason]) : t("classicAllReasons")} ${n}`;
      chip.setAttribute("aria-pressed", String((panel.reason || "") === reason));
    }
    const rows = dialog.querySelector('[data-cb-panel="rows"]');
    const markup = list.length ? list.map((card) => {
      const reason = attentionReason(card);
      const tag = reason ? `<span class="cb-tag is-${reason}">${api.escapeHtml(reasonText(card))}</span>` : "";
      return `<button type="button" class="cb-row" data-classic-ui="open-task" data-board-task="${api.escapeHtml(card.groupId)}">
        <span class="cb-row-id">${api.escapeHtml(api.getCardNumber(card))}</span>
        <span class="cb-row-title">${api.escapeHtml(api.getCardTitle(card))}</span>
        <span class="cb-row-project" title="${api.escapeHtml(card.cwd || "")}">${api.escapeHtml(api.getProjectLabel(card.cwd))}</span>
        ${tag}<span class="cb-row-arrow" aria-hidden="true">↗</span></button>`;
    }).join("") : `<p class="cb-empty">${th(cards.length ? "classicNoMatches" : panel.type === "finished" ? "classicFinishedEmpty" : "boardEmptyColumn")}</p>`;
    if (rows.dataset.markup === markup) return;
    const focused = rows.contains(document.activeElement) ? document.activeElement.dataset.boardTask : "";
    const scroll = rows.scrollTop;
    rows.innerHTML = markup;
    rows.dataset.markup = markup;
    rows.scrollTop = scroll;
    if (focused) rows.querySelector(`[data-board-task="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  function excludedReasonText(reason, item) {
    if (reason === "untrusted") return t("classicWhyUntrusted");
    if (reason === "missingEnv") return t("classicWhyMissingEnv", (item.missingEnv || []).join(", "));
    return t("classicWhyDisabled");
  }

  function itemLine(key, item) {
    const e = api.escapeHtml;
    if (key === "agents") {
      const status = !item.available ? t("classicAgentMissing") : item.authReady ? t("classicAgentReady") : t("classicAgentNoAuth");
      return `<span class="cb-item-name">${e(item.label || item.agent)}</span><span class="cb-item-id">${e(item.agent)}</span>
        <span class="cb-item-detail${item.available && item.authReady ? "" : " is-warn"}">${e(status)}</span>`;
    }
    if (key === "mcp") {
      const details = [item.source, item.transport, t("classicMcpRoles", (item.roles || []).join(" / "))];
      if (item.disabledAgents?.length) details.push(t("classicMcpOffFor", item.disabledAgents.map((a) => api.agentName(a)).join(", ")));
      if (item.nativeAgents?.length) details.push(t("classicMcpNative", item.nativeAgents.map((a) => api.agentName(a)).join(", ")));
      return `<span class="cb-item-name">${e(item.name)}</span><span class="cb-item-detail">${e(details.join(" · "))}</span>`;
    }
    const scope = item.scope === "project" ? t("project") : t("global");
    const off = item.disabledAgents?.length ? ` · ${t("classicMcpOffFor", item.disabledAgents.map((a) => api.agentName(a)).join(", "))}` : "";
    return `<span class="cb-item-name">${e(item.name)}</span><span class="cb-item-detail">${e(`${scope}${off}`)}</span>
      ${item.description ? `<span class="cb-item-desc">${e(item.description)}</span>` : ""}`;
  }

  function updateModule(panel, dialog) {
    const key = panel.key;
    const { status, error, summary } = summarize(key, api.getState());
    const count = dialog.querySelector('[data-cb-panel="count"]');
    if (count) count.textContent = summary ? String(summary.included.length) : "—";
    const scope = key === "agents" ? "" : `<p class="cb-scope">${th("classicModuleScopeLine", config.scope || "—")}</p>`;
    let state = "";
    if (status === "loading") state = `<p class="cb-note" role="status">${th("classicLoading")}</p>`;
    if (status === "error") {
      state = `<div class="cb-error" role="alert"><span>${th("classicLoadFailedDetail", error)}</span>
        <button type="button" class="board-card-btn" data-classic-ui="retry-config">${th("classicRetry")}</button></div>
        ${summary ? `<p class="cb-note">${th("classicStaleNote")}</p>` : ""}`;
    }
    const items = summary ? (summary.included.length
      ? `<ul class="cb-items">${summary.included.map((item) => `<li>${itemLine(key, item)}</li>`).join("")}</ul>`
      : `<p class="cb-empty">${th("classicEmptyModule")}</p>`) : "";
    const excluded = summary?.excluded.length
      ? `<details class="cb-excluded"${panel.excludedOpen ? " open" : ""}><summary>${th("classicExcluded", summary.excluded.length)}</summary>
          <ul class="cb-items">${summary.excluded.map(({ item, reasons }) => `<li>${itemLine(key, item)}
            <span class="cb-item-why">${api.escapeHtml(reasons.map((r) => excludedReasonText(r, item)).join(" · "))}</span></li>`).join("")}</ul></details>`
      : "";
    const markup = `<p class="cb-note">${th(MODULES[key].note)}</p>${scope}${state}${items}${excluded}`;
    const body = dialog.querySelector('[data-cb-panel="module"]');
    if (body.dataset.markup === markup) return;
    const scroll = body.scrollTop;
    const refocus = body.contains(document.activeElement) ? document.activeElement.dataset.classicUi || (document.activeElement.matches("summary") ? "summary" : "") : "";
    body.innerHTML = markup;
    body.dataset.markup = markup;
    body.scrollTop = scroll;
    body.querySelector("details")?.addEventListener("toggle", (event) => { panel.excludedOpen = event.target.open; });
    if (refocus) (body.querySelector(`[data-classic-ui="${refocus}"]`) || body.querySelector(refocus === "summary" ? "summary" : null))?.focus({ preventScroll: true });
  }

  function onOverlayClick(event) {
    const control = event.target.closest("[data-classic-ui]");
    const detail = api.getOverlay();
    if (!control || !detail?.panel) return false;
    const ui = control.dataset.classicUi;
    if (ui === "open-task") {
      detail.groupId = control.dataset.boardTask;
      api.renderOverlay();
      const dialog = api.getDialog();
      dialog.querySelector(".board-overlay-body").scrollTop = 0;
      dialog.querySelector("#boardOverlayTitle")?.focus();
    } else if (ui === "reason") {
      detail.panel.reason = control.dataset.reason;
      api.renderOverlay();
    } else if (ui === "retry-config") {
      ensureConfig(true);
      api.renderOverlay();
    } else if (ui === "settings") {
      api.closeOverlay();
      api.openSettings(control.dataset.tab);
    }
    return true;
  }

  // ---- Dialog open/close motion and focus return -------------------------------------------

  function animateOpen(dialog, origin) {
    if (reducedMotion() || !origin?.getBoundingClientRect) return;
    const from = origin.getBoundingClientRect();
    const to = dialog.getBoundingClientRect();
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    dialog.animate([
      { transform: `translate(${dx}px, ${dy}px) scale(.15)`, opacity: 0.2 },
      { transform: "none", opacity: 1 },
    ], { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" });
  }

  function cancelClosing() {
    closing?.cancel();
    closing = null;
  }

  function focusTarget(detail) {
    if (!root || root.hidden) return null;
    if(detail.origin?.isConnected)return detail.origin;
    return root.querySelector('[data-cb-command="publish"]');
  }
  async function closeOverlay(dialog, detail, animate) {
    const target = focusTarget(detail);
    if (animate && target && !reducedMotion() && dialog.open) {
      const from = dialog.getBoundingClientRect();
      const to = target.getBoundingClientRect();
      const anim = dialog.animate([
        { transform: "none", opacity: 1 },
        { transform: `translate(${to.left + to.width / 2 - (from.left + from.width / 2)}px, ${to.top + to.height / 2 - (from.top + from.height / 2)}px) scale(.15)`, opacity: 0 },
      ], { duration: 190, easing: "ease-in", fill: "forwards" });
      closing = anim;
      // A hidden or throttled page may not advance animation frames; never leave it open.
      const guard = setTimeout(() => anim.playState === "running" && anim.finish(), 400);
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
    delete dialog.dataset.classicView;

    target?.focus({ preventScroll: true });
  }

  // ---- Publishing --------------------------------------------------------------------------

  function onPublished() {
    api.renderBody();
    if(api.getOverlay()?.panel?.type==="publish")api.closeOverlay();
  }
  return {
    render,
    deactivate,
    renderPanel,
    onOverlayClick,
    animateOpen,
    cancelClosing,
    closeOverlay,
    onPublished,
    onConfigChanged() {
      if (active) ensureConfig(true);
    },
    // Exposed for browser checks only.
    debug: () => ({model, focused, scope:config.scope}),
  };
}
