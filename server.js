"use strict";
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { Pool } = require("pg");
const LAYOUT = require("./public/layout.js");

// ---------- Configurazione ----------
const env = process.env;
const PORT = Number(env.PORT || 3000);
const BASE_URL = (env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, "");
// Tipi di biglietto (prezzi 2026: intero 28 €, ridotto 15 €, bambini gratis). Sovrascrivibili con TICKETS_JSON.
const TICKETS = env.TICKETS_JSON ? JSON.parse(env.TICKETS_JSON) : [
  { id: "intero", label: "Intero", cents: 2800, online: true },
  { id: "ridotto", label: "Ridotto 6-10 anni", cents: 1500, online: true },
  { id: "bambino", label: "Bambino 0-5 anni", cents: 0, online: true },
  { id: "omaggio", label: "Omaggio", cents: 0, online: false },
];
const TICKET = Object.fromEntries(TICKETS.map(t => [t.id, t]));
const EVENT_NAME = env.EVENT_NAME || "Cena di Contrada";
const MAX_SEATS = Number(env.MAX_SEATS_PER_ORDER || 10);
const CLOSES_AT = env.BOOKING_CLOSES_AT ? new Date(env.BOOKING_CLOSES_AT) : null;
const HOLD_MINUTES = 32; // la sessione Stripe scade dopo 30 minuti (minimo consentito)
const ADMIN_PASSWORD = env.ADMIN_PASSWORD || "";
const SESSION_SECRET = env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const ALLOW_UNPAID = env.ALLOW_UNPAID_RESERVATIONS === "1";
const stripe = env.STRIPE_SECRET_KEY ? require("stripe")(env.STRIPE_SECRET_KEY) : null;
const WEBHOOK_SECRET = env.STRIPE_WEBHOOK_SECRET || "";

if (!env.DATABASE_URL) { console.error("DATABASE_URL mancante"); process.exit(1); }
if (!ADMIN_PASSWORD) console.warn("ATTENZIONE: ADMIN_PASSWORD non impostata, il pannello admin è disattivato.");

const pool = new Pool({
  connectionString: env.DATABASE_URL,
  ssl: /localhost|127\.0\.0\.1/.test(env.DATABASE_URL) ? false : { rejectUnauthorized: false },
  max: 5,
});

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
    CREATE INDEX IF NOT EXISTS booking_seats_booking ON booking_seats(booking_id);
    CREATE INDEX IF NOT EXISTS bookings_pending ON bookings(expires_at) WHERE status = 'pending';
  `);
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
async function createBooking({ seats, name, email, phone, notes, source, status, expiresAt }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await purgeExpired(client);
    const code = newCode();
    const amount = seats.reduce((a, s) => a + s.cents, 0);
    const { rows: [b] } = await client.query(
      `INSERT INTO bookings (code,name,email,phone,notes,source,status,amount_cents,expires_at,paid_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $7 = 'paid' THEN now() END) RETURNING id, code`,
      [code, name, email || null, phone || null, notes || null, source, status, amount, expiresAt || null]);
    const { rows } = await client.query(
      `INSERT INTO booking_seats (seat_id, booking_id, ticket, price_cents)
       SELECT * FROM unnest($1::text[], array_fill($2::int, ARRAY[$5::int]), $3::text[], $4::int[])
       ON CONFLICT (seat_id) DO NOTHING RETURNING seat_id`,
      [seats.map(s => s.id), b.id, seats.map(s => s.ticket), seats.map(s => s.cents), seats.length]);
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
function parseSeats(list, max, onlineOnly) {
  if (!Array.isArray(list) || !list.length) return { error: "Seleziona almeno un posto." };
  const seen = new Set(), seats = [];
  for (const item of list) {
    const id = String(item && item.id), t = TICKET[item && item.ticket];
    if (!LAYOUT.isSeat(id)) return { error: "Posto non valido." };
    if (!t || (onlineOnly && !t.online)) return { error: "Tipo di biglietto non valido." };
    if (seen.has(id)) continue;
    seen.add(id);
    seats.push({ id, ticket: t.id, cents: t.cents });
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

// Sessione admin: cookie firmato con scadenza.
const sign = v => crypto.createHmac("sha256", SESSION_SECRET).update(v).digest("hex");
function adminToken() { const exp = String(Date.now() + 12 * 3600e3); return exp + "." + sign(exp); }
function isAdmin(req) {
  const m = /(?:^|;\s*)adm=([^;]+)/.exec(req.headers.cookie || "");
  if (!m || !ADMIN_PASSWORD) return false;
  const [exp, sig] = decodeURIComponent(m[1]).split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const a = Buffer.from(sig), b = Buffer.from(sign(exp));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const requireAdmin = (req, res, next) => (isAdmin(req) ? next() : res.status(401).json({ error: "Accesso richiesto." }));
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
  const { seats, error } = parseSeats(req.body.seats, MAX_SEATS, true);
  if (error) return res.status(400).json({ error });
  if (!seats.some(s => s.cents > 0)) return res.status(400).json({ error: "Serve almeno un biglietto a pagamento per ordine." });
  const name = clean(req.body.name), email = clean(req.body.email, 160), phone = clean(req.body.phone, 40);
  if (name.length < 3) return res.status(400).json({ error: "Inserisci nome e cognome." });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "Inserisci un'email valida: ti arriva la ricevuta." });

  const status = stripe ? "pending" : "reserved";
  const expiresAt = stripe ? new Date(Date.now() + HOLD_MINUTES * 60e3) : null;
  const b = await createBooking({ seats, name, email, phone, source: "online", status, expiresAt });
  if (b.conflict) return res.status(409).json({ error: "Alcuni posti sono appena stati presi da qualcun altro.", taken: b.conflict });
  if (!stripe) return res.json({ url: `${BASE_URL}/grazie.html?code=${b.code}` });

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
            product_data: { name: `${EVENT_NAME} - ${t.label}`, description: "Posti: " + mine.map(s => seatLabel(s.id)).join(", ").slice(0, 400) },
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
  const { rows } = await pool.query(`SELECT seat_id, ticket FROM booking_seats WHERE booking_id = $1`, [b.id]);
  const order = sortSeats(rows.map(r => r.seat_id)), tk = Object.fromEntries(rows.map(r => [r.seat_id, r.ticket]));
  res.set("Cache-Control", "no-store");
  res.json({ code: b.code, name: b.name, status: b.status, amountCents: b.amount_cents, event: EVENT_NAME,
    seats: order.map(id => ({ id, ticket: TICKET[tk[id]]?.label || tk[id] })) });
}));

const seatLabel = id => "Tavolo " + id.replace("-", " posto ");
const sortSeats = a => a.sort((x, y) => { const [t1, n1] = x.split("-").map(Number), [t2, n2] = y.split("-").map(Number); return t1 - t2 || n1 - n2; });

// ---------- Admin (tablet) ----------
app.post("/api/admin/login", (req, res) => {
  if (rateLimit("lg:" + req.ip, 10, 900e3)) return res.status(429).json({ error: "Troppi tentativi, riprova tra 15 minuti." });
  const p = Buffer.from(String(req.body.password || "")), q = Buffer.from(ADMIN_PASSWORD);
  if (!ADMIN_PASSWORD || p.length !== q.length || !crypto.timingSafeEqual(p, q)) return res.status(401).json({ error: "Password errata." });
  res.cookie("adm", adminToken(), { httpOnly: true, sameSite: "strict", secure: req.secure, maxAge: 12 * 3600e3, path: "/" });
  res.json({ ok: true });
});
app.post("/api/admin/logout", (req, res) => { res.clearCookie("adm", { path: "/" }); res.json({ ok: true }); });

app.get("/api/admin/seats", requireAdmin, wrap(async (req, res) => {
  await purgeExpired();
  const { rows } = await pool.query(`
    SELECT s.seat_id, s.ticket, b.code, b.name, b.email, b.phone, b.notes, b.source, b.status, b.created_at
    FROM booking_seats s JOIN bookings b ON b.id = s.booking_id`);
  const seats = {};
  for (const r of rows) seats[r.seat_id] = { ticket: r.ticket, code: r.code, name: r.name, email: r.email, phone: r.phone, notes: r.notes, source: r.source, status: r.status, at: r.created_at };
  res.set("Cache-Control", "no-store");
  res.json({ seats, tickets: TICKETS, payments: !!stripe, open: isOpen(), closesAt: CLOSES_AT });
}));

app.post("/api/admin/book", requireAdmin, wrap(async (req, res) => {
  const { seats, error } = parseSeats(req.body.seats, 0, false);
  if (error) return res.status(400).json({ error });
  const name = clean(req.body.name);
  if (!name) return res.status(400).json({ error: "Inserisci il nome." });
  const source = req.body.source === "online" ? "online" : "cartaceo";
  const status = req.body.paid ? "paid" : "reserved";
  const b = await createBooking({ seats, name, email: clean(req.body.email, 160), phone: clean(req.body.phone, 40), notes: clean(req.body.notes, 300), source, status });
  if (b.conflict) return res.status(409).json({ error: "Posti già occupati: " + b.conflict.join(", "), taken: b.conflict });
  res.json({ ok: true, code: b.code });
}));

app.post("/api/admin/release", requireAdmin, wrap(async (req, res) => {
  const seat = String(req.body.seat || "");
  const { rows: [r] } = await pool.query(`DELETE FROM booking_seats WHERE seat_id = $1 RETURNING booking_id`, [seat]);
  if (r) await pool.query(
    `UPDATE bookings SET amount_cents = COALESCE((SELECT sum(price_cents) FROM booking_seats WHERE booking_id = $1), 0),
       status = CASE WHEN status <> 'pending' AND NOT EXISTS (SELECT 1 FROM booking_seats WHERE booking_id = $1) THEN 'cancelled' ELSE status END
     WHERE id = $1`, [r.booking_id]);
  res.json({ ok: true });
}));

app.post("/api/admin/paid", requireAdmin, wrap(async (req, res) => {
  const code = clean(req.body.code, 20);
  const paid = !!req.body.paid;
  await pool.query(
    `UPDATE bookings SET status = $2, paid_at = CASE WHEN $2 = 'paid' THEN now() END
     WHERE code = $1 AND status IN ('paid','reserved') AND stripe_session_id IS NULL`, [code, paid ? "paid" : "reserved"]);
  res.json({ ok: true });
}));

app.get("/api/admin/export.csv", requireAdmin, wrap(async (req, res) => {
  const { rows } = await pool.query(`
    SELECT b.code, b.name, b.email, b.phone, b.source, b.status, b.amount_cents, b.created_at, b.notes,
           array_agg(s.seat_id) AS seats, string_agg(s.ticket, ',') AS tickets
    FROM bookings b JOIN booking_seats s ON s.booking_id = b.id
    WHERE b.status <> 'pending' GROUP BY b.id ORDER BY b.created_at`);
  const q = v => { let s = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  const lines = [["Codice", "Nome", "Email", "Telefono", "Origine", "Stato", "N. posti", "Posti", "Biglietti", "Importo €", "Data", "Note"].map(q).join(";")];
  for (const r of rows) {
    const seats = sortSeats(r.seats);
    lines.push([r.code, r.name, r.email, r.phone, r.source, STATUS_IT[r.status] || r.status, seats.length, seats.map(s => "T" + s.replace("-", "/")).join(" "), countTickets(r.tickets),
      (r.amount_cents / 100).toFixed(2).replace(".", ","), new Date(r.created_at).toLocaleString("it-IT", { timeZone: "Europe/Rome" }), r.notes].map(q).join(";"));
  }
  res.set("Content-Type", "text/csv; charset=utf-8");
  res.set("Content-Disposition", 'attachment; filename="prenotazioni-cena.csv"');
  res.send("\uFEFF" + lines.join("\r\n"));
}));

const STATUS_IT = { paid: "Pagato", reserved: "Da pagare", cancelled: "Annullata" };
const countTickets = csv => { const c = {}; for (const t of (csv || "").split(",")) c[t] = (c[t] || 0) + 1; return Object.entries(c).map(([k, n]) => n + " " + (TICKET[k]?.label || k)).join(", "); };

app.get("/healthz", (req, res) => res.send("ok"));
app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"], maxAge: "5m" }));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: "Errore del server, riprova." });
});

migrate().then(() => {
  app.listen(PORT, () => console.log(`Pronto su ${BASE_URL} (pagamenti ${stripe ? "Stripe" : "disattivati"})`));
  setInterval(() => purgeExpired().catch(e => console.error(e.message)), 60e3).unref();
}).catch(e => { console.error("Migrazione fallita:", e); process.exit(1); });
