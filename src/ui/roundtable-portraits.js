import { tr, esc } from "./terminal-flow.js";

const names = ["GPT", "Claude", "Kimi", "Gemini", "DeepSeek", "MiMo"];
const atlas = new Image();
let atlasRequest;
function character(cv, id) {
  const node = cv.parentElement;
  const full = node.classList.contains("bigfig") || cv.closest(".st-seat");
  const pixels = node.classList.contains("bigfig") ? 512 : full ? 240 : 96;
  const sx = 512 * (id % 3),
    sy = 512 * Math.floor(id / 3);
  cv.width = pixels;
  cv.height = pixels;
  const ctx = cv.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  if (!atlas.naturalWidth) return;
  if (full) ctx.drawImage(atlas, sx, sy, 512, 512, 0, 0, pixels, pixels);
  else {
    const [x, y, size] = [
      [95, 0, 340],
      [99, 9, 315],
      [92, 0, 323],
      [98, 0, 330],
      [81, 0, 348],
      [86, 0, 326],
    ][id];
    ctx.drawImage(atlas, sx + x, sy + y, size, size, 0, 0, pixels, pixels);
  }
}

export function portrait(identity, full = false) {
  if (!identity || identity.index < 0) return "";
  return (
    '<canvas aria-hidden="true" class="rt-portrait' +
    (full ? " sprite" : "") +
    '" data-model="' +
    identity.index +
    '"></canvas>'
  );
}
export function paintPortraits(host) {
  // A running desktop hub can serve new UI modules without restarting live sessions.
  if (!atlasRequest && host.querySelector(".rt-portrait")) {
    atlasRequest = import("./roundtable-atlas.js")
      .then(({ default: url }) => { atlas.src = url; })
      .catch((error) => {
        atlasRequest = undefined;
        console.error("Unable to load roundtable portraits", error);
      });
  }
  if (!atlas.naturalWidth) return;
  host.querySelectorAll(".rt-portrait").forEach((el) => character(el, Number(el.dataset.model)));
}
atlas.addEventListener("load", () => paintPortraits(document));

export function gallery(initial = 0) {
  const dialog = document.createElement("dialog");
  dialog.className = "rt-gallery";
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  function show(i) {
    const desc = ["白龙", "橙花学者", "月下乐师", "双星彩猫", "鲸鱼娘", "兔耳信使"];
    const credit =
      i === 4
        ? '鲸鱼娘原设为上善无形，DeepSeek 女仆设定来自 <a href="https://www.bilibili.com/video/BV1tE9XBbErS/" target="_blank" rel="noopener">ZipZipPipe</a>。本角色像素改绘沿用 <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="noopener">CC BY-NC-SA 4.0</a>。'
        : i === 5
          ? '原设来自 <a href="https://www.bilibili.com/opus/1242097128919007239" target="_blank" rel="noopener">甶丶《娘化mimo》</a>，CC BY-NC。'
          : '原设来自 <a href="https://www.bilibili.com/video/BV1tE9XBbErS/" target="_blank" rel="noopener">ZipZipPipe《大AI和小AI们》</a>。';
    const title = names[i] + tr(" · " + desc[i], "");
    const content =
      '<div class="bigfig">' +
      portrait({ index: i }) +
      '</div><div class="gallery">' +
      names
        .map(
          (name, j) =>
            '<button aria-label="' +
            name +
            '" title="' +
            name +
            '" data-do="art' +
            j +
            '" aria-pressed="' +
            (i === j) +
            '">' +
            portrait({ index: j }) +
            "</button>",
        )
        .join("") +
      '</div><p class="credits">' +
      credit +
      '<br>非官方同人像素改绘，仅作非商业预览。<a href="https://github.com/shuaizenge/ai-girls/blob/main/NOTICE.md" target="_blank" rel="noopener">素材署名与使用说明</a></p>';

    dialog.innerHTML =
      "<header><strong>" +
      esc(title) +
      '</strong><button aria-label="' +
      tr("关闭", "Close") +
      '">×</button></header>' +
      content;
    dialog.onclick = (e) => {
      if (!(e.target instanceof Element)) return;
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.do) show(Number(b.dataset.do.slice(3)));
      else dialog.close();
    };
    paintPortraits(dialog);
  }
  show(initial);
  dialog.showModal();
}
