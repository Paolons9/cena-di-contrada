// Biglietto con la grafica della prevendita cartacea (modello "CdC_Prevendita 2026").
// In alto il biglietto compilato (matrice a sinistra, biglietto a destra), sotto QR, posto e cartina.
// Usato per il PDF scaricabile, la mail e la schermata finale (online e tablet).
const fs = require("fs");
const path = require("path");
const QRCode = require("qrcode");
const { Resvg } = require("@resvg/resvg-js");
const { mapPng } = require("./mapimg");

const TEMPLATE = fs.readFileSync(path.join(__dirname, "assets", "biglietto-modello.svg"), "utf8");
const FONTS = ["BaiJamjuree-Regular.ttf", "BaiJamjuree-SemiBold.ttf", "BaiJamjuree-Bold.ttf", "DejaVuSans-Bold.ttf"].map(f => path.join(__dirname, "fonts", f));
const BLU = "#014876";
const W = 697.323, CARD_H = 300.472, H = 830;
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// riquadri del modello (coordinate in punti, misurate sul PDF)
const BOX = {
  matrice: { intero: [52, 202.6], omaggio: [123, 202.6], ridotto: [194, 202.6] },
  biglietto: { intero: [277.5, 235.7], omaggio: [348.5, 235.7], ridotto: [419.5, 235.7] },
  lattosio: [185.3, 249.4], celiaco: [107.7, 267.6],
};
const kind = id => (id === "intero" ? "intero" : id === "ridotto" ? "ridotto" : "omaggio");

// testo che non deve uscire dalla riga tratteggiata: riduce il corpo se serve
const fit = (s, max, size) => Math.min(size, (max / Math.max(String(s).length, 1)) * 1.9);

// segno di spunta blu dentro un riquadro
const tick = ([cx, cy], r) => `<path d="M${cx - r} ${cy} L${cx - r * 0.3} ${cy + r * 0.75} L${cx + r} ${cy - r * 0.8}" fill="none" stroke="${BLU}" stroke-width="${r * 0.42}" stroke-linecap="round" stroke-linejoin="round"/>`;

async function ticketSvg(b, s, i, n) {
  const [table, seat] = s.id.split("-");
  const full = (s.guest || b.name || "").trim();
  const sp = full.indexOf(" ");
  const nome = sp > 0 ? full.slice(0, sp) : full, cognome = sp > 0 ? full.slice(sp + 1) : "";
  const k = kind(s.ticketId);
  const line = (x, y, txt, max) => txt ? `<text x="${x}" y="${y}" font-size="${fit(txt, max, 12.5).toFixed(1)}" font-weight="600" fill="${BLU}">${esc(txt)}</text>` : "";
  const qr = await QRCode.toDataURL(b.code, { margin: 1, width: 600, color: { dark: BLU, light: "#ffffff" } });
  const map = "data:image/png;base64," + mapPng([s.id], 700).toString("base64");
  const top = CARD_H + 18;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Bai Jamjuree">
  <rect width="${W}" height="${H}" fill="#fff"/>
  ${TEMPLATE}
  <!-- codice nei riquadri in alto, a sinistra (matrice) e a destra (biglietto) -->
  <text x="153.6" y="47.5" font-size="12.5" font-weight="700" text-anchor="middle" fill="${BLU}" letter-spacing="1">${esc(b.code)}</text>
  <text x="618.7" y="47.5" font-size="12.5" font-weight="700" text-anchor="middle" fill="${BLU}" letter-spacing="1">${esc(b.code)}</text>
  ${line(74, 85, nome, 135)}
  ${line(97, 114, cognome, 112)}
  ${line(91, 143, b.phone || "", 118)}
  ${line(76, 171, `${table} · posto ${seat}`, 132)}
  ${tick(BOX.matrice[k], 9)}
  ${tick(BOX.biglietto[k], 9)}
  ${s.lat ? tick(BOX.lattosio, 5.5) : ""}
  ${s.cel ? tick(BOX.celiaco, 5.5) : ""}
  <!-- parte sotto: QR, posto e cartina -->
  <line x1="18" y1="${CARD_H + 6}" x2="${W - 18}" y2="${CARD_H + 6}" stroke="${BLU}" stroke-width="1" stroke-dasharray="2 4"/>
  <image x="28" y="${top + 6}" width="190" height="190" xlink:href="${qr}"/>
  <text x="123" y="${top + 218}" font-size="20" font-weight="700" text-anchor="middle" fill="${BLU}" letter-spacing="3">${esc(b.code)}</text>
  <text x="32" y="${top + 268}" font-size="27" font-weight="700" fill="${BLU}">Tavolo ${esc(table)}</text>
  <text x="32" y="${top + 300}" font-size="27" font-weight="700" fill="${BLU}">Posto ${esc(seat)}</text>
  <text x="32" y="${top + 330}" font-size="${fit(full, 300, 17).toFixed(1)}" font-weight="600" fill="#1d1d1b">${esc(full)}</text>
  <text x="32" y="${top + 352}" font-size="13" fill="#555">${esc(s.ticket)}${s.cel ? " · celiaco/a" : ""}${s.lat ? " · intollerante al lattosio" : ""}</text>
  <text x="32" y="${top + 400}" font-size="12" fill="#555">Biglietto ${i + 1} di ${n}</text>
  <text x="32" y="${top + 418}" font-size="12" fill="#555">Mostralo all'ingresso, dal telefono o stampato.</text>
  <text x="${W - 28 - 165}" y="${top + 16}" font-size="15" font-weight="700" text-anchor="middle" fill="${BLU}">Il tuo posto è qui</text>
  <image x="${W - 28 - 330}" y="${top + 26}" width="330" height="${H - top - 34}" preserveAspectRatio="xMidYMin meet" xlink:href="${map}"/>
</svg>`;
}

// PNG di un biglietto (scale 1 = 697 px di larghezza)
async function ticketPng(b, s, i, n, scale = 2) {
  const r = new Resvg(await ticketSvg(b, s, i, n), { fitTo: { mode: "width", value: Math.round(W * scale) }, font: { fontFiles: FONTS, loadSystemFonts: false, defaultFontFamily: "Bai Jamjuree" } });
  return r.render().asPng();
}

module.exports = { ticketSvg, ticketPng, TICKET_W: W, TICKET_H: H };
