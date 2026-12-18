import { agentGroups, leadIdentity } from "./session-groups.js";
import { esc, statusLabel, tr } from "./terminal-flow.js";
import { portrait, paintPortraits } from "./roundtable-portraits.js";
import { t } from "./i18n.js";
import { icon } from "./terminal-icons.js";

export function createSessionRail(app, openAll) {
  const { STATE: s, els } = app;
  const nav = els.sessionTabs;
  nav.className = "agent-rail";
  const menu = document.createElement("section");
  menu.className = "agent-pop";
  menu.hidden = true;
  document.body.append(menu);
  let menuHtml,
    groupId,
    rows = [],
    groups,
    opened,
    skin,
    current;

  function close(restore = false) {
    const button = nav.querySelector('[aria-expanded="true"]');
    button?.setAttribute("aria-expanded", "false");
    opened = undefined;
    menu.hidden = true;
    if (restore) button?.focus({ preventScroll: true });
  }
  function select(key) {
    close();
    app.selectGroup(groupId, key);
  }
  function show(index) {
    const button = nav.querySelector('[data-batch="' + index + '"]');
    const list = index === -1 ? [...rows].sort((a, b) => b.createdAt - a.createdAt) : groups.get(opened);
    if (!list?.length || !button || !button.offsetWidth) return close();
    const selected = list.find((r) => r.key === s.activeStreamKey) || list[0];
    const label = index === -1 ? t("subagents") : selected.agent;
    const round = skin === "roundtable";
    const mixed = list.some((r) => r.identity.model !== selected.identity.model);
    const heading = round
      ? portrait(selected.identity) +
        "<strong>" +
        esc(selected.identity.name) +
        "</strong>" +
        (selected.identity.name.toLowerCase() === label.toLowerCase() ? "" : esc(label))
      : "<strong>" + esc(label) + "</strong>";
    const markup =
      "<header>" +
      heading +
      "<span>" +
      tr("创建时间 ↓", "Created ↓") +
      "</span></header>" +
      list
        .map((r) => {
          const date = r.createdAt ? new Date(r.createdAt) : null;
          const time = date ? date.toTimeString().slice(0, 5) : "–";
          return (
            '<button type="button" data-key="' +
            esc(r.key) +
            '" aria-current="' +
            (s.activeStreamKey === r.key) +
            '" title="' +
            esc(r.tip) +
            '">' +
            '<time title="' +
            esc(date?.toLocaleString() || "") +
            '">' +
            time +
            "</time>" +
            (round && mixed ? portrait(r.identity) : "") +
            "<span>" +
            esc(r.name) +
            (r.worktree ? " [wt]" : "") +
            (round && mixed ? "<small>" + esc(r.identity.model) + "</small>" : "") +
            "</span>" +
            '<small class="is-' +
            esc(r.state) +
            '">' +
            esc(statusLabel(r.state)) +
            "</small></button>"
          );
        })
        .join("");
    if (menuHtml !== markup) {
      const y = menu.scrollTop,
        key =
          document.activeElement instanceof HTMLElement && menu.contains(document.activeElement)
            ? document.activeElement.dataset.key
            : null;
      menu.innerHTML = markup;
      menuHtml = markup;
      paintPortraits(menu);
      menu.scrollTop = y;
      const target = key && menu.querySelector('[data-key="' + CSS.escape(key) + '"]');
      if (target instanceof HTMLElement) target.focus({ preventScroll: true });
    }
    button.setAttribute("aria-expanded", "true");
    menu.hidden = false;
    const rect = button.getBoundingClientRect();
    menu.style.left = Math.max(6, Math.min(rect.left, innerWidth - menu.offsetWidth - 6)) + "px";
    menu.style.top = rect.bottom + "px";
    menu.style.maxHeight = Math.max(60, innerHeight - rect.bottom - 8) + "px";
  }

  menu.onclick = (e) => {
    if (!(e.target instanceof Element)) return;
    const button = e.target.closest("button[data-key]");
    if (button instanceof HTMLButtonElement) select(button.dataset.key);
  };
  nav.onclick = (e) => {
    const button = e.target.closest("button");
    if (!button) return;
    const wasOpen = button.ariaExpanded === "true";
    close();
    if (button.dataset.key) return select(button.dataset.key);
    if (wasOpen) return;
    const i = Number(button.dataset.batch);
    if (i === -1 && skin) return openAll();
    opened = i === -1 ? null : [...groups.keys()][i];
    show(i);
    menu.scrollTop = 0;
    menu.querySelector("button")?.focus({ preventScroll: true });
  };
  document.addEventListener("pointerdown", (e) => {
    if (e.target instanceof Node && !menu.hidden && !nav.contains(e.target) && !menu.contains(e.target)) close();
  });
  document.addEventListener(
    "keydown",
    (e) => {
      if (menu.hidden) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        close(true);
      }
      if (e.target instanceof Element && menu.contains(e.target) && ["ArrowDown", "ArrowUp"].includes(e.key)) {
        e.preventDefault();
        const target = e.key === "ArrowDown" ? e.target.nextElementSibling : e.target.previousElementSibling;
        if (target instanceof HTMLButtonElement) target.focus();
      }
    },
    true,
  );
  document.addEventListener("focusin", (e) => {
    if (e.target instanceof Node && !menu.hidden && !nav.contains(e.target) && !menu.contains(e.target)) close();
  });
  window.addEventListener("resize", () => close());

  function update(group, subjects) {
    const nextSkin = document.body.dataset.skin;
    if (groupId !== group?.groupId || skin !== nextSkin || current !== s.activeStreamKey) close();
    const changed = current !== s.activeStreamKey;
    groupId = group?.groupId;
    current = s.activeStreamKey;
    skin = nextSkin;
    rows = subjects;
    nav.hidden = !group || s.stageView !== "chat" || els.workbench.hidden || (!skin && !rows.length);
    if (nav.hidden) return close();
    const round = skin === "roundtable";
    const lead = leadIdentity(s, group, app.agentName(group.leadAgent));
    const key = "lead:" + groupId;
    const leadLabel = round ? lead.name : app.agentName(group.leadAgent);
    groups = agentGroups(rows);
    const header =
      '<button class="ag-lead" data-key="' +
      esc(key) +
      '" title="' +
      esc(leadLabel) +
      '" aria-pressed="' +
      (current === key) +
      '">' +
      (round && lead.index >= 0 ? portrait(lead) : icon("message")) +
      "<span>" +
      tr("主会话", "Main") +
      "</span><b>" +
      esc(leadLabel) +
      "</b></button>";
    const batches = [...groups.values()]
      .map((list, i) => {
        const active = list.find((r) => r.key === current);
        const row =
          active || list.find((r) => r.state === "waiting") || list.find((r) => r.state === "running") || list[0];
        const name = round ? row.identity.name : row.agent;
        const wait = list.some((r) => r.state === "waiting"),
          running = list.some((r) => r.state === "running");
        const title = [row.agent, round ? row.identity.model : "", active?.name, wait ? statusLabel("waiting") : ""]
          .filter(Boolean)
          .join(" · ");
        return (
          '<button data-batch="' +
          i +
          '" aria-label="' +
          esc(title) +
          '" aria-expanded="false" aria-pressed="' +
          !!active +
          '" title="' +
          esc(title) +
          '">' +
          (round ? portrait(row.identity) : "") +
          "<span>" +
          esc(name) +
          "</span><em>" +
          list.length +
          "</em>" +
          (wait ? '<i class="ag-wait">!</i>' : running ? '<i class="ag-live"></i>' : "") +
          " ▾</button>"
        );
      })
      .join("");
    const html =
      header +
      "<div>" +
      batches +
      '</div><button class="ag-all" data-batch="-1" aria-expanded="false">' +
      tr("全部 ", "All ") +
      rows.length +
      " ▾</button>";
    if (nav._html !== html) {
      const x = nav.querySelector("div")?.scrollLeft || 0;
      nav.innerHTML = html;
      nav._html = html;
      paintPortraits(nav);
      nav.querySelector("div").scrollLeft = x;
      nav.querySelector("div").onscroll = () => {
        if (!menu.hidden) close();
      };
    }
    if (changed) nav.querySelector("div [aria-pressed=true]")?.scrollIntoView({ inline: "nearest", block: "nearest" });
    if (!menu.hidden) {
      const i = opened === null ? -1 : [...groups.keys()].indexOf(opened);
      if (i < 0 && opened !== null) close();
      else show(i);
    }
  }
  return { update, close };
}
