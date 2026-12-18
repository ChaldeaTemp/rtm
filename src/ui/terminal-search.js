import { apiFetch, displayTaskTitle, t } from "./i18n.js";
import { visibleTaskGroups } from "./task-view.js";
import { icon } from "./terminal-icons.js";
import { clock, esc, number, tr } from "./terminal-flow.js";

export function createSearch(app, actions) {
  const { STATE: s, els, selectGroup, setScreenMode } = app;
  const { quickSwitcherInput: input, quickSwitcherList: list, quickSwitcherBackdrop: backdrop } = els;
  const tabs = document.createElement("div");
  tabs.className = "term-only term-tabs";
  input.after(tabs);
  const top = document.createElement("div");
  top.className = "term-only term-query";
  top.innerHTML = icon("search") + '<button type="button">Esc</button>';
  input.before(top);
  top.querySelector("button").onclick = actions.closeQuickSwitcher;
  const foot = document.createElement("div");
  foot.className = "term-only term-hints";
  list.after(foot);
  let scope, timer, request, hits, total, notice, focus;
  const names = () => ({
    all: tr("全部", "All"),
    chat: tr("会话", "Sessions"),
    messages: tr("消息", "Messages"),
    archive: tr("归档", "Archive"),
    commands: tr("操作", "Commands"),
  });

  async function locate(hit) {
    selectGroup(hit.groupId, hit.streamKey);
    setScreenMode("workbench");
    await actions.waitForHistory(hit.groupId);
    if (s.activeStreamKey !== hit.streamKey) return;
    const el = els.messages.querySelector(`[data-message-id="${CSS.escape(hit.messageId)}"]`);
    if (!el) {
      app.showConfirmModal({
        title: tr("无法定位消息", "Cannot locate message"),
        message: tr("请重新搜索或检查连接。", "Search again or check your connection."),
        confirmText: t("ok"),
      });
      return;
    }
    const folded = el.closest("details");
    if (folded) folded.open = true;
    el.scrollIntoView({ block: "center" });
    el.animate([{ background: "var(--accent-soft)" }, { background: "transparent" }], { duration: 2300 });
  }

  function results() {
    const q = input.value.trim().toLowerCase();
    const items = [];
    const labels = names();
    if (scope === "current") labels.current = tr("当前会话", "This session");
    tabs.innerHTML = Object.entries(labels)
      .map(
        ([key, name]) =>
          `<button class="term-btn" aria-pressed="${key === scope}" data-scope="${key}">${name}</button>`,
      )
      .join("");
    if (["all", "chat", "archive"].includes(scope)) {
      const subs = new Map();
      for (const a of s.sessions.values()) {
        if (a.role !== "sub") continue;
        if (!subs.has(a.groupId)) subs.set(a.groupId, []);
        subs.get(a.groupId).push(a);
      }
      const groups = visibleTaskGroups(s)
        .filter((g) => !!g.archived === (scope === "archive"))
        .sort((a, b) => b.updatedAt - a.updatedAt);
      for (const g of groups) {
        const title = displayTaskTitle(g);
        const add = (label, agent, key, alias = "") => {
          if (!`${label} ${alias} ${g.cwd} ${agent} ${g.groupId} ${number(g.groupId)}`.toLowerCase().includes(q)) return;
          items.push({
            section: labels.chat,
            title: label,
            meta: number(g.groupId) + "　" + app.agentName(agent),
            run: () => {
              selectGroup(g.groupId, key);
              setScreenMode("workbench");
            },
          });
        };
        add(title, g.leadAgent);
        for (const a of subs.get(g.groupId) || [])
          add(title + " / " + (a.label || a.name), a.agent, "sub:" + a.sessionKey, a.workflowAlias);
      }
    }
    for (const hit of hits) {
      const group = s.taskGroups.get(hit.groupId);
      if (!group) continue;
      const meta =
        number(group.groupId) +
        "  " +
        displayTaskTitle(group) +
        "  /  " +
        hit.sender +
        "  " +
        clock(hit.timestamp).slice(0, 5);
      items.push({ section: labels.messages, meta, excerpt: hit.excerpt, run: () => locate(hit) });
    }
    if (total > hits.length)
      items.push({
        section: labels.messages,
        title: tr("加载更多", "More results"),
        meta: hits.length + " / " + total,
        more: true,
        run: () => query(true),
      });
    if (scope === "all" || scope === "commands") {
      for (const item of actions.buildQuickSwitcherItems(q)) {
        if (!item.id.startsWith("cmd:")) continue;
        if (item.id === "cmd:toggle-archived") {
          item.title = tr("查看归档", "View archive");
          item.run = () => search("archive");
        }
        if (item.id === "cmd:export-md" && !actions.getActiveGroup()) continue;
        items.push({ ...item, section: labels.commands });
      }
    }
    s.qsItems = items;
    if (s.qsActiveIndex >= items.length) s.qsActiveIndex = 0;
    const highlight = (text) => {
      const i = text.toLowerCase().indexOf(q);
      return i < 0 || !q
        ? esc(text)
        : esc(text.slice(0, i)) +
            "<mark>" +
            esc(text.slice(i, i + q.length)) +
            "</mark>" +
            esc(text.slice(i + q.length));
    };
    list.innerHTML =
      items
        .map((item, i) => {
          const title = items[i - 1]?.section !== item.section ? `<small>${item.section}</small>` : "";
          const content = item.excerpt
            ? `<span><small>${esc(item.meta)}</small>${highlight(item.excerpt)}</span>`
            : `${icon(item.section === labels.commands ? "terminal" : "message")}<span>${esc(item.title)}</span><small>${esc(item.meta)}</small>`;
          return `${title}<button class="qs-item ${s.qsActiveIndex === i ? "active" : ""}" data-hit="${i}">${content}</button>`;
        })
        .join("") ||
      `<small>${esc(notice || (!q ? tr("输入关键词查找", "Type to search") : t("noMatchingTasksOrCommands")))}</small>`;
    list.querySelector(".active")?.scrollIntoView({ block: "nearest" });
    foot.textContent =
      notice || tr("↑↓ 选择　 ↵ 打开或定位消息　 Tab 切换范围", "↑↓ Select　 ↵ Open or locate　 Tab Change scope");
  }

  function cancel() {
    clearTimeout(timer);
    request?.abort();
  }
  function query(more = false) {
    cancel();
    if (!more) {
      hits = [];
      total = 0;
      s.qsActiveIndex = 0;
      list.scrollTop = 0;
    }
    notice = "";
    const q = input.value.trim();
    if (q && scope !== "commands" && scope !== "chat") {
      const params = new URLSearchParams({ q, offset: String(hits.length) });
      if (scope === "current") params.set("stream", s.activeStreamKey);
      if (scope === "archive") params.set("archived", "1");
      request = new AbortController();
      const signal = request.signal;
      notice = tr("搜索中…", "Searching…");
      timer = setTimeout(async () => {
        try {
          const res = await apiFetch("/api/messages/search?" + params, { signal });
          if (!res.ok) throw Error();
          const data = await res.json();
          if (signal.aborted) return;
          hits.push(...data.hits);
          total = data.total;
          notice = "";
        } catch {
          if (signal.aborted) return;
          notice = tr("消息搜索失败，请重试", "Message search failed, please retry");
        }
        results();
      }, 160);
    }
    results();
  }
  function search(key) {
    actions.closeComposerSuggest();
    if (backdrop.hidden) focus = document.activeElement;
    backdrop.hidden = false;
    input.value = "";
    input.placeholder = tr("搜索任务、会话、消息或操作…", "Search tasks, sessions, messages or commands…");
    input.maxLength = 160;
    scope = key;
    query();
    input.focus();
  }
  function closeSearch() {
    if (!scope) return;
    cancel();
    scope = null;
    input.removeAttribute("maxlength");
    input.placeholder = t("searchTasksSubsessionsOrCommandsEG");
    focus?.focus({ preventScroll: true });
    hits = [];
    s.qsItems = [];
    list.replaceChildren();
  }
  tabs.onclick = (e) => {
    if (!e.target.dataset.scope) return;
    scope = e.target.dataset.scope;
    query();
    input.focus();
  };
  list.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-hit]");
    if (!btn) return;
    const item = s.qsItems[+btn.dataset.hit];
    if (!item.more) actions.closeQuickSwitcher();
    item.run();
  });
  function key(e) {
    if (!scope) return false;
    if (e.key === "Tab") {
      e.preventDefault();
      const keys = [...tabs.children].map((b) => b.dataset.scope);
      scope = keys[(keys.indexOf(scope) + (e.shiftKey ? -1 : 1) + keys.length) % keys.length];
      query();
      input.focus();
      return true;
    }
    return false;
  }
  return { search, closeSearch, query, results, key };
}
