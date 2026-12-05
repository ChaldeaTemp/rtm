// Turns a stored artifact (HTML, Markdown, Mermaid, ...) into the standalone page the
// workbench shows in its sandboxed preview frame.
import type { ArtifactRecord } from "../types.js";
import { t } from "./i18n.js";

export function buildMermaidMarkup(source: string, preferDark?: boolean): string {
  const escaped = source.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const darkExpr =
    preferDark === true
      ? "true"
      : preferDark === false
        ? "false"
        : "window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches";
  return `<div id="mmd-out" class="mmd-out"></div>
    <pre id="mmd-src" class="mermaid-src" hidden>${escaped}</pre>
    <script src="/ui/vendor/mermaid.min.js"></script>
    <script>
    (async function () {
      var src = document.getElementById("mmd-src");
      var out = document.getElementById("mmd-out");
      try {
        var dark = ${darkExpr};
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "neutral" });
        var result = await mermaid.render("mmd-svg", src.textContent);
        out.innerHTML = result.svg;
      } catch (err) {
        var errorBox = document.createElement("div");
        errorBox.className = "mmd-error";
        errorBox.textContent = ${JSON.stringify(t("mermaidRenderError"))} + String(err && err.message ? err.message : err);
        out.replaceChildren(errorBox);
        src.hidden = false;
      }
    })();
    </script>`;
}

export interface ArtifactThemeOptions {
  theme?: string;
  skin?: string;
}

export function buildArtifactThemeCss(opts?: ArtifactThemeOptions): { cssVars: string; colorScheme: string; dark: boolean } {
  const dark = opts?.theme === "dark";
  const skin = opts?.skin || "classic";
  if (skin === "roundtable") {
    if (dark) {
      return {
        dark: true,
        colorScheme: "dark",
        cssVars: `--bg: #171512; --card: #211e1a; --ink: #ede6d6; --muted: #a69c8a; --line: #3b352c; --accent: #c9a45c;`,
      };
    }
    return {
      dark: false,
      colorScheme: "light",
      cssVars: `--bg: #f3f1ea; --card: #fbfaf5; --ink: #221f19; --muted: #676053; --line: #cfc8b8; --accent: #1d6b47;`,
    };
  }
  if (dark) {
    return {
      dark: true,
      colorScheme: "dark",
      cssVars: `--bg: #14171a; --card: #1d2226; --ink: #e8edf2; --muted: #98a3af; --line: #2f373f; --accent: #3cb882;`,
    };
  }
  return {
    dark: false,
    colorScheme: "light",
    cssVars: `--bg: #f3f2ec; --card: #faf9f5; --ink: #151514; --muted: #56564f; --line: #c4c2b6; --accent: #0d7148;`,
  };
}

export function buildArtifactHtmlDocument(artifact: ArtifactRecord, opts?: ArtifactThemeOptions): string {
  const safeTitle = artifact.title.replace(/[<>&"]/g, (c) =>
    c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === "&" ? "&amp;" : "&quot;",
  );
  const themeStyle = buildArtifactThemeCss(opts);
  let bodyMarkup = artifact.content;
  const trimmed = artifact.content.trim();
  if (artifact.kind === "svg" && !/<svg[\s>]/i.test(trimmed)) {
    bodyMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300">${artifact.content}</svg>`;
  } else if (artifact.kind === "mermaid") {
    bodyMarkup = buildMermaidMarkup(trimmed, opts?.theme ? themeStyle.dark : undefined);
  }

  // If the HTML already defines a full <html> document, inject theme variables & height reporter cleanly
  const themeInjectTag = `<style id="__rtm_theme_vars">
    :root {
      color-scheme: ${themeStyle.colorScheme};
      ${themeStyle.cssVars}
      --background: var(--bg);
      --foreground: var(--ink);
      --border: var(--line);
    }
  </style>`;
  const resizeScript = `<script>
  (function(){
    function report(){
      var h = Math.max(document.documentElement.scrollHeight || 0, document.body ? document.body.scrollHeight : 0);
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ __hubArtifactId: ${JSON.stringify(artifact.artifactId)}, height: h }, "*");
      }
    }
    window.addEventListener("load", report);
    if (typeof ResizeObserver !== "undefined") {
      try { new ResizeObserver(report).observe(document.documentElement); } catch (e) {}
    }
    setTimeout(report, 120);
  })();
  </script>`;

  if (/<html[\s>]/i.test(trimmed)) {
    let doc = trimmed;
    if (doc.includes("</head>")) {
      doc = doc.replace("</head>", `${themeInjectTag}\n</head>`);
    }
    return doc.includes("</body>")
      ? doc.replace("</body>", `${resizeScript}\n</body>`)
      : `${doc}\n${resizeScript}`;
  }

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <style>
    :root {
      color-scheme: ${themeStyle.colorScheme};
      ${themeStyle.cssVars}
      --background: var(--bg);
      --foreground: var(--ink);
      --border: var(--line);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px;
      background: var(--bg);
      color: var(--ink);
      font-family: "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
      font-size: 14px;
      line-height: 1.55;
    }
    .mmd-out { overflow: auto; text-align: center; }
    .mmd-out svg { max-width: 100%; height: auto; }
    .mmd-error { color: #b42318; font-size: 13px; margin-bottom: 8px; text-align: left; }
    pre.mermaid-src, pre.mermaid {
      padding: 12px;
      background: var(--card);
      border: 1px solid var(--line);
      font-family: "JetBrains Mono", Consolas, monospace;
      overflow-x: auto;
    }
  </style>
</head>
<body>
${bodyMarkup}
${resizeScript}
</body>
</html>`;
}
