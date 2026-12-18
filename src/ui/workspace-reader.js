import { apiFetch } from "./i18n.js";
import { escapeHtml as esc, linkedFiles, renderMarkdown } from "./markdown.js";
import { tr } from "./terminal-flow.js";

const keys = ["file_path","filePath","path","abs_path","absolute_path","notebook_path","target_file","filename"];
const cache = new WeakMap();
function references(msg) {
  if (cache.has(msg)) return cache.get(msg);
  const list = [];
  for (const f of msg.files || []) if (f.localPath) list.push({path:f.localPath,title:f.name});
  for (const tool of msg.toolCalls || []) {
    const changed = /^(edit|write|create|update|delete|remove|move|rename|apply_patch|multiedit|str_replace|patch)/i;
    const edit = changed.test(tool.kind) || changed.test(tool.title) || !!tool.diffs?.length;
    const paths = [...(tool.diffs || []), ...(tool.locations || [])].map(loc => loc.path);
    for (const key of keys) paths.push(tool.rawInput?.[key]);
    const command = tool.rawInput?.command;
    if (typeof command === "string") {
      for (const match of command.matchAll(/(?:Get-Content|Set-Content|Add-Content|Out-File|cat|type|(?:^|\s)rg\s+[^\s]+)\s+(?:(?:-LiteralPath|-Path|-FilePath)\s+)?(?:'([^']+)'|"([^"]+)"|([^\s;|]+))/gi)) {
        const path = match[1] || match[2] || match[3];
        if (/\.[\w-]{1,12}$/.test(path)) list.push({path,changed:/^(Set|Add|Out)/i.test(match[0])});
      }
    }
    for (const path of paths) if (typeof path === "string" && path.trim()) list.push({path,changed: edit});
  }
  if (msg.role === "assistant") for (const f of linkedFiles(msg.text)) list.push({...f, delivery:true});
  if (msg.status !== "streaming") cache.set(msg,list);
  return list;
}

export function taskFiles(state, group, stream) {
  const files = new Map();
  const main = stream === "lead:"+group.groupId;
  const streams = [stream];
  if (main) for (const s of state.sessions.values())
    if (s.groupId===group.groupId && s.role==="sub") streams.push("sub:"+s.sessionKey);
  for (const key of streams) for (const msg of state.messagesByStream.get(key) || []) {
    const cwd = (state.sessions.get(msg.sessionKey)?.effectiveCwd || group.cwd).replace(/\\/g,"/").replace(/\/+$/,"");
    for (const f of references(msg)) {
      const name = f.path.replace(/\\/g,"/").replace(/^\.\//,"");
      const full = /^(?:[a-z]:\/|\/|file:)/i.test(name) ? name : cwd+"/"+name;
      const id = /^[a-z]:/i.test(full) ? full.toLowerCase() : full;
      const rel = full.startsWith(cwd+"/") ? full.slice(cwd.length+1) : name;
      const item = files.get(id) || {path:f.path,sessionKey:msg.sessionKey,rel};
      item.changed ||= f.changed;
      item.delivery ||= f.delivery || f.changed;
      if (f.title) item.title=f.title;
      files.set(id,item);
    }
  }
  if(main) for(const d of group.board?.deliverables||[]){
    if(d.kind!=="file"||!d.path)continue;
    const rel=d.path.replace(/\\/g,"/").replace(/^\.\//,"");
    const base=group.cwd.replace(/\\/g,"/").replace(/\/$/,"");
    const full=/^(?:[a-z]:\/|\/)/i.test(rel)?rel:base+"/"+rel;
    const id=/^[a-z]:/i.test(full)?full.toLowerCase():full;
    files.set(id,{...files.get(id),path:d.path,rel,delivery:true});
  }
  return [...files.values()].sort((a,b)=>Number(!!b.delivery)-Number(!!a.delivery)||a.rel.localeCompare(b.rel));
}

function clean(raw) {
  const path = raw.replace(/#.*$/,"").replace(/:\d+(?::\d+)?$/,"");
  if (/^file:/i.test(path)) return path;
  try {return decodeURIComponent(path)} catch {return path}
}
// A running source checkout can serve a newer reader before the hub has restarted.
function legacyFolder(path, sessionKey, groupId) {
  const {sessions,taskGroups}=window.HUB_APP.STATE;
  const session=sessions.get(sessionKey);
  const cwd=(session?.groupId===groupId && session.effectiveCwd) || taskGroups.get(groupId)?.cwd;
  const local=path.replace(/\\/g,"/");
  const full=/^(?:[a-z]:)?\//i.test(local) ? local : cwd && cwd.replace(/\\/g,"/").replace(/\/+$/,"")+"/"+local;
  if (!full || !/^(?:[a-z]:)?\/(?!\/)/i.test(full) || /[:\x00-\x1f]/.test(full.replace(/^[a-z]:/i,""))) return;
  const dir=full.slice(0,full.lastIndexOf("/")+1).replace(/\/(?:\.\/)+/g,"/");
  return /^[a-z]:/i.test(dir) ? dir.replace(/\//g,"\\") : dir;
}

export async function previewFile(raw, sessionKey, groupId=window.HUB_APP.STATE.activeGroupId) {
  const path = clean(raw);
  const dialog = document.createElement("dialog");
  dialog.className="rtm-reader";
  dialog.innerHTML='<header><strong></strong><button type="button"></button><button type="button"></button><button type="button" autofocus>×</button></header><div role="status" hidden></div><article class="markdown-body"></article>';
  const [copy,reveal,close]=dialog.querySelectorAll("button");
  const body=dialog.querySelector("article");
  dialog.querySelector("strong").textContent=path;
  copy.textContent=tr("复制路径","Copy path");
  copy.onclick=async()=>{await navigator.clipboard.writeText(path);copy.textContent="✓"};
  close.onclick=()=>dialog.close();
  const ctl=new AbortController();
  const query=new URLSearchParams({groupId,sessionKey:sessionKey||"",path});
  const notice=dialog.querySelector('[role="status"]');
  reveal.textContent=tr("在文件夹中显示","Show in folder");
  reveal.onclick=async()=>{
    reveal.disabled=true;
    notice.hidden=true;
    try {
      const r=await apiFetch("/api/workspace/reveal?"+query,{method:"POST",signal:ctl.signal});
      const result=await r.json();
      if (r.status===404 && result.error==="Not found: POST /api/workspace/reveal") {
        const dir=legacyFolder(path,sessionKey,groupId);
        notice.textContent=tr("当前服务版本较旧。请等任务结束后完全退出并重新打开 RTM，再使用文件定位。","Wait for tasks to finish, then fully quit and reopen RTM to enable Show in folder.");
        notice.hidden=false;
        if (dir) {
          notice.textContent+=" "+dir;
          reveal.textContent=tr("复制所在目录","Copy folder path");
          reveal.onclick=async()=>{
            try { await navigator.clipboard.writeText(dir); reveal.textContent=tr("已复制目录","Folder copied"); }
            catch { notice.textContent=tr("请手动复制目录路径 ","Copy the folder path manually ")+dir; }
          };
        } else reveal.hidden=true;
        return;
      }
      if (!r.ok||!result.ok) throw new Error(result.error||r.statusText);
    } catch (err) {
      notice.textContent=tr("无法打开所在目录 · ","Cannot open folder · ")+err.message;
      notice.hidden=false;
    } finally { reveal.disabled=false; }
  };
  dialog.onclose=()=>{ctl.abort();dialog.remove()};
  dialog.onkeydown=e=>e.stopPropagation();
  dialog.addEventListener("click",e=>{
    const next=e.target.closest("[data-file-path]");
    if (!next) return;
    e.stopPropagation();
    const target=next.dataset.filePath;
    const base=path.replace(/\\/g,"/").replace(/[^/]*$/,"");
    previewFile(/^(?:file:|[a-z]:|[\\/])/i.test(target)?target:base+target,sessionKey,groupId);
  });
  document.body.append(dialog);
  dialog.showModal();
  body.textContent=tr("读取中…","Loading…");
  try{
    const r=await apiFetch("/api/workspace/preview?"+query,{signal:ctl.signal});
    const file=await r.json();
    if (!r.ok||!file.ok) throw new Error(file.error||r.statusText);
    if (file.image) {
      const img=new Image();img.src=file.image;body.replaceChildren(img);
    } else {
      const md=file.markdown && file.text.length<=512*1024;
      body.innerHTML=md?renderMarkdown(file.text):"<pre>"+esc(file.text)+"</pre>";
      if(file.truncated) body.prepend(tr("仅显示前 2 MiB","Showing first 2 MiB only"));
    }
  }catch(err){body.textContent=tr("无法预览此文件 · ","Cannot preview · ")+err.message}
}

document.addEventListener("click",e=>{
  const target=e.target.closest("[data-file-path]");
  if(!target)return;
  e.preventDefault();
  const s=window.HUB_APP.STATE;
  const id=target.closest("[data-message-id]")?.dataset.messageId;
  const msg=s.messagesByStream.get(s.activeStreamKey)?.find(m=>m.messageId===id);
  previewFile(target.dataset.filePath,msg?.sessionKey || target.dataset.fileSession || s.activeStreamKey?.replace(/^sub:/,""));
});
