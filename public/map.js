// Disegna la cartina. state(id) restituisce le classi extra del posto.
// Disegna la cartina. Ogni tavolo è fatto di moduli da 8 (4 sedie per lato):
// piccolo = 2 moduli (8 + 8 sedie), grande = 3 moduli (12 + 12 sedie).
// Numerazione: lato superiore da sinistra 1..N/2, lato inferiore da sinistra N/2+1..N.
// state(id) restituisce le classi extra del posto.
function drawMap(el, state) {
  const L = LAYOUT;
  const chair = id => `<button class="seat ${state(id)}" data-id="${id}" aria-label="Tavolo ${id.replace("-", " posto ")}">${id.split("-")[1]}</button>`;
  const table = t => {
    const n = L.capacity(t), half = n / 2, mods = n / 8;
    let top = "", bot = "";
    for (let i = 1; i <= half; i++) top += chair(t + "-" + i);
    for (let i = half + 1; i <= n; i++) bot += chair(t + "-" + i);
    let board = "";
    for (let m = 0; m < mods; m++) board += `<span class="mod"></span>`;
    return `<div class="t m${mods}"><div class="side">${top}</div><div class="board">${board}<b>${t}</b></div><div class="side">${bot}</div></div>`;
  };
  const right = [];
  L.RIGHT.forEach(t => { right.push(table(t)); if (t === 24) right.push('<div class="orto">ORTO</div>'); });
  el.innerHTML = '<div class="col">' + L.LEFT.map(table).join("") + '</div><div class="col r">' + right.join("") + "</div>";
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
