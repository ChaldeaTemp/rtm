import { subSessions } from "./session-groups.js";
import { createSessionRail } from "./session-rail.js";
import { gallery } from "./roundtable-portraits.js";
import {displayTaskTitle,t} from "./i18n.js";
import {project,tr,esc,statusLabel} from "./terminal-flow.js";
import {icon} from "./terminal-icons.js";
import {delegateLabel,editDelegates} from "./delegates.js";

let requests,requestAnchor,returnTo;
const toolNames=()=>({flow:t("workflow"),usage:t("usage"),files:tr("文件与产物","Files and artifacts")});
function toolButtons(){
  return Object.entries(toolNames()).map(([id,title])=>control(id,
    icon({flow:"sitemap",usage:"chart-bar",files:"book"}[id])+"<span>"+esc(title)+"</span>",title)).join("");
}
// Keep a single instance of each tool so draft edits, event handlers and scroll containers survive.
function hideTool(){
  if(!returnTo)return;
  const {marker,view,hidden}=returnTo;
  returnTo=null;
  window.HUB_PANELS?.closeWorkflowPopover?.();
  marker.replaceWith(view);
  view.hidden=hidden;
  panel.hidden=true;
  head.querySelector("[data-desk="+panel.dataset.tool+"]").setAttribute("aria-expanded","false");
}
function openTool(id){
  if(!active()||!panel||els.workbench.hidden||!ops.getActiveGroup())return false;
  close();
  const view=id==="flow"?els.workflowView:id==="usage"?els.telemetryView:els.workbench.querySelector(".inspector");
  const marker=document.createComment("classic tool");
  view.before(marker);
  returnTo={marker,view,hidden:view.hidden};
  panel.dataset.tool=id;
  panel.setAttribute("aria-label",toolNames()[id]);
  const title=panel.querySelector("header strong");
  title.textContent=toolNames()[id];
  if(id==="files"){
    title.textContent="";
    for(const [name,body] of [["files",els.inspFiles],["artifacts",els.inspArtifacts]]){
      const jump=document.createElement("button");
      jump.type="button";
      jump.textContent=t(name)+" ↓";
      jump.onclick=()=>{
        const section=body.closest("details");
        section.open=true;
        section.scrollIntoView({block:"start"});
      };
      title.append(jump);
    }
  }
  panel.classList.remove("expanded");
  panel.querySelector("[data-desk=expand]").setAttribute("aria-pressed","false");
  head.querySelector("[data-desk="+id+"]").setAttribute("aria-expanded","true");
  panel.append(view);
  panel.hidden=view.hidden=false;
  if(id==="flow")document.querySelector('[data-stage-view="workflow"]')?.classList.remove("has-news");
  app.onStateChange?.();
  panel.querySelector("[data-desk=dismiss]").focus({preventScroll:true});
  return true;
}
let app,s,els,ops,head,rail,menu,watch,panel,pinned=[],lastGroup,subjects=[];
const round=()=>document.body.dataset.skin==="roundtable";
const active=()=>document.body.dataset.skin==="classic"||round();
const control=(id,label,title)=>`<button type="button" data-desk="${id}" title="${esc(title)}" aria-label="${esc(title)}">${label}</button>`;
function replace(el,markup){
  if(el._content===markup)return;
  el.innerHTML=markup;
  el._content=markup;
}
function close(){
  rail?.close();
  if(!menu)return;
  hideTool();
  menu.hidden=true;
  els.workbench.classList.remove("cd-tasks");
}
function sidebar(){
  if(active()){
    if(document.body.dataset.screen!=="workbench")app.setScreenMode("workbench");
    close();els.workbench.classList.add("cd-tasks")
  }
}
function skinChanged(){
  els?.workbench.classList.remove("rt-reading");
  if(!head)return;
  close();
  if(active() && (s.stageView==="workflow" || s.stageView==="telemetry")){
    const id=s.stageView==="workflow"?"flow":"usage";
    app.setStageView("chat");
    openTool(id);
  }
  refresh();
}
function mount(actions){
  app=window.HUB_APP;s=app.STATE;els=app.els;ops=actions;
  function node(name){
    const el=document.createElement("div");el.className="classic-only "+name;return el;
  }
  head=node("cd-head");menu=node("cd-popup");watch=node("cd-watch");
  head.innerHTML=`<button data-desk="back"><img src="/ui/icon-32.png" alt="">RTM</button>
    <button data-desk="tasks"></button><button data-desk="title"></button>
    <div class="cd-approval"></div>
    <div class="cd-tools">${toolButtons()}</div>
    ${control("search",icon("search"),t("search"))}
    ${control("watch",'<svg viewBox="0 0 20 20" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.45"><path d="M2 4h16v12H2zM11 4v12"/></svg>',tr("并排查看","Split view"))}
    ${control("focus",tr("专注","Focus"),tr("切换专注模式","Toggle focus"))}
    ${control("more",icon("dots"),tr("更多","More"))}`;
  requests=document.getElementById("pendingRequestSelect");
  requestAnchor=document.createComment("requests");
  requests.before(requestAnchor);
  const select=els.permSelect.cloneNode(true);select.id="cdPerm";
  select.onchange=()=>{els.permSelect.value=select.value;els.permSelect.dispatchEvent(new Event("change"))};
  head.querySelector(".cd-approval").append(select);
  els.workbench.prepend(head);
  rail=createSessionRail(app,()=>{close();showMenu("all")});
  panel=document.createElement("section");
  panel.className="cd-tool-panel";
  panel.setAttribute("role","region");
  panel.hidden=true;
  panel.innerHTML=`<header class="classic-only"><strong></strong>
    ${control("expand",icon("arrow-up-right"),tr("放大 / 还原","Expand / restore"))}
    ${control("dismiss",icon("x"),t("close"))}</header>`;
  els.workbench.append(watch,menu,panel);
  menu.hidden=watch.hidden=true;
  els.workbench.addEventListener("click",e=>{
    if(!active())return;
    const b=e.target.closest("[data-desk]");
    if(!b)return;
    const g=ops.getActiveGroup(),id=b.dataset.desk;
    if(id==="expand"){
      b.setAttribute("aria-pressed",String(panel.classList.toggle("expanded")));
      return;
    }
    if(id==="dismiss"){
      const from=panel.dataset.tool;
      close();head.querySelector("[data-desk="+from+"]").focus();return;
    }
    if(Object.hasOwn(toolNames(),id)){
      if(!panel.hidden&&panel.dataset.tool===id)close();
      else openTool(id);
      return;
    }
    const toggle=!menu.hidden&&menu.dataset.menu===id;
    close();
    if(id==="back")app.setScreenMode("board");
    else if(id==="tasks")sidebar();
    else if(id==="title")g?els.stageTaskTitle.click():ops.openNewTaskPopover();
    else if(id==="search")ops.openQuickSwitcher();
    else if(id==="focus"){
      const focus=els.workbench.classList.toggle("rt-reading");
      b.ariaPressed=String(focus);
      b.textContent=focus?tr("展开","Show tabs"):tr("专注","Focus");
    }else if(id==="gallery")gallery();
    else if(id==="watch"&&round()){if(!toggle)showMenu("watch")}
    else if(id==="watch"){
      if(pinned.length)pinned=[];
      else if(subjects.length)pinned=subjects.slice(0,2).map(r=>r.key);
      else {showMenu("all");return}
      refresh();
    }else if(id==="all"||id==="more"){if(!toggle)showMenu(id)}
    else if(id==="new")ops.openNewTaskPopover();
    else if(id==="pin"){
      const key=b.dataset.key;
      pinned=pinned.includes(key)?pinned.filter(k=>k!==key):[...pinned.slice(-1),key];
      refresh();
    }
    else if(id==="select"){if(b.closest(".cd-watch")) pinned=[];app.selectGroup(b.dataset.group,b.dataset.key)}
    else if(id==="delegates")editDelegates(g);
    else if(id==="cwd")document.getElementById("pickCwdBtn").click();
    else if(id==="export")ops.exportGroupMarkdown();
    else if(id==="archive")ops.toggleArchiveTaskGroup(g);
    else if(id==="settings")app.openSettings("general");
    else if(id==="theme")els.themeToggleBtn.click();
    else if(id==="copy")document.getElementById("taskReferenceBtn").click();
  });
  document.addEventListener("pointerdown",e=>{
    if(!(e.target instanceof Element))return;
    if(!active()||e.target.closest(".cd-popup,.cd-tool-panel,.sidebar,.inspector,dialog,.alma-modal-backdrop,.settings-backdrop,[data-desk]"))return;
    if(e.target.closest(".agent-rail")) {
      hideTool();menu.hidden=true;els.workbench.classList.remove("cd-tasks");
    }else if(e.target.closest("#workbench"))close();
  });
  document.addEventListener("keydown",e=>{
    if(!active()||els.workbench.hidden||document.querySelector("dialog[open]"))return;
    if(e.key==="Escape"){
      if(e.target.closest?.(".usage-picker[open]"))return;
      if(document.querySelector(".alma-modal-backdrop:not([hidden])"))return;
      if(document.getElementById("wfPopover")){e.preventDefault();return}
      if(!panel.hidden){e.preventDefault();panel.querySelector("[data-desk=dismiss]").click()}
      else if(!menu.hidden||els.workbench.classList.contains("cd-tasks")){e.preventDefault();close()}
      else if(pinned.length){e.preventDefault();pinned=[];refresh()}
    }
    if(e.altKey&&/^[1-9]$/.test(e.key)&&subjects[+e.key-1]){
      e.preventDefault();app.selectGroup(s.activeGroupId,subjects[+e.key-1].key)
    }
  },true);
}
function choose(g,key,html,title){
  return `<button data-desk="select" data-group="${esc(g)}" data-key="${esc(key)}" title="${esc(title)}" aria-pressed="${key===s.activeStreamKey}">${html}</button>`;
}
function mark(r){
  const type=r.state;
  return `<i class="cd-status ${esc(type)}" title="${esc(statusLabel(type))}">${({waiting:"Ⅱ",completed:"✓",failed:"!",running:"●"})[type]||"○"}</i>`
}
function pin(r){
  const yes=pinned.includes(r.key);
  const label=yes?tr("取消关注","Unpin"):tr("关注此会话","Pin session");
  return `<button data-desk="pin" data-key="${esc(r.key)}" aria-pressed="${yes}" title="${label}">${icon(yes?"pin-off":"pin")}</button>`;
}
function showMenu(id){
  if(menu.hidden||menu.dataset.menu!==id)menu._content=null;
  menu.hidden=false;menu.dataset.menu=id;
  const g=ops.getActiveGroup();
  if(id==="more"){
    const acts=[["new",t("newTask")],["tasks",t("tasks")]];
    if(round())acts.push(["gallery",tr("角色立绘","Portraits")]);
    if(g){
      if(!g.archived)acts.push(["delegates",delegateLabel(g.subAgents)]);
      acts.push(["cwd",t("directories")],["copy",tr("复制任务编号","Copy task ID")],["export",t("export")],["archive",g.archived?t("restoreTask"):t("archiveTask")]);
    }
    acts.push(["theme",els.themeToggleBtn.textContent],["settings",t("settings")]);
    menu.innerHTML=acts.map(([key,name])=>control(key,esc(name),name)).join("");
    return;
  }
  if(!g){sidebar();return}
  if(id==="watch"){
    const markup='<strong>'+tr("并行会话","Parallel sessions")+'</strong>'+subjects.map(r=>choose(g.groupId,r.key,
      mark(r)+'<span>'+esc(r.identity.name+' · '+r.name)+'<small>'+esc(r.body.slice(-120))+'</small></span>',r.tip)).join("");
    const scroll=menu.scrollTop;
    replace(menu,markup+(subjects.length?"":tr("暂无子会话","No subsessions")));
    menu.scrollTop=scroll;
    return;
  }
  menu.innerHTML=`<input type="search" placeholder="${tr("搜索会话或 Agent","Search sessions or agents")}">
    <div class="cd-tree"></div>`;
  const input=menu.firstChild;
  const list=menu.querySelector(".cd-tree");
  const draw=()=>{
    const q=input.value.trim().toLowerCase();
    const rows=[g,...[...s.taskGroups.values()].filter(a=>!a.archived&&a.groupId!==g.groupId)];
    list.innerHTML=rows.map(group=>{
      const id=group.groupId,sub=id===g.groupId?subjects:branches(group);
      const title=displayTaskTitle(group);
      const match=(title+" "+group.leadAgent).toLowerCase().includes(q);
      const filtered=sub.filter(r=>match||(r.name+" "+r.agent+" "+r.alias).toLowerCase().includes(q));
      if(!match&&!filtered.length)return "";
      return choose(id,"lead:"+id,`<b>#${esc(id.slice(-6))}</b> <span>${esc(title)}</span> ${esc(app.agentName(group.leadAgent))} · ${sub.length}`,title)+
        (id===g.groupId||q?filtered.map(r=>`<div>${choose(id,r.key,mark(r)+"<span>"+esc(r.name)+"</span> "+esc(r.agent)+" · "+esc(statusLabel(r.state)),r.tip)}${id===g.groupId?pin(r):""}</div>`).join(""):"");
    }).join("");
  };
  input.oninput=draw;draw();
  if(!g.archived)menu.insertAdjacentHTML("beforeend",control("delegates",esc(delegateLabel(g.subAgents)),t("subagents")));
  input.focus()
}
function branches(g){
  return subSessions(s,g.groupId,app.agentName).sort((a,b)=>b.createdAt-a.createdAt||a.key.localeCompare(b.key));
}
function refresh(){
  if(!head)return;
  const g=ops.getActiveGroup();
  subjects=g&&!els.workbench.hidden?branches(g):[];
  rail.update(g,subjects);
  const on=active()&&!els.workbench.hidden;
  if(!on){
    if(requests.parentNode===head)requestAnchor.after(requests);
    if(!panel.hidden||!menu.hidden)close();return
  }
  if(requests.parentNode!==head)head.querySelector(".cd-approval").before(requests);
  const group=g?.groupId;
  if(group!==lastGroup){pinned=[];lastGroup=group;close()}
  if(round()&&!menu.hidden&&menu.dataset.menu==="watch")showMenu("watch");
  const chat=s.stageView==="chat";
  head.querySelector("[data-desk=focus]").ariaPressed=String(els.workbench.classList.contains("rt-reading"));
  head.querySelector("[data-desk=focus]").hidden=!round()||!g;
  head.querySelector("[data-desk=focus]").textContent=els.workbench.classList.contains("rt-reading")?tr("展开","Show tabs"):tr("专注","Focus");
  const comparison=head.querySelector("[data-desk=watch]");
  comparison.title=round()?tr("并行会话","Parallel sessions"):tr("并排查看","Split view");
  comparison.ariaLabel=comparison.title;
  head.querySelector("[data-desk=tasks]").textContent=project(g?.cwd||s.baseCwd)+"  ▾";
  head.querySelector("[data-desk=title]").textContent=g?"#"+group.slice(-6)+"   "+displayTaskTitle(g):"+ "+t("newTask");
  const select=head.querySelector("#cdPerm");
  select.value=els.permSelect.value;
  for(let i=0;i<select.options.length;i++)select.options[i].textContent=els.permSelect.options[i].textContent;
  head.querySelector("[data-desk=watch]").ariaPressed=String(!!pinned.length);
  head.querySelector(".cd-tools").hidden=!g;
  head.querySelector("[data-desk=flow]").dataset.status=s.workflows.get(group)?.status||"";
  watch.hidden=round()||!pinned.length||!g||!chat;
  if(watch.hidden)return;
  const chosen=pinned.map(k=>subjects.find(r=>r.key===k)).filter(Boolean);
  replace(watch,`<header>${tr("子会话 · 只读预览","Subsessions · Preview")}${control("watch",icon("x"),t("close"))}</header>`+
    chosen.map(r=>`<section><header>${mark(r)}<strong>${esc(r.name)}</strong>${esc(r.agent)}${pin(r)}</header>
     <pre>${esc(r.body.slice(-3500))}</pre>${choose(group,r.key,esc(statusLabel(r.state))+"　"+t("view")+" ↗",r.name)}</section>`).join(""));
}
export const classicDesk={mount,refresh,skinChanged,close,sidebar,openTool};
