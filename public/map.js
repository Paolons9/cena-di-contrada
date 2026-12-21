// Disegna la cartina. state(id) restituisce le classi extra del posto.
function drawMap(el, state) {
  const L = LAYOUT, esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const table = t => {
    let seats = "";
    for (let n = 1; n <= L.capacity(t); n++) {
      const id = t + "-" + n;
      seats += `<button class="seat ${state(id)}" data-id="${id}" aria-label="Tavolo ${t} posto ${n}">${n}</button>`;
    }
    return `<div class="t"><h3>${t}. ${esc(L.NAMES[t].toUpperCase())}</h3><div class="g">${seats}</div></div>`;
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
