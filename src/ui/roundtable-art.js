// Deterministic pixel scenery. Repaint only when the viewport or the cast changes.
import { paintPortraits, portrait } from "./roundtable-portraits.js";
import { esc, tr } from "./terminal-flow.js";

const random = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function grid(cv, w, h, k, seed = 499) {
  cv.width = w;
  cv.height = h;
  cv.style.width = w * k + "px";
  cv.style.height = h * k + "px";
  const c = cv.getContext("2d"),
    rng = random(seed),
    int = (n) => Math.floor(rng() * n);
  function box(x, y, u, v, col) {
    c.fillStyle = col;
    c.fillRect(Math.round(x), Math.round(y), Math.round(u), Math.round(v));
  }
  const dot = (x, y, col) => box(x, y, 1, 1, col);
  function line(x, y, u, v, col) {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(u - x), Math.abs(v - y))));
    for (let j = 0; j <= n; j++) dot(x + ((u - x) * j) / n, y + ((v - y) * j) / n, col);
  }
  function oval(x, y, rx, ry, col) {
    for (let j = -ry; j <= ry; j++) {
      const a = Math.round(rx * Math.sqrt(1 - (j / ry) ** 2));
      box(x - a, y + j, a * 2 + 1, 1, col);
    }
  }
  function sky(colors, bottom = h) {
    for (let j = 0; j < colors.length; j++) {
      const a = Math.round((j * bottom) / colors.length),
        b = Math.round(((j + 1) * bottom) / colors.length);
      box(0, a, w, b - a, colors[j]);
      if (j) for (let i = 0; i < w; i += 2) dot(i, a, colors[j - 1]);
    }
  }
  function cloud(x, y, len, shade, lit) {
    const a = Array.from({ length: 7 }, () => [x + int(len), 2 + int(len / 8)]);
    for (const [u, r] of a) oval(u, y, r * 2, r, lit);
    for (const [u, r] of a) oval(u + 3, y + 2, r * 2, r, shade);
    box(x - 4, y, len + 10, 2, lit);
    box(x + 6, y + 4, len, 2, shade);
  }
  function ridge(y0, amp, bright, shade, snow, dark) {
    let x = -10,
      y = y0;
    while (x < w) {
      let dx = Math.max(12, Math.round(amp * (1 + rng()))),
        peak = x + Math.round(dx * (0.28 + rng() * 0.42)),
        top = y0 - amp * (0.38 + rng() * 0.65),
        end = y0 - int(amp * 0.25);
      const slope = (a, b, u, v) => b + ((v - b) * (i - a)) / (u - a);
      let i,
        jag = 0,
        split = peak;
      for (i = x; i < x + dx; i++) {
        jag = jag * 0.62 + rng() * 3 - 1.5;
        const height = Math.round((i < peak ? slope(x, y, peak, top) : slope(peak, top, x + dx, end)) + jag);
        box(i, height, 1, h - height, i < peak ? bright : shade);
        const depth = Math.max(0, amp * 0.7 - (height - top) * 0.82);
        box(i, height, 1, Math.round(depth * (rng() * 0.25 + 0.24)), i < peak ? snow : bright);
        if (int(3) === 0) {
          const len = depth * (rng() + 0.7);
          line(i, height, i + len * (i < peak ? -0.74 : 0.63), height + len, i < peak ? snow : dark);
        }
      }
      for (let j = 0; j < y0 - top; j++) {
        split += rng() * 0.8 - 0.63;
        box(split, top + j, int(j * 0.45 + 2) + 1, 1, j < amp * 0.3 ? snow : bright);
      }
      x += dx;
      y = end;
    }
  }
  function pine(x, y, r, col, lit) {
    box(x, y - r, 1, r, col);
    for (let j = 1; j < r; j++) {
      const a = Math.floor(j * 0.25 * (1 - (j % 4) * 0.14));
      box(x - a, y - r + j, a * 2 + 1, 1, col);
      if (j % 4 === 0) box(x - a, y - r + j, a, 1, lit);
    }
  }
  function star(x, y, r, col) {
    box(x - r, y, 2 * r + 1, 1, col);
    box(x, y - r - 1, 1, 2 * r + 3, col);
    if (r >= 3) box(x - 1, y - 1, 3, 3, col);
  }
  return { w, h, dot, box, oval, line, int, rng, sky, cloud, ridge, pine, star };
}
export function landscape(screen) {
  const k = Math.max(2, Math.ceil(screen.clientWidth / 1000));
  const { box, dot, sky, w, h, cloud, int, line, star, ridge, pine, oval } = grid(
    screen.querySelector(".panorama"),
    Math.ceil(screen.clientWidth / k),
    Math.ceil(screen.clientHeight / k),
    k,
  );
  sky([
    "#acdfff",
    "#b9e6ff",
    "#c8ecff",
    "#d4f3ff",
    "#e3f7ff",
    "#edfbff",
    "#f6feff",
    "#fff",
    "#fff",
    "#fff",
    "#fff",
    "#fff",
  ]);
  for (let i = 0; i < 20; i++) cloud(int(w), int(h * 0.47) + h * 0.07, 18 + int(53), "#f5fdff91", "#ffffffae");
  for (let i = 0; i < 29; i++) star(int(w), int(h * 0.69), int(3), "#fff");
  const base = h - 12;
  ridge(base - 18, Math.floor(h * 0.23), "#dbf2ff", "#acd8f6", "#ffffff", "#96c8ed");
  ridge(base - 8, Math.floor(h * 0.156), "#bedff6", "#79b5e0", "#f6fdff", "#6c9ed5");
  box(0, base - 8, w, 24, "#beeaff");
  for (let i = 0; i < 70; i++) box(int(w), base - 10 + int(19), int(43), 1, "#f6feff");
  const cx = Math.round(w * 0.27),
    y = h - 11;
  const white = "#faffff",
    navy = "#24558e",
    blue = "#548dc2",
    ice = "#aad9ef";
  const block = (x, b, u, v) => {
    box(x, b - v, u, v, blue);
    box(x, b - v, u * 0.64, v, ice);
    box(x - 1, b - v, u + 2, 2, white);
    box(x, b - v + 3, u, 2, navy);
    for (let j = 1; j < u; j += 3) dot(x + j, b - v + 3, j % 2 ? "#79faff" : "#fff2ae");
  };
  for (let j = -4; j <= 4; j++) block(cx + j * 14 - 8, y, 16, 9 + int(5));
  for (let j of [-1, 1]) {
    let x = cx + j * 38;
    box(x, y - 28, 1, 20, blue);
    dot(x, y - 29, "#fa6541");
    box(x - 2, y - 23, 5, 9, white);
    box(x - 2, y - 20, 5, 2, navy);
    block(x - 5, y, 10, 16);
  }
  oval(cx, y - 16, 23, 11, navy);
  oval(cx, y - 18, 22, 10, ice);
  oval(cx - 4, y - 19, 16, 9, white);
  box(cx - 25, y - 19, 50, 7, blue);
  box(cx - 24, y - 19, 48, 3, white);
  box(cx - 20, y - 15, 40, 1, "#66eeff");
  block(cx - 29, y, 58, 12);
  block(cx - 8, y + 2, 16, 10);
  for (let i = 0; i < 46; i++) {
    let x = int(w);
    if (Math.abs(x - cx) < 60) continue;
    block(x, y + 4, 4 + int(12), 5 + int(11));
  }
  for (let j = 0; j < w; j++) {
    const top = h - 3 - Math.round(Math.sin(j * 0.04) * 1.9 + (Math.abs(j - cx) < 30 ? 0 : int(5)));
    box(j, top, 1, 13, "#83c2e8");
    box(j, top, 1, 3, "#f5fdff");
  }
  for (let i = 0; i < 50; i++) {
    const x = int(w);
    if (Math.abs(x - cx) > 60) pine(x, h + int(5), 6 + int(13), navy, ice);
  }
}
export function banner(cv, i) {
  const k = 2,
    f = cv.parentNode;
  const { box, dot, sky, w, h, cloud, int, line, star, ridge, pine, oval } = grid(
    cv,
    Math.ceil(f.clientWidth / k),
    Math.ceil(f.clientHeight / k),
    k,
    762 + i,
  );
  const x = w - 43,
    b = h - 8;
  const palette = [
    ["#3473c2", "#479adb", "#6ec5ef", "#aaedff", "#fff8dd", "#d1f4ff"],
    ["#b979b0", "#e48a9d", "#ffb487", "#ffcf95", "#fff0c4", "#ffceb2"],
    ["#136c88", "#279f9b", "#66cabc", "#b4f0c9", "#fffcdc", "#c0ede2"],
  ][i];
  sky(palette, h);
  oval(x + 9, 15, 11, 11, i === 2 ? "#e1ffef" : "#fff9cf");
  for (let j = 0; j < 6; j++) cloud(w - 104 + int(87), 6 + int(15), 12 + int(16), "#ffffff5e", "#ffffff86");
  if (i === 0) {
    ridge(h - 7, 18, "#99d9ec", "#4e91c9", "#fff", "#3374ab");
    const tower = (u, len, r) => {
      let a = b - len;
      box(u - r, a, 2 * r + 1, len, "#254782");
      box(u - r, a, r + 1, len, "#d9f2ff");
      for (let k = 0; k < r * 2 + 3; k++)
        box(u - Math.floor(k * 0.45), a - r * 2 - 2 + k, Math.floor(k * 0.45) * 2 + 1, 1, "#194987");
      box(u - r - 1, a, 2 * r + 3, 1, "#d6f5ff");
      for (let k = 3; k < len; k += 4) {
        box(u - r + 1, a + k, 1, 2, "#3675a3");
        dot(u + 1, a + k, "#ffdd93");
      }
    };
    for (let j = -6; j <= 6; j++) tower(x + j * 5, 7 + int(7), 2 + int(2));
    tower(x - 14, 17, 3);
    tower(x + 9, 21, 2);
    tower(x, Math.min(b - 12, 27), 4);
    line(x, b - 38, x, b - 31, "#254782");
    box(x + 1, b - 38, 5, 2, "#e95d5c");
    box(w - 95, b - 1, 95, 9, "#1b4989");
    for (let j = 0; j < 42; j++) box(w - 90 + int(87), b + int(8), int(9), 1, "#79b6d5");
  } else if (i === 1) {
    ridge(h - 10, 13, "#f9bb9b", "#966393", "#ffe1ba", "#82517d");
    box(0, h - 9, w, 10, "#dc8092");
    for (let j = 0; j < 30; j++) box(w - 70 + int(66), h - int(10), int(9), 1, "#ffcf8a");
    for (let j of [-1, 1]) {
      box(x + j * 11, 15, 4, 26, "#682f47");
      box(x + j * 11, 16, 2, 18, "#ec5a36");
      box(x + j * 11 - 1, 33, 6, 6, "#402a4d");
      for (let m = 0; m < 6; m++) box(x + 2 + j * (15 + m), 12 - Math.floor(m * 0.52), 2, 3, "#3d2448");
    }
    box(x - 14, 12, 34, 3, "#35264b");
    box(x - 14, 15, 34, 2, "#b3372a");
    box(x - 15, 20, 35, 2, "#922e2f");
    box(x + 1, 16, 3, 5, "#4c3146");
    for (let j = 0; j < 32; j++) {
      const u = j % 2 ? w - 8 - int(12) : x - 25 - int(35);
      oval(u, h - int(17), int(7), 2 + int(4), j % 3 ? "#713559" : "#472654");
    }
  } else {
    ridge(h - 10, 11, "#7cc4b5", "#428d95", "#c2eed9", "#39869c");
    box(0, b, w, 12, "#4baba2");
    for (let j = 0; j < 48; j++) pine(w - 103 + int(100), b + 1, 7 + int(16), "#186176", "#3c9b91");
    box(x - 6, b - 21, 13, 21, "#184663");
    box(x - 5, b - 21, 5, 21, "#397587");
    for (let a = 0; a < 13; a++) box(x - Math.floor(a * 0.62), b - 33 + a, Math.floor(a * 0.62) * 2 + 1, 1, "#153a55");
    box(x - 7, b - 22, 15, 2, "#8ad9b8");
    oval(x, b - 14, 4, 4, "#ffe9a4");
    line(x, b - 17, x, b - 14, "#49756f");
    line(x, b - 14, x + 2, b - 13, "#49756f");
    for (let j = 0; j < 31; j++) box(w - 92 + int(90), b + 1 + int(8), int(9), 1, j % 2 ? "#a8edce" : "#246c81");
    for (let j = 0; j < 8; j++) pine(w - int(26), h, 16 + int(25), "#0e4159", "#196177");
  }
  for (let j = 0; j < 4; j++) star(w - 20 - int(60), 5 + int(15), 1, "white");
}
export function globe(cv, size) {
  const k = 2,
    r = Math.floor(size / (2 * k)),
    n = 2 * r + 3;
  const { dot, int, line } = grid(cv, n, n, k, 43);
  const ocean = ["#123575", "#114993", "#125fb5", "#1f80d2", "#299fe0", "#55d7f9", "#a5f7ff"];
  const land = ["#125b88", "#147da1", "#1dacbc", "#43d0c9", "#88ebd4", "#c7ffe3", "#effff5"];
  const clouds = ["#5d9ccc", "#81b7dc", "#9fdcf5", "#c9f0ff", "#eaffff", "#fff", "#fff"];
  const sin = Math.sin,
    cos = Math.cos;
  for (let j = -r; j <= r; j++)
    for (let i = -r; i <= r; i++) {
      const u = i / r,
        v = j / r,
        d = u * u + v * v;
      if (d > 1) continue;
      const z = Math.sqrt(1 - d),
        a = Math.atan2(u, z) + 0.3,
        b = Math.asin(v);
      const field =
        sin(4 * a - 2 * b) +
        0.75 * sin(7 * b + a) +
        0.6 * cos(10 * a + 6 * b) +
        0.45 * sin(19 * a - 3 * b) * cos(9 * b) +
        0.18 * cos(39 * a + 31 * b) +
        int(12) / 22;
      const vapor =
        sin(22 * b + sin(5 * a + b * 3) * 2 + sin(9 * a - 3 * b)) + 0.48 * cos(10 * b - 9 * a) + int(9) / 11;
      let colors = field > 1.05 ? land : ocean;
      if (vapor > 1.57 || Math.abs(b) > 1.22 + sin(9 * a) * 0.1) colors = clouds;
      const shade = Math.max(
        0,
        Math.min(6, Math.floor(2.85 - 1.25 * u - 1.7 * v + z * 0.35 + ((j + i) % 2) * 0.19 + int(5) * 0.09)),
      );
      let color = colors[shade];
      if (d > 0.9) color = d > 0.967 ? "#edffff" : shade > 2 ? "#89f2ff" : "#32c0ea";
      dot(i + r + 1, j + r + 1, color);
    }
}

function seat(row, x, y, size, lead) {
  const model = row.identity;
  const sprite = portrait(model, true) || '<b class="initial">' + esc(model.name.slice(0, 2)) + "</b>";
  const caption = lead
    ? "<strong>" + esc(model.name) + " · " + tr("主导", "Lead") + "</strong>"
    : "<span>" + esc(model.name) + "</span><small>" + esc(row.name) + "</small>";
  const alert = row.state === "waiting" || row.state === "failed";
  return (
    '<button class="st-seat seat ' +
    (lead ? "leader " : "") +
    (alert ? "alert" : "") +
    '" data-stream="' +
    esc(row.key) +
    '" title="' +
    esc(row.tip) +
    '" style="left:' +
    x +
    "px;top:" +
    y +
    "px;--size:" +
    size +
    'px">' +
    (lead ? '<canvas class="earth" aria-hidden="true"></canvas>' : "") +
    sprite +
    caption +
    "</button>"
  );
}

export function constellation(realm, lead, rows) {
  const w = realm.clientWidth,
    h = realm.clientHeight;
  const cx = Math.round(w / 2),
    cy = Math.round(h * 0.563),
    r = Math.round(Math.min(w * 0.156, h * 0.176));
  let art = '<svg class="lines" aria-hidden="true" fill="none"><g transform="translate(' + cx + " " + cy + ')">';
  const ring = (r, col, thick = 1, dash = "none") =>
    '<circle r="' + r + '" stroke="' + col + '" stroke-width="' + thick + '" stroke-dasharray="' + dash + '"/>';
  art += ring(r + 6, "#ffffff", 2) + ring(r + 10, "#3588b2a6") + ring(r + 25, "#fff", 1.5) + ring(r + 26, "#4793bc57");
  for (const ang of [-32, 32]) {
    art +=
      '<ellipse rx="' +
      r * 1.83 +
      '" ry="' +
      r * 0.78 +
      '" stroke="#368aaf59" transform="rotate(' +
      ang +
      ')"/><ellipse rx="' +
      (r * 1.83 + 4) +
      '" ry="' +
      (r * 0.78 + 3) +
      '" stroke="#ffffffcc" transform="rotate(' +
      ang +
      ')"/>';
  }
  art += '<g class="rolling">';
  for (let j = 0; j < 100; j++) {
    art +=
      '<path transform="rotate(' +
      3.6 * j +
      ')" d="M0 ' +
      (r + 13) +
      "v" +
      (j % 5 ? 3 : 8) +
      '" stroke="' +
      (j % 5 ? "#4286b3a8" : "#1c6098") +
      '"/>';
  }
  art += "</g>";
  for (let j = 0; j < 8; j++) {
    art +=
      '<g transform="rotate(' +
      j * 45 +
      ") translate(0 " +
      (r + 25) +
      ')"><path d="M0 -11 5 0 0 11 -5 0Z" stroke="#ae893c" fill="#fff"/><path d="M0 -6 2.5 0 0 6 -2.5 0Z" fill="#c69646"/></g>';
  }

  const dims = Math.round(Math.min(w * 0.209, h * 0.204));
  let html = seat(lead, cx, cy, Math.round(r * 1.58), true);
  const places =
    rows.length === 5
      ? [
          [0.193, 0.266],
          [0.807, 0.266],
          [0.5, 0.165],
          [0.174, 0.772],
          [0.826, 0.772],
        ]
      : rows.length === 4
        ? [
            [0.197, 0.245],
            [0.803, 0.245],
            [0.18, 0.768],
            [0.82, 0.768],
          ]
        : rows.length === 3
          ? [
              [0.5, 0.165],
              [0.19, 0.66],
              [0.81, 0.66],
            ]
          : rows.length === 2
            ? [
                [0.17, 0.4],
                [0.83, 0.4],
              ]
            : [[0.18, 0.45]];
  rows.forEach((row, j) => {
    const [u, v] = places[j],
      x = Math.round(w * u),
      y = Math.round(h * v),
      dx = x - cx,
      dy = y - cy - 10,
      rad = Math.atan2(dy, dx);
    const ax = Math.cos(rad) * (r + 5),
      ay = Math.sin(rad) * (r + 5);
    const path =
      "M" + dx + " " + dy + " Q" + (Math.abs(dx) < 3 ? 0 : dx * 0.83) + " " + dy * 0.35 + " " + ax + " " + ay;
    const wait = row.state === "waiting" || row.state === "failed";
    art +=
      '<path d="' +
      path +
      '" stroke="#ffffffed" stroke-width="4"/><path d="' +
      path +
      '" stroke="' +
      (wait ? "#b57518" : "#2888c1") +
      '" stroke-width="1.4" ' +
      (wait ? 'stroke-dasharray="4 3"' : "") +
      "/>" +
      (row.state !== "running"
        ? ""
        : '<path class="ray" d="' +
          path +
          '" pathLength="100" stroke="#0076ca" stroke-width="4" style="animation-delay:-' +
          j * 0.98 +
          's"/>') +
      '<circle cx="' +
      ax +
      '" cy="' +
      ay +
      '" r="3.5" stroke="#fff" fill="' +
      (wait ? "#e59929" : "#1880bc") +
      '"/>';
    html += seat(row, x, y, dims, false);
  });
  realm.innerHTML = art + "</g></svg>" + html;
  globe(realm.querySelector(".earth"), 2 * r);
  paintPortraits(realm);
}
