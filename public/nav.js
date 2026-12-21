// Barra in alto, nello stile di Gestione Contrada. me = { name, master }, soci = indirizzo di Gestione Contrada.
function topbar(el, me, soci) {
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const here = location.pathname + location.hash;
  const a = (href, t) => `<a href="${href}"${here === href ? ' class="on"' : ""}>${t}</a>`;
  const drop = (t, items) => `<div class="tendina"><button class="voce" type="button">${t} ▾</button><div class="pannello">${items.join("")}</div></div>`;
  const menu = me.master ? [
    a("/admin", "Vendita"),
    drop("Gestione", [a("/gestione#prenotati", "Lista prenotati"), a("/gestione#tavoli", "Tavoli"), a("/gestione#intolleranze", "Intolleranze"), '<a href="/api/admin/export.csv">Scarica Excel</a>']),
    drop("Statistiche", [a("/gestione#statistiche", "Statistiche"), a("/gestione#costi", "Costi"), a("/gestione#conto", "Conto economico")]),
    drop("Lavoratori", [a("/gestione#persone", "Persone"), a("/gestione#ruoli", "Ruoli")]),
  ].join("") : [a("/admin", "Vendita"), a("/gestione#prenotati", "Lista prenotati"), a("/gestione#tavoli", "Tavoli")].join("");
  el.innerHTML = `<div class="tb"><a class="tbt" href="/admin"><img src="/scudo.png" alt=""><span>Cena di Contrada${me.master ? "" : " · " + esc(me.group || "Vendita")}</span></a>
    <nav class="menu">${menu}${me.master && soci ? `<a class="sezione" href="${esc(soci)}">← Gestione Contrada</a>` : ""}<a href="#" data-esci>Esci</a></nav></div>`;
  el.querySelectorAll(".tendina .voce").forEach(b => b.onclick = e => {
    e.stopPropagation(); const t = b.parentElement, o = t.classList.contains("aperta");
    el.querySelectorAll(".tendina").forEach(x => x.classList.remove("aperta")); if (!o) t.classList.add("aperta");
  });
  document.addEventListener("click", () => el.querySelectorAll(".tendina").forEach(x => x.classList.remove("aperta")));
  el.querySelector("[data-esci]").onclick = async e => { e.preventDefault(); await fetch("/api/admin/logout", { method: "POST" }); location.href = "/admin"; };
}
