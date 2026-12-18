import { apiFetch, t } from "./i18n.js";

const row = document.getElementById("desktopUpdates");
const channel = document.getElementById("updateChannel");
const check = document.getElementById("checkUpdate");
const status = document.getElementById("updateStatus");
let timer, request = 0;

export async function refreshUpdates(action) {
  clearTimeout(timer);
  const id = ++request;
  if (action) channel.disabled = check.disabled = true;
  try {
    const response = await apiFetch("/api/updates", action ? {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action),
    } : {});
    if (response.status === 403 || response.status === 404) {
      row.hidden = true;
      return;
    }
    const info = await response.json();
    if (request !== id) return;
    if (!response.ok || !info.ok) throw new Error();
    row.hidden = false;
    document.getElementById("installedVersion").textContent = "v" + info.version;
    channel.value = info.channel;
    status.textContent = t("update_" + info.phase, info.target || "");
    const busy = ["checking", "downloading", "preparing"].includes(info.phase);
    check.disabled = busy || info.channel === "off" || info.phase === "ready";
    if (busy) timer = setTimeout(() => { if (row.getClientRects().length) void refreshUpdates(); }, 1200);
  } catch {
    status.textContent = t("update_error");
    check.disabled = false;
  } finally {
    if (request === id) channel.disabled = false;
  }
}

channel.onchange = () => void refreshUpdates({ channel: channel.value });
check.onclick = () => void refreshUpdates({ check: true });
