// Disegna la sala come nel video: via lastricata tra due muri, mascherone e tavolo del palco in fondo,
// tavolate con tovaglia e panche sui due lati, arco d'ingresso dall'altra parte.
// Tavolo piccolo = 2 moduli (8 posti per panca), grande = 3 moduli (12 per panca).
// Numerazione: panca superiore da sinistra 1..N/2, panca inferiore da sinistra N/2+1..N.
// state(id) restituisce le classi extra del posto.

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
    `<div class="head"><div class="fence"></div><div class="mask"><img src="/scudo.png" alt="Scudo della contrada" width="110" height="110"></div><div class="fence"></div></div>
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
