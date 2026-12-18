import { apiFetch, displayTaskTitle } from "./i18n.js";
import { esc, tr } from "./terminal-flow.js";
let scope = "", previousGroup, serial, history = [], failed=false;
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
export function usageScope(app,raw,refresh){
  const s=app.STATE;
  const key=[raw.totals.turns,raw.generatedAt,s.taskGroups.size].join(":");
  if (serial!==key){
    serial=key;
    history=null;failed=false;
    apiFetch("/api/usage/history").then(async r=>{
      if (!r.ok) throw Error();
      const data=await r.json();
      if(serial===key)history=data.turns;
    }).catch(()=>{if(serial===key)failed=true}).finally(()=>{
      if(serial===key&&!app.els.telemetryView.hidden)refresh();
    });
  }
  if(previousGroup!==s.activeGroupId){scope="";previousGroup=s.activeGroupId}
  const options=new Map([["",tr("全部任务","All tasks")]]);
  const sessions=new Map();
  for(const a of s.sessions.values()) sessions.set(a.sessionKey,a);
  for(const a of history||[]) if(!sessions.has(a.sessionKey))sessions.set(a.sessionKey,a);
  const groups=[...s.taskGroups.values()].sort((a,b)=>Number(b.groupId===s.activeGroupId)-Number(a.groupId===s.activeGroupId));
  for(const g of groups){
    const prefix=displayTaskTitle(g);
    options.set("g/"+g.groupId,prefix+" · "+tr("任务合计","Task total"));
    for(const a of sessions.values())if(a.groupId===g.groupId)
      options.set("s/"+a.sessionKey,prefix+" / "+(a.role==="lead"?tr("主会话","Lead"):a.label||a.name||a.sessionKey)+" · "+app.agentName(a.agent));
  }
  if(!options.has(scope))scope="";
  const matches=r=>!scope||scope==="g/"+r.groupId||scope==="s/"+r.sessionKey;
  const turns=(history||raw.recentTurns).filter(matches).sort((a,b)=>a.timestamp-b.timestamp);
  const recent=turns.slice(-200).map((r,i)=>({...r,turnSeq:r.turnSeq||turns.length-Math.min(turns.length,200)+i+1}));
  const telemetry=scope?{totals:totals(turns),recentTurns:recent,byAgent:Object.fromEntries(
    [...new Set(turns.map(r=>r.agent))].map(id=>[id,totals(turns.filter(r=>r.agent===id))]))}:raw;
  const label=scope?tr("所选范围","Selection"):tr("全部 Agent","All agents");
  const current=s.activeStreamKey?.startsWith("sub:")?s.activeStreamKey.slice(4):[...sessions.values()].find(a=>a.groupId===s.activeGroupId&&a.role==="lead"&&s.taskGroups.get(a.groupId)?.leadAgent===a.agent)?.sessionKey;
  const header='<div class="usage-scope"><select aria-label="'+tr("用量范围","Usage scope")+'">'+[...options].map(([v,name])=>'<option value="'+esc(v)+'" '+(scope===v?'selected':'')+'>'+esc(name)+'</option>').join("")+'</select><button class="alma-btn" '+(current?'':'disabled')+'>'+tr("当前会话","This session")+'</button></div>';
  const note=failed?tr("历史读取失败 · 仅最近 200 轮","History unavailable · recent 200 only"):!history?tr("正在读取历史…","Loading…"):tr("分项与热力图按保留的对话统计，含估算用量","Breakdown and heatmap use retained history including estimates");
  const controls=header+'<small>'+note+'</small>'+heatmap(turns);
  function bind(el){
    const select=el.querySelector(".usage-scope select");
    select.onchange=()=>{scope=select.value;refresh()};
    select.nextElementSibling.onclick=()=>{scope="s/"+current;refresh()};
    const hover=e=>{if(e.target.title)el.querySelector(".usage-heat output").textContent=e.target.title};
    el.querySelector(".usage-heat").onmouseover=hover;
    el.querySelector(".usage-heat").onfocusin=hover;
  }
  return {controls,bind,matches,telemetry,label,filtered:!!scope};
}
