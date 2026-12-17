import {apiFetch} from "./i18n.js";
import {tr,esc} from "./terminal-flow.js";

export const allowedPeers = group => window.HUB_APP.getEnabledAgents().filter(a =>
  (!group.modelAllowlist || group.modelAllowlist[a.agent]?.length) &&
  (!group.subAgents || group.subAgents.includes(a.agent)));

export function delegateLabel(ids) {
  return ids === undefined ? tr("子代理 · 全部","Delegates · All") : ids.length ?
    tr("子代理 · ","Delegates · ")+ids.length : tr("仅主导 · 选择子代理","Lead only · Add delegates");
}

export function chooseDelegates(lead, models, initial, apply) {
  const app=window.HUB_APP;
  const list=allowedPeers({modelAllowlist:models});
  const selected=new Set(initial??list.map(a=>a.agent));
  const dialog=document.createElement("dialog");
  dialog.className="task-model-dialog delegate-dialog";
  // Prefer a different, available adapter with a successful delegation history.
  const wins=new Map();
  for(const task of app.STATE.tasks.values()) if(task.status==="completed")
    wins.set(task.targetAgent,1+(wins.get(task.targetAgent)||0));
  const suggested=list.filter(a=>a.available!==false&&a.authReady!==false&&a.agent!==lead)
    .sort((a,b)=>(wins.get(b.agent)||0)-(wins.get(a.agent)||0))[0]?.agent;
  dialog.innerHTML=`<header><h2>${tr("允许使用的子代理","Allowed delegates")}</h2>
    <p>${esc(app.agentName(lead))} · ${tr("主导。默认仅启动主会话，勾选后可按需派发。不会中断进行中的任务。","Lead. Delegates start on demand. Running calls are unchanged.")}</p>
    ${models?"<p>"+tr("仅列出任务模型白名单内的 Agent。","Limited to allowed models.")+"</p>":""}</header>
    <div class="task-model-list"></div><span role="alert"></span><footer>
    <button class="alma-btn" data-clear>${tr("仅主导","Lead only")}</button>
    <button class="alma-btn" data-cancel>${tr("取消","Cancel")}</button>
    <button class="alma-btn alma-btn-primary" data-accept>${tr("应用","Apply")}</button></footer>`;
  for(const a of list){
    const row=document.createElement("label");
    const cb=document.createElement("input");cb.type="checkbox";cb.value=a.agent;cb.checked=selected.has(a.agent);
    const hint=a.agent===suggested?tr("推荐 · ","Suggested · ")+((wins.get(a.agent)||0)?tr("已完成 ","Completed ")+wins.get(a.agent)+tr(" 次委派"," calls"):tr("可用的另一位 Agent","Available alternative")):
      a.agent===lead?tr("同一 Agent 的独立会话","Separate session"):a.available===false?tr("不可用","Unavailable"):"";
    row.append(cb,app.agentName(a.agent));
    const small=document.createElement("small");small.textContent=hint;row.append(small);
    dialog.querySelector(".task-model-list").append(row);
  }
  dialog.querySelector("[data-clear]").onclick=()=>dialog.querySelectorAll("input").forEach(i=>i.checked=false);
  dialog.querySelector("[data-cancel]").onclick=()=>dialog.close();
  dialog.querySelector("[data-accept]").onclick=async e=>{
    const button=e.currentTarget;button.disabled=true;
    try{await apply([...dialog.querySelectorAll("input:checked")].map(i=>i.value));dialog.close()}
    catch(err){dialog.querySelector("[role=alert]").textContent=err.message}
    finally{button.disabled=false}
  };
  dialog.onkeydown=e=>e.stopPropagation();
  dialog.onclose=()=>dialog.remove();
  document.body.append(dialog);dialog.showModal();
}

export function editDelegates(group){
  if(!group||group.archived)return;
  chooseDelegates(group.leadAgent,group.modelAllowlist,group.subAgents,async subAgents=>{
    const r=await apiFetch("/api/groups/update",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({groupId:group.groupId,subAgents})});
    const data=await r.json();
    if(!r.ok||!data.ok)throw Error(data.error||r.statusText);
    const app=window.HUB_APP;
    app.STATE.taskGroups.set(group.groupId,data.group);
    app.renderAll();
  });
}
