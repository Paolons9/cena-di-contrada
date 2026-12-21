// Cartina semplificata della sala in PNG, con i posti di un biglietto evidenziati ("Il tuo posto è qui").
// Usata nella mail, nel PDF del biglietto e nella schermata di conferma del tablet.
const fs = require("fs");
const path = require("path");
const { Resvg } = require("@resvg/resvg-js");
const L = require("./public/layout.js");

const FONT = path.join(__dirname, "fonts", "DejaVuSans-Bold.ttf");
const scudo = "data:image/png;base64," + fs.readFileSync(path.join(__dirname, "public", "scudo.png")).toString("base64");
const C = 19, BENCH = 20, BOARD = 14, GAP = 12, W = 620, COLW = 258, LX = 22, RX = W - 22 - COLW;
const ROW = BENCH * 2 + BOARD + GAP;

function mapSvg(mine, label = "Il tuo posto è qui", colors = null) {
  const set = new Set(mine), tables = new Set(colors ? [] : mine.map(id => Number(id.split("-")[0])));
  let svg = "", y0 = 150, callout = null;
  const table = (t, x, y, alignRight) => {
    const n = L.capacity(t), half = n / 2, w = half * C, tx = alignRight ? x + COLW - w : x, hot = tables.has(t);
    svg += `<rect x="${tx - 3}" y="${y - 3}" width="${w + 6}" height="${BENCH * 2 + BOARD + 6}" rx="4" fill="${hot ? "#dfe8fb" : "#b9a27c"}" stroke="${hot ? "#1f4e79" : "none"}" stroke-width="3"/>`;
    svg += `<rect x="${tx}" y="${y + BENCH}" width="${w}" height="${BOARD}" fill="#fff"/><rect x="${tx}" y="${y + BENCH + 5}" width="${w}" height="4" fill="#8fb3dc"/>`;
    svg += `<text x="${tx + w / 2}" y="${y + BENCH + BOARD - 2}" font-size="12" text-anchor="middle" fill="#222">${t}</text>`;
    for (let i = 1; i <= n; i++) {
      const top = i <= half, k = top ? i - 1 : i - half - 1, sx = tx + k * C + 2, sy = top ? y + 2 : y + BENCH + BOARD + 2, id = t + "-" + i, me = set.has(id);
      const col = colors && colors[id];
      svg += `<rect x="${sx}" y="${sy}" width="${C - 4}" height="${BENCH - 4}" rx="2" fill="${col ? col.fill : me ? "#1f4e79" : "#e9f3e6"}" stroke="${col ? col.stroke : me ? "#0f2560" : "#9cb79a"}"/>`;
      if (col && col.text) svg += `<text x="${sx + (C - 4) / 2}" y="${sy + 12}" font-size="9" text-anchor="middle" fill="#fff">${col.text}</text>`;
      if (me && !colors) {
        svg += `<text x="${sx + (C - 4) / 2}" y="${sy + 12}" font-size="10" text-anchor="middle" fill="#fff">${i}</text>`;
        if (!callout) callout = { x: sx + (C - 4) / 2, y: top ? sy : sy + BENCH - 4, up: top, left: x < W / 2 };
      }
    }
  };
  let y = y0;
  for (const t of L.LEFT) { table(t, LX, y, false); y += ROW; }
  const H = Math.max(y, 0);
  y = y0;
  for (const t of L.RIGHT) {
    table(t, RX, y, true); y += ROW;
    if (t === L.ORTO_AFTER) { svg += `<rect x="${W - 90}" y="${y - 4}" width="70" height="18" rx="3" fill="#6b8f4e"/><text x="${W - 55}" y="${y + 9}" font-size="10" text-anchor="middle" fill="#fff">ORTO</text>`; y += 24; }
  }
  const bottom = Math.max(H, y) + 10, total = bottom + 70;
  let bubble = "";
  if (callout) {
    // in cima alla sala il fumetto coprirebbe il palco: lo mettiamo sotto il tavolo
    if (callout.up && callout.y - 50 < 150) { callout.y += BENCH * 2 + BOARD - 4; callout.up = false; }
    const bw = 190, bh = 34, bx = Math.min(Math.max(callout.x - bw / 2, 8), W - bw - 8), by = callout.up ? callout.y - bh - 16 : callout.y + 16;
    const ay = callout.up ? by + bh : by;
    bubble = `<g><rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="17" fill="#1f4e79" stroke="#fff" stroke-width="2"/>
      <path d="M${callout.x - 8} ${ay} L${callout.x} ${callout.up ? callout.y - 1 : callout.y + 1} L${callout.x + 8} ${ay} Z" fill="#1f4e79"/>
      <text x="${bx + bw / 2}" y="${by + 22}" font-size="15" text-anchor="middle" fill="#fff">${label}</text></g>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${total}" viewBox="0 0 ${W} ${total}" font-family="DejaVu Sans">
    <rect width="${W}" height="${total}" fill="#f4f1ea"/>
    <rect x="8" y="10" width="${W - 16}" height="${bottom}" fill="#8d8a84"/>
    <rect x="0" y="10" width="8" height="${bottom}" fill="#d8c7a3"/><rect x="${W - 8}" y="10" width="8" height="${bottom}" fill="#d8c7a3"/>
    <rect x="26" y="40" width="220" height="30" fill="#c8a76a"/><rect x="${W - 246}" y="40" width="220" height="30" fill="#c8a76a"/>
    <image x="${W / 2 - 45}" y="14" width="90" height="90" xlink:href="${scudo}"/>
    <rect x="${W / 2 - 150}" y="108" width="300" height="22" fill="#fff" stroke="#bbb"/>
    <text x="${W / 2}" y="124" font-size="11" text-anchor="middle" fill="#444">Tavolo del palco (non prenotabile)</text>
    ${svg}
    <path d="M${W / 2 - 90} ${bottom + 10} A90 50 0 0 1 ${W / 2 + 90} ${bottom + 10}" fill="none" stroke="#d8c7a3" stroke-width="14"/>
    <text x="${W / 2}" y="${bottom + 50}" font-size="13" text-anchor="middle" fill="#555">Arco · ingresso</text>
    ${bubble}</svg>`;
}

function mapPng(mine, width = 600, colors = null) {
  const r = new Resvg(mapSvg(mine, undefined, colors), { fitTo: { mode: "width", value: width }, font: { fontFiles: [FONT], loadSystemFonts: false, defaultFontFamily: "DejaVu Sans" } });
  return r.render().asPng();
}

module.exports = { mapSvg, mapPng };
