import { apiFetch, displayTaskTitle } from "./i18n.js";
import { workflowSessionView } from "./task-view.js";
import { esc, tr } from "./terminal-flow.js";
let scope = "", previousGroup, serial, history, failed=false;
function totals(rows) {
  const sum={turns:rows.length, estimatedTurns:0};
  for (const key of ["inputTokens","outputTokens","cachedReadTokens","cachedWriteTokens","thoughtTokens","totalTokens"])
    sum[key]=rows.reduce((n,r)=>n+(r.usage?.[key]||0),0);
  for (const row of rows) if(row.usage.isEstimated) sum.estimatedTurns++;
  return sum;
}
function heatmap(rows) {
  const now = new Date();
  const cells=new Map();
  for(let h=27;h>=0;h--){
    const day=new Date(now.getFullYear(),now.getMonth(),now.getDate()-h);
    cells.set(day.toDateString(),{label:(day.getMonth()+1)+"/"+day.getDate(),sum:0,turns:0});
  }
  for(const r of rows){
    const cell=cells.get(new Date(r.timestamp).toDateString());
    if(cell){cell.sum+=r.usage.totalTokens||0;cell.turns++;}
  }
  const days=[...cells.values()], peak=Math.max(1,...days.map(d=>d.sum));
  const squares=days.map(d=>{
    const label=d.label+" · "+d.sum.toLocaleString()+" tokens · "+d.turns+tr(" 轮"," turns");
    return '<i tabindex="0" aria-label="'+label+'" title="'+label+'" style="--level:'+(d.sum?20+Math.round(80*Math.sqrt(d.sum/peak)):0)+'%"></i>';
  }).join("");
  return '<section class="usage-heat"><header>'+tr("近 28 天 · 每日 Token","Last 28 days · Daily tokens")+'<span>'+days[0].label+' — '+days.at(-1).label+'</span></header><div>'+squares+'</div><output>'+tr("悬停查看每日用量","Hover for details")+'</output></section>';
}
// Sessions that have gone to sleep may only be present in retained usage history.
function sessionIndex(state, rows) {
  const sessions = new Map(state.sessions);
  for (const row of rows) {
    if (!row.sessionKey || sessions.has(row.sessionKey)) continue;
    const name = row.sessionKey.split("__sub__").at(-1);
    sessions.set(row.sessionKey, workflowSessionView({
      sessionKey: row.sessionKey, groupId: row.groupId, role: row.role,
      agent: row.agent, name, createdAt: row.timestamp,
    }, state.workflows.get(row.groupId), undefined, tr("验收", "Review")));
  }
  return sessions;
}

function scopePicker(app, sessions, current) {
  const s = app.STATE;
  const byTask = new Map();
  for (const session of sessions.values()) {
    if (!byTask.has(session.groupId)) byTask.set(session.groupId, []);
    byTask.get(session.groupId).push(session);
  }
  const selectedGroup = scope.startsWith("g/") ? scope.slice(2) : sessions.get(scope.slice(2))?.groupId;
  const expanded = selectedGroup || s.activeGroupId;
  const groups = [...s.taskGroups.values()].sort((a, b) =>
    Number(b.groupId === s.activeGroupId) - Number(a.groupId === s.activeGroupId));
  const all = tr("全部任务", "All tasks");
  let caption = all;
  function option(value, name, agent = "", task = "") {
    const selected = scope === value;
    const label = [name, agent, task].filter(Boolean).join(" · ");
    if (selected) caption = label;
    return `<button type="button" data-scope="${esc(value)}" aria-pressed="${selected}" title="${esc(label)}">
      <span>${esc(name)}</span>${agent ? "<small>" + esc(agent) + "</small>" : ""}
    </button>`;
  }
  const items = option("", all) + groups.map(group => {
    const title = displayTaskTitle(group);
    const list = byTask.get(group.groupId) || [];
    const leads = list.filter(a => a.role === "lead");
    const subs = list.filter(a => a.role === "sub").sort((a,b) => (b.createdAt || 0) - (a.createdAt || 0));
    const row = a => option("s/" + a.sessionKey, a.role === "lead" ? tr("主会话", "Lead session") :
      a.label || a.name?.split("__sub__").at(-1) || a.sessionKey, app.agentName(a.agent), title);
    return `<details ${group.groupId === expanded ? "open" : ""}>
      <summary title="${esc(title)}"><span>${esc(title)}</span></summary>
      ${option("g/" + group.groupId, tr("任务合计", "Task total"), "", title)}
      ${leads.map(row).join("")}
      ${subs.length ? `<section><small>${tr("子会话", "Subsessions")} · ${subs.length}</small>${subs.map(row).join("")}</section>` : ""}
    </details>`;
  }).join("");
  return `<div class="usage-scope">
    <details class="usage-picker" data-group="${esc(s.activeGroupId || "")}">
      <summary title="${esc(caption)}" aria-label="${tr("用量范围", "Usage scope")} · ${esc(caption)}"><span>${esc(caption)}</span></summary>
      <div class="usage-options">${items}</div>
    </details>
    <button type="button" class="alma-btn" ${current ? "" : "disabled"}>${tr("当前会话", "This session")}</button>
  </div>`;
}

document.addEventListener("pointerdown", event => {
  const picker = document.querySelector(".usage-picker[open]");
  if (picker && !picker.contains(event.target)) picker.open = false;
});

export function usageScope(app,raw,refresh){
  const s=app.STATE;
  const key=[raw.totals.turns,raw.generatedAt,s.taskGroups.size].join(":");
  if (serial!==key){
    serial=key;
    failed=false;
    apiFetch("/api/usage/history").then(async r=>{
      if (!r.ok) throw Error();
      const data=await r.json();
      if(serial===key)history=data.turns;
    }).catch(()=>{if(serial===key){failed=true;history=null}}).finally(()=>{
      if(serial===key&&!app.els.telemetryView.hidden)refresh();
    });
  }
  if(previousGroup!==s.activeGroupId){scope="";previousGroup=s.activeGroupId}
  const rows = history || raw.recentTurns;
  const sessions = sessionIndex(s, rows);
  if (scope.startsWith("g/") && !s.taskGroups.has(scope.slice(2)) ||
      scope.startsWith("s/") && !s.taskGroups.has(sessions.get(scope.slice(2))?.groupId)) scope="";
  const matches=r=>!scope||scope==="g/"+r.groupId||scope==="s/"+r.sessionKey;
  const turns=rows.filter(matches).sort((a,b)=>a.timestamp-b.timestamp);
  const recent=turns.slice(-200).map((r,i)=>({...r,turnSeq:r.turnSeq||turns.length-Math.min(turns.length,200)+i+1}));
  const telemetry=scope?{totals:totals(turns),recentTurns:recent,byAgent:Object.fromEntries(
    [...new Set(turns.map(r=>r.agent))].map(id=>[id,totals(turns.filter(r=>r.agent===id))]))}:raw;
  const label=scope?tr("所选范围","Selection"):tr("全部 Agent","All agents");
  const current=s.activeStreamKey?.startsWith("sub:")?s.activeStreamKey.slice(4):[...sessions.values()].find(a=>a.groupId===s.activeGroupId&&a.role==="lead"&&s.taskGroups.get(a.groupId)?.leadAgent===a.agent)?.sessionKey;
  const header=scopePicker(app,sessions,current);
  const note=failed?tr("历史读取失败 · 仅最近 200 轮","History unavailable · recent 200 only"):!history?tr("正在读取历史…","Loading…"):tr("分项与热力图按保留的对话统计，含估算用量","Breakdown and heatmap use retained history including estimates");
  const controls=header+'<small>'+note+'</small>'+heatmap(turns);
  function bind(el){
    const picker = el.querySelector(".usage-picker");
    const menu = picker.querySelector(".usage-options");
    const trigger = picker.querySelector("summary");
    function choose(value) {
      scope = value;
      picker.open = false;
      refresh();
      el.querySelector(".usage-picker summary").focus({preventScroll:true});
    }
    menu.onclick = e => {
      const option = e.target.closest("button[data-scope]");
      if (option) choose(option.dataset.scope);
    };
    picker.nextElementSibling.onclick = () => choose("s/" + current);
    picker.ontoggle = () => {
      if (!picker.isConnected) return;
      if (picker.open) {
        const selected = menu.querySelector('[aria-pressed="true"]');
        selected?.scrollIntoView({block:"nearest"});
      } else if (picker.dataset.pending) {
        const restore = document.activeElement === trigger;
        refresh();
        if (restore) el.querySelector(".usage-picker summary").focus({preventScroll:true});
      }
    };
    picker.onkeydown = e => {
      if (!picker.open) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        picker.open = false;
        trigger.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const rows = [...menu.querySelectorAll("button,summary")].filter(row => row.getClientRects().length);
        const next = rows.indexOf(e.target) + (e.key === "ArrowDown" ? 1 : -1);
        (rows[next] || trigger).focus();
      }
    };
    picker.onfocusout = e => {
      if (e.relatedTarget && !picker.contains(e.relatedTarget)) picker.open = false;
    };
    const hover=e=>{if(e.target.title)el.querySelector(".usage-heat output").textContent=e.target.title};
    el.querySelector(".usage-heat").onmouseover=hover;
    el.querySelector(".usage-heat").onfocusin=hover;
  }
  return {controls,bind,matches,telemetry,label,filtered:!!scope};
}
