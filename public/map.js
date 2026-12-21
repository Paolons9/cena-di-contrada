// Cartina della sala come nel video: via lastricata tra due muri, scudo e tavolo del palco in fondo,
// tavolate con tovaglia e panche sui due lati, arco d'ingresso dall'altra parte.
// Tavolo piccolo = 2 moduli (8 posti per panca), grande = 3 moduli (12 per panca).
// Numerazione: panca "superiore" 1..N/2, panca "inferiore" N/2+1..N.
// Due orientamenti: "v" (verticale, scudo in alto) e "h" (orizzontale, scudo a sinistra:
// è la stessa pianta ruotata di 90° in senso antiorario, adatta ai tablet in orizzontale).

function mapHTML(state, orient) {
  const L = LAYOUT;
  const seat = id => `<button class="seat ${state(id)}" data-id="${id}" aria-label="Tavolo ${id.replace("-", " posto ")}">${id.split("-")[1]}</button>`;
  const table = t => {
    const n = L.capacity(t), half = n / 2, mods = L.BIG.includes(t) ? 3 : 2;
    let a = "", b = "", board = "";
    for (let i = 1; i <= half; i++) a += seat(t + "-" + i);
    for (let i = half + 1; i <= n; i++) b += seat(t + "-" + i);
    for (let m = 0; m < mods; m++) board += `<span class="mod"></span>`;
    return `<div class="t m${mods}"><div class="bench">${a}</div><div class="board">${board}<b>${t}</b></div><div class="bench">${b}</div></div>`;
  };
  const right = [];
  L.RIGHT.forEach(t => { right.push(table(t)); if (t === L.ORTO_AFTER) right.push('<div class="orto">ORTO</div>'); });
  const head = `<div class="head"><div class="fence"></div><div class="mask"><img src="/scudo.png" alt="Scudo della contrada" width="107" height="110"></div><div class="fence"></div></div>
     <div class="palco"><div class="board"><b>Tavolo del palco · non prenotabile</b></div></div>`;
  const arch = `<div class="arch"><span>Arco · ingresso</span></div>`;
  if (orient === "h")
    return head + `<div class="street"><div class="col r">${right.join("")}</div><div class="aisle"></div><div class="col">${L.LEFT.map(table).join("")}</div></div>` + arch;
  return head + `<div class="street"><div class="col">${L.LEFT.map(table).join("")}</div><div class="aisle"></div><div class="col r">${right.join("")}</div></div>` + arch;
}

// Vista della cartina con zoom (pulsanti, pizzico a due dita, ctrl+rotella) e rotazione.
// el = .map dentro .scroll; state(id) = classi del posto.
function MapView(el, state) {
  const scroll = el.parentElement;
  const key = "cena-map-view";
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(key) || "{}"); } catch (e) {}
  const autoOrient = () => (innerWidth > innerHeight && innerWidth >= 820 ? "h" : "v");
  let orient = saved.orient || autoOrient(), userOrient = !!saved.orient, zoom = 1, fitted = true;

  function natural() {
    const z = el.style.zoom; el.style.zoom = 1;
    const w = el.scrollWidth, h = el.scrollHeight; el.style.zoom = z; return { w, h };
  }
  function fitZoom() {
    const { w, h } = natural();
    let z = (scroll.clientWidth - 6) / w;
    if (orient === "h") {
      const avH = innerHeight - scroll.getBoundingClientRect().top - window.scrollY * 0 - (document.querySelector(".bar")?.offsetHeight || 0) - 8;
      z = Math.min(z, Math.max(avH, 320) / h);
    }
    return Math.max(0.3, Math.min(1.5, z));
  }
  function apply(z, anchor) {
    const old = zoom; zoom = Math.max(0.3, Math.min(2.5, z));
    el.style.zoom = zoom;
    if (anchor && old) { // tiene fermo il punto tra le dita
      const r = zoom / old;
      scroll.scrollLeft = (scroll.scrollLeft + anchor.x) * r - anchor.x;
      window.scrollTo(window.scrollX, (window.scrollY + anchor.y) * r - anchor.y);
    }
    const lbl = ctl.querySelector(".zl"); if (lbl) lbl.textContent = Math.round(zoom * 100) + "%";
  }
  function render() {
    el.className = "map " + orient;
    el.innerHTML = mapHTML(state, orient);
    apply(fitted ? fitZoom() : zoom);
  }
  const ctl = document.createElement("div");
  ctl.className = "mapctl";
  ctl.innerHTML = `<button type="button" data-z="-" aria-label="Rimpicciolisci">−</button><span class="zl">100%</span><button type="button" data-z="+" aria-label="Ingrandisci">+</button><button type="button" data-z="fit">Adatta</button><button type="button" data-z="rot" title="Ruota la cartina">⟲ Ruota</button>`;
  scroll.parentElement.insertBefore(ctl, scroll);
  ctl.addEventListener("click", e => {
    const z = e.target.dataset.z; if (!z) return;
    if (z === "+") { fitted = false; apply(zoom * 1.25); }
    if (z === "-") { fitted = false; apply(zoom / 1.25); }
    if (z === "fit") { fitted = true; apply(fitZoom()); }
    if (z === "rot") { orient = orient === "h" ? "v" : "h"; userOrient = true; fitted = true; localStorage.setItem(key, JSON.stringify({ orient })); render(); }
  });
  let pinch = null;
  scroll.addEventListener("touchstart", e => {
    if (e.touches.length === 2) {
      const [a, b] = e.touches, r = scroll.getBoundingClientRect();
      pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), z: zoom, x: (a.clientX + b.clientX) / 2 - r.left, y: (a.clientY + b.clientY) / 2 };
    }
  }, { passive: true });
  scroll.addEventListener("touchmove", e => {
    if (pinch && e.touches.length === 2) {
      e.preventDefault();
      const [a, b] = e.touches, d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      fitted = false; apply(pinch.z * d / pinch.d, { x: pinch.x, y: pinch.y });
    }
  }, { passive: false });
  scroll.addEventListener("touchend", e => { if (e.touches.length < 2) pinch = null; });
  scroll.addEventListener("wheel", e => { if (e.ctrlKey) { e.preventDefault(); fitted = false; apply(zoom * (e.deltaY < 0 ? 1.1 : 0.9)); } }, { passive: false });
  addEventListener("resize", () => {
    if (!userOrient && autoOrient() !== orient) { orient = autoOrient(); render(); }
    else if (fitted) apply(fitZoom());
  });
  render();
  return {
    render,
    // ridisegna i posti mantenendo zoom e scorrimento
    refresh() { const sx = scroll.scrollLeft; el.innerHTML = mapHTML(state, orient); scroll.scrollLeft = sx; },
  };
}

const euro = c => (c / 100).toLocaleString("it-IT", { style: "currency", currency: "EUR" });
const seatName = id => "T" + id.replace("-", "/");
const seatLong = id => "Tavolo " + id.split("-")[0] + " · posto " + id.split("-")[1];
function fitBar() { const b = document.querySelector(".bar"); if (b) document.body.style.setProperty("--barh", b.offsetHeight + "px"); }
async function api(url, body) {
  const r = await fetch(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
  let j = {};
  try { j = await r.json(); } catch (e) {}
  if (!r.ok) { const err = new Error(j.error || "Errore di rete, riprova."); err.status = r.status; err.data = j; throw err; }
  return j;
}
