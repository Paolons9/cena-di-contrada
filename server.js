"use strict";
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { Pool } = require("pg");
const LAYOUT = require("./public/layout.js");
const QRCode = require("qrcode");
const nodemailer = require("nodemailer");
const PDFDocument = require("pdfkit");
const { mapPng } = require("./mapimg");
const { ticketPng } = require("./tickimg");

// ---------- Configurazione ----------
const env = process.env;
const PORT = Number(env.PORT || 3000);
const BASE_URL = (env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, "");
// Tipi di biglietto (prezzi 2026: intero 28 €, ridotto 15 €, bambini gratis). Sovrascrivibili con TICKETS_JSON.
const TICKETS = env.TICKETS_JSON ? JSON.parse(env.TICKETS_JSON) : [
  { id: "intero", label: "Intero", cents: 2800, online: true },
  { id: "ridotto", label: "Ridotto 6-10 anni", cents: 1500, online: true },
  { id: "bambino", label: "Bambino 0-5 anni", cents: 0, online: true },
  // omaggi: solo nella vendita da Gestione Contrada
  { id: "om_associazioni", label: "Omaggio Associazioni", cents: 0, online: false, portal: true },
  { id: "om_gruppi", label: "Omaggio Gruppi", cents: 0, online: false, portal: true },
  { id: "om_sponsor", label: "Omaggio Sponsor", cents: 0, online: false, portal: true },
  { id: "om_altro", label: "Omaggio Altro", cents: 0, online: false, portal: true },
  { id: "omaggio", label: "Omaggio", cents: 0, online: false, hidden: true },
];
const GROUP_PORTAL = "Contrada Pila", GROUP_DIRECT = env.DIRECT_GROUP || "Tabaccheria Lauri";
const groupName = g => (g === "Contrada" ? GROUP_PORTAL : g);
const ticketsFor = me => TICKETS.filter(t => !t.hidden && (t.online || (me && me.master && t.portal)));
const TICKET = Object.fromEntries(TICKETS.map(t => [t.id, t]));
const EVENT_NAME = env.EVENT_NAME || "Cena di Contrada";
const EVENT_WHEN = env.EVENT_WHEN || "Venerdì 13 agosto 2027";
// Giorno della cena: dopo, l'app dei contradaioli non mostra più i biglietti nella Home
const EVENT_DATE = env.EVENT_DATE || "2027-08-13";
const MAX_SEATS = Number(env.MAX_SEATS_PER_ORDER || 10);
const CLOSES_AT = env.BOOKING_CLOSES_AT ? new Date(env.BOOKING_CLOSES_AT) : null;
const HOLD_MINUTES = 32; // la sessione Stripe scade dopo 30 minuti (minimo consentito)
const ADMIN_PASSWORD = env.ADMIN_PASSWORD || "";
const SESSION_SECRET = env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const ALLOW_UNPAID = env.ALLOW_UNPAID_RESERVATIONS === "1";
const stripe = env.STRIPE_SECRET_KEY ? require("stripe")(env.STRIPE_SECRET_KEY) : null;
const WEBHOOK_SECRET = env.STRIPE_WEBHOOK_SECRET || "";

// Email dei biglietti (SMTP, per esempio Gmail con password per le app).
const mailer = env.SMTP_HOST && env.SMTP_PASS ? nodemailer.createTransport({
  host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 465), secure: Number(env.SMTP_PORT || 465) === 465,
  auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
}) : null;
const MAIL_FROM = env.MAIL_FROM || env.SMTP_USER;

if (!env.DATABASE_URL) { console.error("DATABASE_URL mancante"); process.exit(1); }
if (!ADMIN_PASSWORD) console.warn("ATTENZIONE: ADMIN_PASSWORD non impostata, il pannello admin è disattivato.");

const pool = new Pool({
  connectionString: env.DATABASE_URL,
  ssl: /localhost|127\.0\.0\.1/.test(env.DATABASE_URL) ? false : { rejectUnauthorized: false },
  max: 5,
});

// Archivio di Gestione Soci, solo per cercare un socio per nome (sql/cerca-soci.sql). Senza, nella vendita il campo non c'è.
const sociPool = env.SOCI_ARCHIVIO_URL ? new Pool({
  connectionString: env.SOCI_ARCHIVIO_URL,
  ssl: /localhost|127\.0\.0\.1/.test(env.SOCI_ARCHIVIO_URL) ? false : { rejectUnauthorized: false },
  max: 2, connectionTimeoutMillis: 10e3,
}) : null;
if (sociPool) sociPool.on("error", e => console.error("Archivio soci:", e.message));
const cercaSoci = async (testo, uno = null) => (await sociPool.query(`SELECT * FROM area.cerca_soci($1, $2::int)`, [testo, uno])).rows;

// ---------- Database ----------
async function migrate() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bookings (
      id SERIAL PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      notes TEXT,
      source TEXT NOT NULL CHECK (source IN ('online','cartaceo')),
      status TEXT NOT NULL CHECK (status IN ('pending','paid','reserved','cancelled')),
      amount_cents INTEGER NOT NULL DEFAULT 0,
      stripe_session_id TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at TIMESTAMPTZ,
      paid_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS booking_seats (
      seat_id TEXT PRIMARY KEY,
      booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      ticket TEXT NOT NULL DEFAULT 'intero',
      price_cents INTEGER NOT NULL DEFAULT 0
    );
    ALTER TABLE booking_seats ADD COLUMN IF NOT EXISTS guest_name TEXT;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS ticket_sent_at TIMESTAMPTZ;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS pay_method TEXT;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS sold_by TEXT;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS sold_by_id INTEGER;
    UPDATE bookings SET pay_method = CASE WHEN source = 'online' THEN 'carta' ELSE 'contanti' END WHERE pay_method IS NULL;
    CREATE TABLE IF NOT EXISTS sellers (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      pass_hash TEXT NOT NULL,
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS sellers_name ON sellers (lower(name));
    ALTER TABLE sellers ADD COLUMN IF NOT EXISTS soci BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE booking_seats ADD COLUMN IF NOT EXISTS celiaco BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE booking_seats ADD COLUMN IF NOT EXISTS lattosio BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS sold_group TEXT;
    CREATE TABLE IF NOT EXISTS costs (
      id SERIAL PRIMARY KEY, voce TEXT NOT NULL, categoria TEXT, importo_cents INTEGER NOT NULL DEFAULT 0,
      data DATE, note TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS workers (
      id SERIAL PRIMARY KEY, nome TEXT NOT NULL, telefono TEXT, note TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE workers ADD COLUMN IF NOT EXISTS celiaco BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE workers ADD COLUMN IF NOT EXISTS lattosio BOOLEAN NOT NULL DEFAULT false;
    CREATE TABLE IF NOT EXISTS roles (id SERIAL PRIMARY KEY, nome TEXT NOT NULL, note TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS roles_nome ON roles (lower(nome));
    CREATE TABLE IF NOT EXISTS worker_roles (
      worker_id INTEGER NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
      role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
      PRIMARY KEY (worker_id, role_id)
    );
    -- a quali soci mostrare i biglietti nell'app dei contradaioli, oltre a chi ha la stessa email
    CREATE TABLE IF NOT EXISTS booking_soci (
      booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      numero INTEGER NOT NULL, nome TEXT NOT NULL, come TEXT NOT NULL CHECK (come IN ('vendita','codice')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (booking_id, numero)
    );
    CREATE INDEX IF NOT EXISTS booking_soci_numero ON booking_soci(numero);
    CREATE TABLE IF NOT EXISTS sala (id INTEGER PRIMARY KEY CHECK (id = 1), dati JSONB NOT NULL);
    CREATE INDEX IF NOT EXISTS booking_seats_booking ON booking_seats(booking_id);
    CREATE INDEX IF NOT EXISTS bookings_pending ON bookings(expires_at) WHERE status = 'pending';
  `);
  // serata e pianta per l'app: così la cartina è sempre quella di layout.js
  const fila = l => l.map(t => [t, LAYOUT.capacity(t)]);
  await pool.query(`INSERT INTO sala VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET dati = excluded.dati`, [JSON.stringify({
    evento: EVENT_NAME, quando: EVENT_WHEN, data: EVENT_DATE, url: BASE_URL, sinistra: fila(LAYOUT.LEFT), destra: fila(LAYOUT.RIGHT), orto: LAYOUT.ORTO_AFTER,
    tipi: Object.fromEntries(TICKETS.map(t => [t.id, t.label])),
    // con questi l'app vende gli stessi biglietti del sito, allo stesso prezzo (sql/app-vendita.sql)
    vendita: { biglietti: TICKETS.filter(t => t.online).map(t => ({ id: t.id, nome: t.label, centesimi: t.cents })), massimo: MAX_SEATS, chiude: CLOSES_AT } })]);
}

// Mostra i biglietti a un socio nell'app. Il nome si rilegge dall'archivio: dal tablet arriva solo il numero.
async function collegaSocio(bookingId, numero) {
  const [s] = Number.isInteger(numero) ? await cercaSoci("", numero) : [];
  if (!s) return null;
  await pool.query(`INSERT INTO booking_soci (booking_id, numero, nome, come) VALUES ($1, $2, $3, 'vendita') ON CONFLICT DO NOTHING`, [bookingId, s.numero, s.nome]);
  return s.nome;
}

// Libera i posti delle prenotazioni online non pagate e scadute.
async function purgeExpired(client = pool) {
  await client.query(`DELETE FROM bookings WHERE status = 'pending' AND expires_at < now()`);
}

const newCode = () => {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(crypto.randomBytes(10), b => A[b % A.length]).join("");
};

// Inserisce la prenotazione e blocca i posti in un'unica transazione.
// Se anche un solo posto è già preso, annulla tutto e restituisce i posti in conflitto.
async function createBooking({ seats, name, email, phone, notes, source, payMethod, soldBy, soldById, soldGroup, status, expiresAt }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await purgeExpired(client);
    const code = newCode();
    const amount = seats.reduce((a, s) => a + s.cents, 0);
    const { rows: [b] } = await client.query(
      `INSERT INTO bookings (code,name,email,phone,notes,source,status,amount_cents,expires_at,paid_at,pay_method,sold_by,sold_by_id,sold_group)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $7 = 'paid' THEN now() END, $10, $11, $12, $13) RETURNING id, code`,
      [code, name, email || null, phone || null, notes || null, source, status, amount, expiresAt || null, payMethod, soldBy || null, soldById || null, soldGroup || (source === "online" ? "Online" : null)]);
    const { rows } = await client.query(
      `INSERT INTO booking_seats (seat_id, booking_id, ticket, price_cents, guest_name, celiaco, lattosio)
       SELECT * FROM unnest($1::text[], array_fill($2::int, ARRAY[$5::int]), $3::text[], $4::int[], $6::text[], $7::bool[], $8::bool[])
       ON CONFLICT (seat_id) DO NOTHING RETURNING seat_id`,
      [seats.map(s => s.id), b.id, seats.map(s => s.ticket), seats.map(s => s.cents), seats.length, seats.map(s => s.guest || null),
       seats.map(s => !!s.cel), seats.map(s => !!s.lat)]);
    if (rows.length !== seats.length) {
      await client.query("ROLLBACK");
      const got = new Set(rows.map(r => r.seat_id));
      return { conflict: seats.map(s => s.id).filter(s => !got.has(s)) };
    }
    await client.query("COMMIT");
    return { id: b.id, code: b.code, amount };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

async function markPaid(bookingId, sessionId) {
  const { rowCount } = await pool.query(
    `UPDATE bookings SET status = 'paid', paid_at = now(), expires_at = NULL
     WHERE id = $1 AND stripe_session_id = $2 AND status = 'pending'`, [bookingId, sessionId]);
  if (rowCount) sendTicket(bookingId);
  if (!rowCount) {
    // Pagamento arrivato per una prenotazione che non è più in attesa: da controllare a mano.
    const { rows } = await pool.query(`SELECT status FROM bookings WHERE id = $1`, [bookingId]);
    if (!rows[0] || rows[0].status !== "paid")
      console.error(`PAGAMENTO DA VERIFICARE: sessione ${sessionId}, prenotazione ${bookingId}, stato ${rows[0]?.status || "eliminata"}`);
  }
}

// ---------- Utilità ----------
const clean = (v, max = 120) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const isOpen = () => !CLOSES_AT || Date.now() < CLOSES_AT.getTime();

// Accetta [{id:"5-3", ticket:"intero"}, ...] e restituisce i posti con il prezzo.
function parseSeats(list, max, allowed, needNames) {
  if (!Array.isArray(list) || !list.length) return { error: "Seleziona almeno un posto." };
  const seen = new Set(), seats = [];
  for (const item of list) {
    const id = String(item && item.id), t = TICKET[item && item.ticket];
    if (!LAYOUT.isSeat(id)) return { error: "Posto non valido." };
    if (!t || !allowed(t)) return { error: "Tipo di biglietto non valido." };
    if (seen.has(id)) continue;
    const guest = clean(item.guest, 80);
    if (needNames && guest.length < 2) return { error: `Scrivi il nome di chi siede al posto ${seatLabel(id)}.` };
    seen.add(id);
    seats.push({ id, ticket: t.id, cents: t.cents, guest, cel: !!item.cel, lat: !!item.lat });
  }
  if (max && seats.length > max) return { error: `Puoi prenotare al massimo ${max} posti per ordine.` };
  return { seats };
}

const hits = new Map();
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter(t => now - t < windowMs);
  arr.push(now);
  hits.set(key, arr);
  return arr.length > limit;
}
setInterval(() => { const now = Date.now(); for (const [k, a] of hits) if (!a.some(t => now - t < 3600e3)) hits.delete(k); }, 600e3).unref();

// Sessione admin: cookie firmato con scadenza. uid 0 = amministratore principale (ADMIN_PASSWORD), altri = venditori.
const ADMIN_USER = (env.ADMIN_USER || "admin").trim();
const sign = v => crypto.createHmac("sha256", SESSION_SECRET).update(v).digest("hex");
function adminToken(uid) { const v = uid + "." + (Date.now() + 12 * 3600e3); return v + "." + sign(v); }
const safeEq = (x, y) => { const a = Buffer.from(String(x)), b = Buffer.from(String(y)); return a.length === b.length && crypto.timingSafeEqual(a, b); };
function hashPass(pw) { const salt = crypto.randomBytes(16).toString("hex"); return salt + ":" + crypto.scryptSync(pw, salt, 32).toString("hex"); }
function checkPass(pw, stored) { const [salt, h] = String(stored).split(":"); return !!h && safeEq(crypto.scryptSync(pw, salt, 32).toString("hex"), h); }
async function getAdmin(req) {
  const m = /(?:^|;\s*)adm=([^;]+)/.exec(req.headers.cookie || "");
  if (!m || !ADMIN_PASSWORD) return null;
  const [uid, exp, sig] = decodeURIComponent(m[1]).split(".");
  if (!uid || !exp || !sig || Number(exp) < Date.now() || !safeEq(sig, sign(uid + "." + exp))) return null;
  if (uid === "0") return { id: 0, name: ADMIN_USER, master: false, group: GROUP_DIRECT };
  const g = uid[0] === "g";
  const { rows: [u] } = await pool.query(`SELECT id, name, soci FROM sellers WHERE id = $1 AND active`, [Number(g ? uid.slice(1) : uid)]);
  if (!u) return null;
  return { id: u.id, name: u.name, master: g, soci: g, group: g ? GROUP_PORTAL : GROUP_DIRECT, canMove: g };
}
const requireAdmin = (req, res, next) => getAdmin(req).then(u => {
  if (!u) return res.status(401).json({ error: "Accesso richiesto." });
  req.admin = u; next();
}, next);
const requireMaster = (req, res, next) => (req.admin?.master ? next() : res.status(403).json({ error: "Solo l'amministratore principale può farlo." }));
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------- App ----------
const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Referrer-Policy", "same-origin");
  res.set("X-Frame-Options", "DENY");
  next();
});

// Webhook Stripe: serve il corpo grezzo per verificare la firma.
app.post("/api/stripe/webhook", express.raw({ type: "application/json" }), wrap(async (req, res) => {
  if (!stripe || !WEBHOOK_SECRET) return res.status(400).send("Stripe non configurato");
  let event;
  try { event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"], WEBHOOK_SECRET); }
  catch (e) { return res.status(400).send("Firma non valida"); }
  const s = event.data.object;
  const bookingId = Number(s.metadata?.booking_id);
  if (bookingId) {
    if ((event.type === "checkout.session.completed" && s.payment_status === "paid") ||
        event.type === "checkout.session.async_payment_succeeded") {
      await markPaid(bookingId, s.id);
    } else if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
      await pool.query(`DELETE FROM bookings WHERE id = $1 AND stripe_session_id = $2 AND status = 'pending'`, [bookingId, s.id]);
    }
  }
  res.json({ received: true });
}));

app.use(express.json({ limit: "20kb" }));

// Stato pubblico della sala: solo quali posti sono occupati, nessun nome.
app.get("/api/seats", wrap(async (req, res) => {
  await purgeExpired();
  const { rows } = await pool.query(`SELECT seat_id FROM booking_seats`);
  res.set("Cache-Control", "no-store");
  res.json({
    event: EVENT_NAME, taken: rows.map(r => r.seat_id), tickets: TICKETS.filter(t => t.online), maxSeats: MAX_SEATS,
    open: isOpen(), closesAt: CLOSES_AT, payments: !!stripe, unpaidAllowed: !stripe && ALLOW_UNPAID,
  });
}));

app.post("/api/checkout", wrap(async (req, res) => {
  if (rateLimit("co:" + req.ip, 15, 600e3)) return res.status(429).json({ error: "Troppi tentativi, riprova tra qualche minuto." });
  if (!isOpen()) return res.status(403).json({ error: "Le prenotazioni online sono chiuse." });
  if (!stripe && !ALLOW_UNPAID) return res.status(503).json({ error: "I pagamenti online non sono ancora attivi." });
  const { seats, error } = parseSeats(req.body.seats, MAX_SEATS, t => t.online, true);
  if (error) return res.status(400).json({ error });
  if (!seats.some(s => s.cents > 0)) return res.status(400).json({ error: "Serve almeno un biglietto a pagamento per ordine." });
  // niente nome di chi prenota: la prenotazione prende il nome del primo commensale
  const name = seats[0].guest, email = clean(req.body.email, 160), phone = clean(req.body.phone, 40) || null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "Inserisci un'email valida: ti mandiamo lì i biglietti." });

  const status = stripe ? "pending" : "reserved";
  const expiresAt = stripe ? new Date(Date.now() + HOLD_MINUTES * 60e3) : null;
  const b = await createBooking({ seats, name, email, phone, source: "online", payMethod: "carta", status, expiresAt });
  if (b.conflict) return res.status(409).json({ error: "Alcuni posti sono appena stati presi da qualcun altro.", taken: b.conflict });
  if (!stripe) { sendTicket(b.id); return res.json({ url: `${BASE_URL}/grazie.html?code=${b.code}` }); }

  try {
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      locale: "it",
      customer_email: email,
      line_items: TICKETS.filter(t => t.cents > 0).map(t => {
        const mine = seats.filter(s => s.ticket === t.id);
        return mine.length && {
          quantity: mine.length,
          price_data: {
            currency: "eur",
            unit_amount: t.cents,
            product_data: { name: `${EVENT_NAME} - ${t.label}`, description: mine.map(s => seatLabel(s.id) + (s.guest ? " - " + s.guest : "")).join(", ").slice(0, 400) },
          },
        };
      }).filter(Boolean),
      custom_text: { submit: { message: "Posti: " + seats.map(s => seatLabel(s.id) + " (" + TICKET[s.ticket].label + ")").join(", ").slice(0, 900) } },
      metadata: { booking_id: String(b.id), code: b.code },
      payment_intent_data: { description: `${EVENT_NAME} - ${b.code}`, metadata: { booking_id: String(b.id), code: b.code } },
      expires_at: Math.floor(Date.now() / 1000) + 30 * 60 + 30,
      success_url: `${BASE_URL}/grazie.html?code=${b.code}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${BASE_URL}/?annulla=${b.code}`,
    });
    await pool.query(`UPDATE bookings SET stripe_session_id = $1 WHERE id = $2`, [session.id, b.id]);
    res.json({ url: session.url });
  } catch (e) {
    await pool.query(`DELETE FROM bookings WHERE id = $1`, [b.id]);
    console.error("Errore Stripe:", e.message);
    res.status(502).json({ error: "Il servizio di pagamento non risponde, riprova tra poco." });
  }
}));

// Chi torna indietro da Stripe senza pagare libera subito i posti.
app.post("/api/cancel", wrap(async (req, res) => {
  const code = clean(req.body.code, 20);
  const { rows: [b] } = await pool.query(`SELECT id, stripe_session_id FROM bookings WHERE code = $1 AND status = 'pending'`, [code]);
  if (b) {
    if (stripe && b.stripe_session_id) {
      try { await stripe.checkout.sessions.expire(b.stripe_session_id); }
      catch (e) {
        const s = await stripe.checkout.sessions.retrieve(b.stripe_session_id).catch(() => null);
        if (s && s.payment_status === "paid") { await markPaid(b.id, s.id); return res.json({ ok: true }); }
      }
    }
    await pool.query(`DELETE FROM bookings WHERE id = $1 AND status = 'pending'`, [b.id]);
  }
  res.json({ ok: true });
}));

// Riepilogo per la pagina di conferma. Il codice è casuale e fa da "biglietto".
app.get("/api/booking/:code", wrap(async (req, res) => {
  if (rateLimit("bk:" + req.ip, 60, 600e3)) return res.status(429).json({ error: "Troppi tentativi." });
  const code = clean(req.params.code, 20);
  let { rows: [b] } = await pool.query(`SELECT * FROM bookings WHERE code = $1`, [code]);
  if (!b) return res.status(404).json({ error: "Prenotazione non trovata o scaduta." });
  // Se il webhook è in ritardo, controlla direttamente con Stripe.
  if (b.status === "pending" && stripe && b.stripe_session_id && req.query.session_id === b.stripe_session_id) {
    const s = await stripe.checkout.sessions.retrieve(b.stripe_session_id).catch(() => null);
    if (s && s.payment_status === "paid") { await markPaid(b.id, s.id); b.status = "paid"; }
  }
  const t = await ticketData(b.id);
  res.set("Cache-Control", "no-store");
  res.json({ code: b.code, name: b.name, status: b.status, amountCents: b.amount_cents, event: EVENT_NAME, email: maskEmail(b.email),
    seats: t.seats, qr: await QRCode.toDataURL(b.code, { margin: 1, width: 400, color: { dark: "#1f4e79", light: "#ffffff" } }), emailSent: !!b.ticket_sent_at });
}));

async function ticketData(bookingId) {
  const { rows: [b] } = await pool.query(`SELECT * FROM bookings WHERE id = $1`, [bookingId]);
  const { rows } = await pool.query(`SELECT seat_id, ticket, guest_name, celiaco, lattosio FROM booking_seats WHERE booking_id = $1`, [bookingId]);
  const by = Object.fromEntries(rows.map(r => [r.seat_id, r]));
  const seats = sortSeats(rows.map(r => r.seat_id)).map(id => ({ id, ticketId: by[id].ticket, ticket: TICKET[by[id].ticket]?.label || by[id].ticket, guest: by[id].guest_name || "", cel: !!by[id].celiaco, lat: !!by[id].lattosio }));
  return { b, seats };
}
const maskEmail = e => (e ? e.replace(/^(.).*?(.)?@/, (m, a, z) => a + "•••" + (z || "") + "@") : "");
const escHtml = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Biglietto PDF: una pagina A4 per ogni persona, con la grafica della prevendita (tickimg.js).
async function ticketPdf(b, seats) {
  const pngs = [];
  for (let i = 0; i < seats.length; i++) pngs.push(await ticketPng(b, seats[i], i, seats.length, 3));
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 0, autoFirstPage: false, info: { Title: EVENT_NAME + " - " + b.code } });
    const out = []; doc.on("data", c => out.push(c)); doc.on("end", () => resolve(Buffer.concat(out))); doc.on("error", reject);
    pngs.forEach(png => {
      doc.addPage();
      const w = doc.page.width - 40;
      doc.image(png, 20, 20, { width: w });
    });
    doc.end();
  });
}

// Manda il biglietto per email una sola volta (se l'SMTP è configurato e c'è un indirizzo).
async function sendTicket(bookingId) {
  try {
    if (!mailer) return;
    const { rows: [lock] } = await pool.query(
      `UPDATE bookings SET ticket_sent_at = now() WHERE id = $1 AND ticket_sent_at IS NULL AND email IS NOT NULL
       AND status IN ('paid','reserved') RETURNING id`, [bookingId]);
    if (!lock) return;
    const { b, seats } = await ticketData(bookingId);
    const rowsHtml = seats.map(s => `<tr><td style="padding:6px 10px;border-bottom:1px solid #eee;color:#1f4e79"><b>Tavolo ${escHtml(s.id.split("-")[0])}</b>, posto ${escHtml(s.id.split("-")[1])}</td><td style="padding:6px 10px;border-bottom:1px solid #eee">${escHtml(s.guest)}</td><td style="padding:6px 10px;border-bottom:1px solid #eee;color:#666">${escHtml(s.ticket)}</td></tr>`).join("");
    const paidLine = b.status === "paid" ? `Totale pagato: <b>${(b.amount_cents / 100).toFixed(2).replace(".", ",")} €</b>` : "Prenotazione di prova (non pagata).";
    const pdf = await ticketPdf(b, seats);
    const imgs = [];
    for (let i = 0; i < seats.length; i++) imgs.push({ filename: `biglietto-${i + 1}.png`, content: await ticketPng(b, seats[i], i, seats.length, 1), cid: "tk" + i });
    await mailer.sendMail({
      from: MAIL_FROM, to: b.email,
      subject: `I tuoi biglietti - ${EVENT_NAME} (codice ${b.code})`,
      text: `Ciao ${b.name},\n\necco i tuoi biglietti per la ${EVENT_NAME}.\nCodice: ${b.code}\n\n` +
        seats.map(s => `${seatLabel(s.id)} - ${s.guest} (${s.ticket})`).join("\n") +
        `\n\nIn allegato i biglietti in PDF, da mostrare all'ingresso. Biglietto online: ${BASE_URL}/grazie.html?code=${b.code}`,
      html: `<div style="font-family:system-ui,Arial,sans-serif;max-width:560px;margin:auto;color:#1d1d1b">
        <div style="background:#1f4e79;color:#fff;border-radius:10px;padding:14px 16px;margin-bottom:12px"><b style="font-size:20px">${escHtml(EVENT_NAME)}</b><br><span style="font-size:13px">${escHtml(EVENT_WHEN)}</span></div>
        <p>Ciao ${escHtml(b.name)}, in allegato trovi i biglietti in PDF (uno per persona). All'ingresso basta mostrarli dal telefono o stampati.</p>
        <table style="width:100%;border-collapse:collapse;font-size:15px">${rowsHtml}</table>
        <p>${paidLine}</p>
        ${imgs.map((m, i) => `<p style="text-align:center;margin:14px 0"><img src="cid:${m.cid}" width="100%" style="max-width:560px;height:auto;border:1px solid #d7dee8;border-radius:8px" alt="Biglietto ${i + 1}: ${escHtml(seatLabel(seats[i].id))}"></p>`).join("")}
        <p style="color:#666;font-size:13px">Biglietto online: <a href="${BASE_URL}/grazie.html?code=${b.code}">${BASE_URL}/grazie.html?code=${b.code}</a></p></div>`,
      attachments: [...imgs, { filename: `biglietti-${b.code}.pdf`, content: pdf, contentType: "application/pdf" }],
    });
  } catch (e) {
    console.error("Invio biglietto fallito:", e.message);
    await pool.query(`UPDATE bookings SET ticket_sent_at = NULL WHERE id = $1`, [bookingId]).catch(() => {});
  }
}

// I posti pagati dall'app dei contradaioli: l'app scrive direttamente nell'archivio, l'email con il biglietto parte da qui
async function sendAppTickets() {
  if (!mailer) return;
  const { rows } = await pool.query(`SELECT id FROM bookings WHERE sold_group = 'App' AND status = 'paid' AND ticket_sent_at IS NULL AND email IS NOT NULL ORDER BY id LIMIT 5`);
  for (const b of rows) await sendTicket(b.id);
}

const seatLabel = id => "Tavolo " + id.replace("-", " posto ");
const sortSeats = a => a.sort((x, y) => { const [t1, n1] = x.split("-").map(Number), [t2, n2] = y.split("-").map(Number); return t1 - t2 || n1 - n2; });

// ---------- Admin (tablet) ----------
app.post("/api/admin/login", wrap(async (req, res) => {
  if (rateLimit("lg:" + req.ip, 10, 900e3)) return res.status(429).json({ error: "Troppi tentativi, riprova tra 15 minuti." });
  const user = clean(req.body.user, 60), pw = String(req.body.password || "");
  let uid = null;
  if (ADMIN_PASSWORD && user.toLowerCase() === ADMIN_USER.toLowerCase() && safeEq(pw, ADMIN_PASSWORD)) uid = 0;
  else if (ADMIN_PASSWORD && user) {
    const { rows: [u] } = await pool.query(`SELECT id, pass_hash FROM sellers WHERE lower(name) = lower($1) AND active`, [user]);
    if (u && checkPass(pw, u.pass_hash)) uid = u.id;
  }
  if (uid === null) return res.status(401).json({ error: "Utente o password errati." });
  res.cookie("adm", adminToken(uid), { httpOnly: true, sameSite: "strict", secure: req.secure, maxAge: 12 * 3600e3, path: "/" });
  res.json({ ok: true });
}));
// Accesso automatico da "Gestione Contrada" (app soci): link firmato con SSO_SECRET, valido 2 minuti.
// /admin/sso?u=<utente>&n=<nome>&t=<ms>&s=<hmac_sha256(SSO_SECRET, u|n|t) in hex>
const SSO_SECRET = env.SSO_SECRET || "";
const SOCI_URL = (env.SOCI_URL || "https://gestione-soci-contrada-pila.onrender.com").replace(/\/$/, "");
app.get("/admin/sso", wrap(async (req, res) => {
  const u = clean(req.query.u, 60).toLowerCase(), n = clean(req.query.n, 60), t = Number(req.query.t);
  const sig = String(req.query.s || "");
  if (!SSO_SECRET || !u || !n || !t || Math.abs(Date.now() - t) > 120e3 ||
      !safeEq(sig, crypto.createHmac("sha256", SSO_SECRET).update(`${u}|${n}|${t}`).digest("hex")))
    return res.status(401).send("Link non valido o scaduto: riaprilo da Gestione Contrada.");
  // chi arriva da Gestione Contrada ha la sezione completa (vendita + gestione) e vende come "Contrada"
  const { rows: [x] } = await pool.query(
    `INSERT INTO sellers (name, pass_hash, soci) VALUES ($1, $2, true) ON CONFLICT ((lower(name))) DO UPDATE SET soci = true RETURNING id, active`,
    [n, hashPass(crypto.randomBytes(18).toString("hex"))]);
  if (!x.active) return res.status(403).send("Il tuo accesso alla vendita è disattivato.");
  res.cookie("adm", adminToken("g" + x.id), { httpOnly: true, sameSite: "lax", secure: req.secure, maxAge: 12 * 3600e3, path: "/" });
  res.redirect("/admin");
}));
app.post("/api/admin/logout", (req, res) => { res.clearCookie("adm", { path: "/" }); res.json({ ok: true }); });

app.get("/api/admin/seats", requireAdmin, wrap(async (req, res) => {
  await purgeExpired();
  const { rows } = await pool.query(`
    SELECT s.seat_id, s.ticket, s.guest_name, b.code, b.name, b.email, b.phone, b.notes, b.source, b.status, b.created_at, b.pay_method, b.sold_by, b.sold_by_id, b.sold_group, s.price_cents, s.celiaco, s.lattosio
    FROM booking_seats s JOIN bookings b ON b.id = s.booking_id`);
  const { rows: legami } = req.admin.master ? await pool.query(`SELECT b.code, c.numero, c.nome FROM booking_soci c JOIN bookings b ON b.id = c.booking_id ORDER BY c.created_at`) : { rows: [] };
  const soci = {};
  for (const l of legami) (soci[l.code] ||= []).push({ numero: l.numero, nome: l.nome });
  const seats = {};
  const own = r => req.admin.master || r.sold_by_id === req.admin.id;
  for (const r of rows) seats[r.seat_id] = !own(r) ? { status: r.status, other: true, guest: r.guest_name || r.name, ticket: r.ticket, cel: r.celiaco, lat: r.lattosio } : { ticket: r.ticket, guest: r.guest_name, code: r.code, name: r.name, email: r.email, phone: r.phone, notes: r.notes, source: r.source, method: r.pay_method, seller: r.sold_by, sellerId: r.sold_by_id, group: groupName(r.sold_group || (r.source === "online" ? "Online" : GROUP_PORTAL)), cel: r.celiaco, lat: r.lattosio, cents: r.price_cents, status: r.status, at: r.created_at, soci: soci[r.code] };
  res.set("Cache-Control", "no-store");
  res.json({ seats, me: req.admin, cercaSoci: !!sociPool && req.admin.master, soci: SOCI_URL, tickets: ticketsFor(req.admin), allTickets: TICKETS, payments: !!stripe, mail: !!mailer, open: isOpen(), closesAt: CLOSES_AT });
}));

app.post("/api/admin/book", requireAdmin, wrap(async (req, res) => {
  const { seats, error } = parseSeats(req.body.seats, 0, t => ticketsFor(req.admin).includes(t), false);
  if (error) return res.status(400).json({ error });
  // dal tablet niente nome di chi compra né note: la prenotazione prende il nome del primo commensale
  const name = seats.map(s => s.guest).find(Boolean) || `Vendita ${req.admin.group}`;
  const email = clean(req.body.email, 160) || null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "L'email non sembra corretta: correggila o lasciala vuota." });
  // la tabaccheria (accesso diretto) incassa solo in contanti; SumUp solo da Gestione Contrada
  const payMethod = req.admin.master && req.body.method === "sumup" ? "sumup" : "contanti";
  const b = await createBooking({ seats, name, email, phone: clean(req.body.phone, 40) || null, notes: null,
    source: "cartaceo", payMethod, soldBy: req.admin.name, soldById: req.admin.id, soldGroup: req.admin.group, status: "paid" });
  if (b.conflict) return res.status(409).json({ error: "Posti già occupati: " + b.conflict.join(", "), taken: b.conflict });
  sendTicket(b.id);
  // la vendita è già fatta: se il socio non si collega, si riprova dal dettaglio del posto
  const chiesto = sociPool && req.admin.master && req.body.socio != null;
  const socio = chiesto ? await collegaSocio(b.id, req.body.socio).catch(e => { console.error("Socio non collegato:", e.message); return null; }) : null;
  res.json({ ok: true, code: b.code, socio, socioPerso: !!chiesto && !socio });
}));

// Soci cercati per nome: solo per chi entra da Gestione Contrada. La tabaccheria non vede l'elenco dei soci.
const requireSoci = [requireAdmin, requireMaster, (req, res, next) => (sociPool ? next() : res.status(503).json({ error: "Collegamento con i soci non configurato." }))];
app.get("/api/admin/soci", ...requireSoci, wrap(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ soci: await cercaSoci(clean(req.query.q, 60)) });
}));
app.post("/api/admin/socio", ...requireSoci, wrap(async (req, res) => {
  const { rows: [b] } = await pool.query(`SELECT id FROM bookings WHERE code = $1`, [clean(req.body.code, 20)]);
  if (!b) return res.status(404).json({ error: "Prenotazione non trovata." });
  if (req.body.togli) await pool.query(`DELETE FROM booking_soci WHERE booking_id = $1 AND numero = $2`, [b.id, Number(req.body.numero) || 0]);
  else if (!await collegaSocio(b.id, req.body.numero)) return res.status(404).json({ error: "Socio non trovato." });
  res.json({ ok: true });
}));

// Sposta una persona su un posto libero (solo da Gestione Contrada). Nome, biglietto, pagamento e intolleranze restano.
app.post("/api/admin/move", requireAdmin, wrap(async (req, res) => {
  if (!req.admin.canMove) return res.status(403).json({ error: "Spostare le persone tra i posti si fa solo da Gestione Contrada." });
  const from = String(req.body.from || ""), to = String(req.body.to || "");
  if (!LAYOUT.isSeat(to)) return res.status(400).json({ error: "Posto di destinazione non valido." });
  try {
    const { rows: [r] } = await pool.query(`UPDATE booking_seats SET seat_id = $2 WHERE seat_id = $1 RETURNING booking_id`, [from, to]);
    if (!r) return res.status(404).json({ error: "Il posto di partenza è già libero." });
    // il biglietto mandato per email ha il posto vecchio: si può rimandare
    await pool.query(`UPDATE bookings SET ticket_sent_at = NULL WHERE id = $1`, [r.booking_id]);
    console.log(`Spostamento ${from} -> ${to} (prenotazione ${r.booking_id}) da ${req.admin.name}`);
    res.json({ ok: true });
  } catch (e) {
    if (e.code === "23505") return res.status(409).json({ error: "Il posto scelto è già occupato." });
    throw e;
  }
}));

app.post("/api/admin/release", requireAdmin, wrap(async (req, res) => {
  const seat = String(req.body.seat || "");
  if (!req.admin.master) {
    const { rows: [o] } = await pool.query(`SELECT b.sold_by_id FROM booking_seats s JOIN bookings b ON b.id = s.booking_id WHERE s.seat_id = $1`, [seat]);
    if (o && o.sold_by_id !== req.admin.id) return res.status(403).json({ error: "Puoi liberare solo i posti che hai venduto tu. Chiedi all'amministratore." });
  }
  const { rows: [r] } = await pool.query(`DELETE FROM booking_seats WHERE seat_id = $1 RETURNING booking_id`, [seat]);
  if (r) await pool.query(
    `UPDATE bookings SET amount_cents = COALESCE((SELECT sum(price_cents) FROM booking_seats WHERE booking_id = $1), 0),
       status = CASE WHEN status <> 'pending' AND NOT EXISTS (SELECT 1 FROM booking_seats WHERE booking_id = $1) THEN 'cancelled' ELSE status END
     WHERE id = $1`, [r.booking_id]);
  res.json({ ok: true });
}));

app.post("/api/admin/guest", requireAdmin, wrap(async (req, res) => {
  await pool.query(`UPDATE booking_seats SET guest_name = $2, celiaco = $3, lattosio = $4 WHERE seat_id = $1`,
    [String(req.body.seat || ""), clean(req.body.guest, 80) || null, !!req.body.cel, !!req.body.lat]);
  res.json({ ok: true });
}));

app.post("/api/admin/resend", requireAdmin, wrap(async (req, res) => {
  if (!mailer) return res.status(400).json({ error: "Email non configurata sul server." });
  const { rows: [b] } = await pool.query(`UPDATE bookings SET ticket_sent_at = NULL WHERE code = $1 RETURNING id, email`, [clean(req.body.code, 20)]);
  if (!b || !b.email) return res.status(400).json({ error: "Questa prenotazione non ha un'email." });
  await sendTicket(b.id);
  res.json({ ok: true });
}));

app.get("/api/admin/sellers", requireAdmin, requireMaster, wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT id, name, active FROM sellers ORDER BY lower(name)`);
  res.json({ sellers: rows, master: ADMIN_USER });
}));
app.post("/api/admin/sellers", requireAdmin, requireMaster, wrap(async (req, res) => {
  const id = Number(req.body.id) || 0, name = clean(req.body.name, 60), pw = String(req.body.password || "");
  if (pw && pw.length < 6) return res.status(400).json({ error: "La password deve avere almeno 6 caratteri." });
  if (!id) {
    if (!name || !pw) return res.status(400).json({ error: "Servono nome e password." });
    if (name.toLowerCase() === ADMIN_USER.toLowerCase()) return res.status(400).json({ error: "Nome già usato." });
    const r = await pool.query(`INSERT INTO sellers (name, pass_hash) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id`, [name, hashPass(pw)]);
    if (!r.rowCount) return res.status(409).json({ error: "Esiste già un venditore con questo nome." });
    return res.json({ ok: true });
  }
  if (pw) await pool.query(`UPDATE sellers SET pass_hash = $2 WHERE id = $1`, [id, hashPass(pw)]);
  if (typeof req.body.active === "boolean") await pool.query(`UPDATE sellers SET active = $2 WHERE id = $1`, [id, req.body.active]);
  res.json({ ok: true });
}));

// ---------- Gestione (solo chi entra da Gestione Contrada o l'amministratore) ----------
const M = [requireAdmin, requireMaster];
const cents = v => Math.round(parseFloat(String(v ?? "").replace(",", ".")) * 100);

app.get("/api/admin/costs", ...M, wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT id, voce, categoria, importo_cents AS cents FROM costs ORDER BY lower(coalesce(categoria,'')), id`);
  res.json({ costs: rows });
}));
app.post("/api/admin/costs", ...M, wrap(async (req, res) => {
  const id = Number(req.body.id) || 0;
  if (req.body.delete) { await pool.query(`DELETE FROM costs WHERE id = $1`, [id]); return res.json({ ok: true }); }
  const voce = clean(req.body.voce, 120), c = cents(req.body.importo);
  if (!voce || !Number.isFinite(c)) return res.status(400).json({ error: "Servono voce e importo." });
  const v = [voce, clean(req.body.categoria, 60) || null, c];
  if (id) await pool.query(`UPDATE costs SET voce=$2, categoria=$3, importo_cents=$4 WHERE id=$1`, [id, ...v]);
  else await pool.query(`INSERT INTO costs (voce, categoria, importo_cents) VALUES ($1,$2,$3)`, v);
  res.json({ ok: true });
}));

app.get("/api/admin/workers", ...M, wrap(async (req, res) => {
  const [{ rows: workers }, { rows: roles }, { rows: links }] = await Promise.all([
    pool.query(`SELECT id, nome, celiaco AS cel, lattosio AS lat FROM workers ORDER BY lower(nome)`),
    pool.query(`SELECT id, nome, note FROM roles ORDER BY lower(nome)`),
    pool.query(`SELECT worker_id, role_id FROM worker_roles`)]);
  res.json({ workers, roles, links });
}));
app.post("/api/admin/workers", ...M, wrap(async (req, res) => {
  const id = Number(req.body.id) || 0;
  if (req.body.delete) { await pool.query(`DELETE FROM workers WHERE id = $1`, [id]); return res.json({ ok: true }); }
  const nome = clean(req.body.nome, 100);
  if (!nome) return res.status(400).json({ error: "Scrivi il nome." });
  const v = [nome, !!req.body.cel, !!req.body.lat];
  if (id) await pool.query(`UPDATE workers SET nome=$2, celiaco=$3, lattosio=$4 WHERE id=$1`, [id, ...v]);
  else await pool.query(`INSERT INTO workers (nome, celiaco, lattosio) VALUES ($1,$2,$3)`, v);
  res.json({ ok: true });
}));
app.post("/api/admin/roles", ...M, wrap(async (req, res) => {
  const id = Number(req.body.id) || 0;
  if (req.body.delete) { await pool.query(`DELETE FROM roles WHERE id = $1`, [id]); return res.json({ ok: true }); }
  if (req.body.assign !== undefined) {
    const w = Number(req.body.worker) || 0;
    if (req.body.assign) await pool.query(`INSERT INTO worker_roles VALUES ($1,$2) ON CONFLICT DO NOTHING`, [w, id]);
    else await pool.query(`DELETE FROM worker_roles WHERE worker_id=$1 AND role_id=$2`, [w, id]);
    return res.json({ ok: true });
  }
  const nome = clean(req.body.nome, 80);
  if (!nome) return res.status(400).json({ error: "Scrivi il nome del ruolo." });
  const r = id ? await pool.query(`UPDATE roles SET nome=$2 WHERE id=$1`, [id, nome])
    : await pool.query(`INSERT INTO roles (nome) VALUES ($1) ON CONFLICT DO NOTHING`, [nome]);
  if (!r.rowCount) return res.status(409).json({ error: "Esiste già un ruolo con questo nome." });
  res.json({ ok: true });
}));

// Tesserati dell'anno, letti da Gestione Contrada (solo nomi), con cache di 10 minuti.
let tessCache = { at: 0, year: 0, names: null, error: null };
app.get("/api/admin/tesserati", ...M, wrap(async (req, res) => {
  const year = Number(req.query.anno) || new Date(CLOSES_AT || Date.now()).getFullYear();
  if (!SSO_SECRET) return res.json({ year, names: null, error: "Collegamento con Gestione Contrada non configurato." });
  if (tessCache.year !== year || Date.now() - tessCache.at > (tessCache.error ? 30e3 : 600e3) || req.query.fresh) {
    const t = String(Date.now()), s = crypto.createHmac("sha256", SSO_SECRET).update(`tesserati|${year}|${t}`).digest("hex");
    try {
      const r = await fetch(`${SOCI_URL}/cena/tesserati?anno=${year}&t=${t}&s=${s}`, { signal: AbortSignal.timeout(60000) });
      if (!r.ok) throw new Error("Gestione Contrada ha risposto " + r.status);
      tessCache = { at: Date.now(), year, names: (await r.json()).nomi, error: null };
    } catch (e) { tessCache = { at: Date.now(), year, names: null, error: "Non riesco a leggere i tesserati da Gestione Contrada (forse si sta svegliando): riprova tra un minuto." }; }
  }
  res.json({ year, names: tessCache.names, error: tessCache.error });
}));

// Cartina delle intolleranze: celiaci e intolleranti al lattosio con colori diversi (occupati in grigio chiaro).
const INTOL = { cel: { fill: "#c77700", stroke: "#7a4900", text: "C" }, lat: { fill: "#6a3fb5", stroke: "#3d2170", text: "L" },
  both: { fill: "#b3261e", stroke: "#6e1611", text: "CL" }, occ: { fill: "#c9cdd3", stroke: "#9aa0a8" } };
app.get("/api/admin/intolleranze.png", ...M, wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT s.seat_id, s.celiaco, s.lattosio FROM booking_seats s JOIN bookings b ON b.id = s.booking_id WHERE b.status IN ('paid','reserved')`);
  const colors = {};
  for (const r of rows) colors[r.seat_id] = r.celiaco && r.lattosio ? INTOL.both : r.celiaco ? INTOL.cel : r.lattosio ? INTOL.lat : INTOL.occ;
  res.set("Content-Type", "image/png"); res.set("Cache-Control", "no-store");
  res.send(mapPng([], 900, colors));
}));

app.get("/api/admin/export.csv", requireAdmin, requireMaster, wrap(async (req, res) => {
  const { rows } = await pool.query(`
    SELECT s.seat_id, s.ticket, s.guest_name, s.price_cents, s.celiaco, s.lattosio, b.code, b.name, b.email, b.phone, b.pay_method, b.sold_group, b.status, b.created_at, b.notes
    FROM booking_seats s JOIN bookings b ON b.id = s.booking_id WHERE b.status <> 'pending'`);
  const order = sortSeats(rows.map(r => r.seat_id)), by = Object.fromEntries(rows.map(r => [r.seat_id, r]));
  const q = v => { let s = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  const lines = [["Tavolo", "Posto", "Nome sul posto", "Celiaco", "Intollerante lattosio", "Biglietto", "Quota €", "Stato", "Venduto da", "Pagamento", "Prenotato da", "Email", "Telefono", "Codice", "Data", "Note"].map(q).join(";")];
  for (const id of order) {
    const r = by[id], [t, n] = id.split("-");
    lines.push([t, n, r.guest_name, r.celiaco ? "sì" : "", r.lattosio ? "sì" : "", TICKET[r.ticket]?.label || r.ticket, (r.price_cents / 100).toFixed(2).replace(".", ","), STATUS_IT[r.status] || r.status,
      groupName(r.sold_group || (r.source === "online" ? "Online" : GROUP_PORTAL)), METHOD_IT[r.pay_method] || r.pay_method, r.name, r.email, r.phone, r.code, new Date(r.created_at).toLocaleString("it-IT", { timeZone: "Europe/Rome" }), r.notes].map(q).join(";"));
  }
  res.set("Content-Type", "text/csv; charset=utf-8");
  res.set("Content-Disposition", 'attachment; filename="posti-cena-di-contrada.csv"');
  res.send("\uFEFF" + lines.join("\r\n"));
}));

const STATUS_IT = { paid: "Pagato", reserved: "Prova (non pagato)", cancelled: "Annullata" };
const METHOD_IT = { carta: "Carta", contanti: "Contanti", sumup: "SumUp" };
const countTickets = csv => { const c = {}; for (const t of (csv || "").split(",")) c[t] = (c[t] || 0) + 1; return Object.entries(c).map(([k, n]) => n + " " + (TICKET[k]?.label || k)).join(", "); };

app.get("/api/booking/:code/map.png", wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT s.seat_id FROM booking_seats s JOIN bookings b ON b.id = s.booking_id
    WHERE b.code = $1 AND b.status IN ('paid','reserved')`, [String(req.params.code).toUpperCase().slice(0, 20)]);
  if (!rows.length) return res.status(404).send("Biglietto non trovato.");
  const only = String(req.query.seat || "");
  const ids = rows.map(r => r.seat_id).filter(id => !only || id === only);
  res.set("Content-Type", "image/png"); res.set("Cache-Control", "private, max-age=60");
  res.send(mapPng(ids.length ? ids : rows.map(r => r.seat_id), 700));
}));

// immagine del biglietto di una persona (n = posizione nella prenotazione, da 0)
app.get("/api/booking/:code/ticket.png", wrap(async (req, res) => {
  const { rows: [r] } = await pool.query(`SELECT id FROM bookings WHERE code = $1 AND status IN ('paid','reserved')`, [String(req.params.code).toUpperCase().slice(0, 20)]);
  if (!r) return res.status(404).send("Biglietto non trovato.");
  const { b, seats } = await ticketData(r.id);
  const i = Math.min(Math.max(parseInt(req.query.n, 10) || 0, 0), seats.length - 1);
  res.set("Content-Type", "image/png"); res.set("Cache-Control", "private, max-age=60");
  res.send(await ticketPng(b, seats[i], i, seats.length, 2));
}));

app.get("/api/booking/:code/pdf", wrap(async (req, res) => {
  const { rows: [r] } = await pool.query(`SELECT id FROM bookings WHERE code = $1 AND status IN ('paid','reserved')`, [String(req.params.code).toUpperCase().slice(0, 20)]);
  if (!r) return res.status(404).send("Biglietto non trovato.");
  const { b, seats } = await ticketData(r.id);
  res.set("Content-Type", "application/pdf");
  res.set("Content-Disposition", `inline; filename="biglietti-${b.code}.pdf"`);
  res.send(await ticketPdf(b, seats));
}));

app.get("/healthz", (req, res) => res.send("ok"));
app.get(["/vendita", "/tabaccheria"], (req, res) => res.sendFile(path.join(__dirname, "public", "admin.html")));
app.get("/gestione", (req, res) => res.sendFile(path.join(__dirname, "public", "gestione.html")));
app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"], maxAge: "5m" }));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: "Errore del server, riprova." });
});

migrate().then(() => {
  app.listen(PORT, () => console.log(`Pronto su ${BASE_URL} (pagamenti ${stripe ? "Stripe " + (/^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY) ? "LIVE" : "TEST") + (WEBHOOK_SECRET ? " con webhook" : " SENZA webhook") : "disattivati"}${ALLOW_UNPAID ? ", modalità prova" : ""}, email ${mailer ? "attive" : "disattivate"})`));
  const appTickets = () => sendAppTickets().catch(e => console.error(e.message));
  appTickets(); setInterval(appTickets, 600e3).unref();
  setInterval(() => purgeExpired().catch(e => console.error(e.message)), 60e3).unref();
}).catch(e => { console.error("Migrazione fallita:", e); process.exit(1); });
