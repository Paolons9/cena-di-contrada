// Disegna la sala come nel video: via lastricata tra due muri, mascherone e tavolo del palco in fondo,
// tavolate con tovaglia e panche sui due lati, arco d'ingresso dall'altra parte.
// Tavolo piccolo = 2 moduli (8 posti per panca), grande = 3 moduli (12 per panca).
// Numerazione: panca superiore da sinistra 1..N/2, panca inferiore da sinistra N/2+1..N.
// state(id) restituisce le classi extra del posto.
const MASCHERONE = `<svg viewBox="0 0 120 100" class="maskface" aria-hidden="true">
  <rect x="2" y="2" width="116" height="96" rx="6" fill="#f4f6f8" stroke="#9fb6cc" stroke-width="2"/>
  <g fill="none" stroke="#7fa6c9" stroke-width="3" stroke-linecap="round">
    <path d="M14 30c6-14 18-18 26-10M106 30c-6-14-18-18-26-10M12 52c-6 10 0 22 10 20M108 52c6 10 0 22-10 20"/>
    <path d="M22 40c4-6 10-6 14 0M84 40c4-6 10-6 14 0M56 8c2 10 6 10 8 0"/>
  </g>
  <circle cx="40" cy="42" r="9" fill="#fff" stroke="#5d7f9e" stroke-width="2"/><circle cx="80" cy="42" r="9" fill="#fff" stroke="#5d7f9e" stroke-width="2"/>
  <circle cx="41" cy="43" r="3.5" fill="#33475b"/><circle cx="79" cy="43" r="3.5" fill="#33475b"/>
  <path d="M60 46v14" stroke="#7fa6c9" stroke-width="3"/>
  <ellipse cx="60" cy="74" rx="20" ry="11" fill="#5aa6dc"/><ellipse cx="60" cy="74" rx="14" ry="6" fill="#fff"/><ellipse cx="60" cy="79" rx="7" ry="4" fill="#d6283a"/>
</svg>`;
function drawMap(el, state) {
  const L = LAYOUT;
  const seat = id => `<button class="seat ${state(id)}" data-id="${id}" aria-label="Tavolo ${id.replace("-", " posto ")}">${id.split("-")[1]}</button>`;
  const table = t => {
    const n = L.capacity(t), half = n / 2, mods = n / 8;
    let top = "", bot = "", board = "";
    for (let i = 1; i <= half; i++) top += seat(t + "-" + i);
    for (let i = half + 1; i <= n; i++) bot += seat(t + "-" + i);
    for (let m = 0; m < mods; m++) board += `<span class="mod"></span>`;
    return `<div class="t m${mods}"><div class="bench">${top}</div><div class="board">${board}<b>${t}</b></div><div class="bench">${bot}</div></div>`;
  };
  const right = [];
  L.RIGHT.forEach(t => { right.push(table(t)); if (t === 24) right.push('<div class="orto">ORTO</div>'); });
  el.innerHTML =
    `<div class="head"><div class="fence"></div><div class="mask">${MASCHERONE}</div><div class="fence"></div></div>
     <div class="palco"><div class="board"><b>Tavolo del palco · non prenotabile</b></div></div>
     <div class="street"><div class="col">${L.LEFT.map(table).join("")}</div><div class="aisle"></div><div class="col r">${right.join("")}</div></div>
     <div class="arch"><span>Arco · ingresso</span></div>`;
}
const euro = c => (c / 100).toLocaleString("it-IT", { style: "currency", currency: "EUR" });
const seatName = id => "T" + id.replace("-", "/");
function fitBar() { const b = document.querySelector(".bar"); if (b) document.body.style.setProperty("--barh", b.offsetHeight + "px"); }
async function api(url, body) {
  const r = await fetch(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
  let j = {};
  try { j = await r.json(); } catch (e) {}
  if (!r.ok) { const err = new Error(j.error || "Errore di rete, riprova."); err.status = r.status; err.data = j; throw err; }
  return j;
}
