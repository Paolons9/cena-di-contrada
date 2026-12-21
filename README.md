# Cena di Contrada: prenotazione posti

Webapp per scegliere il posto sulla cartina della sala (30 tavoli, 528 posti) e pagarlo online con Stripe.
Il pannello `/admin` serve per le vendite da cartaceo da tablet.

## Pagine
- `/` cartina pubblica: si scelgono i posti, il tipo di biglietto per ciascuno e si paga con Stripe Checkout.
- `/grazie.html` conferma con codice prenotazione.
- `/admin` (password): nuova prenotazione da cartaceo, chi ha preso ogni posto, segna pagato, libera posti, ricerca, export CSV per Excel.

## Come funziona il blocco dei posti
Quando qualcuno va al pagamento, i posti vengono bloccati per circa 30 minuti. Se paga diventano "Pagato";
se chiude la pagina o torna indietro, si liberano da soli. Due persone non possono mai prendere lo stesso posto
(vincolo univoco nel database).

## Variabili d'ambiente
| Nome | Esempio | Note |
|---|---|---|
| `DATABASE_URL` | `postgres://...` | Neon Postgres |
| `ADMIN_PASSWORD` | | password del pannello admin |
| `SESSION_SECRET` | stringa casuale lunga | firma il cookie admin |
| `BASE_URL` | `https://cena-di-contrada.onrender.com` | indirizzo pubblico |
| `STRIPE_SECRET_KEY` | `sk_test_...` / `sk_live_...` | senza, i pagamenti sono disattivati |
| `STRIPE_WEBHOOK_SECRET` | `whsec_...` | dal webhook Stripe verso `/api/stripe/webhook` |
| `BOOKING_CLOSES_AT` | `2027-08-10T23:59:00+02:00` | chiusura prenotazioni online |
| `EVENT_NAME` | `Cena di Contrada 2027` | |
| `MAX_SEATS_PER_ORDER` | `10` | |
| `TICKETS_JSON` | | facoltativo, per cambiare tipi e prezzi |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` | `smtp.gmail.com` / `465` | invio dei biglietti per email (con Gmail serve una "password per le app") |
| `MAIL_FROM` | `Contrada Pila <...@gmail.com>` | mittente delle email |
| `ALLOW_UNPAID_RESERVATIONS` | `1` | solo senza Stripe: online si riserva e si paga in contrada |

Prezzi predefiniti (come 2026): Intero 28 €, Ridotto 6-10 anni 15 €, Bambino 0-5 anni gratis, Omaggio (solo admin).
Online serve almeno un biglietto a pagamento per ordine, e per ogni posto va scritto il nome di chi siede.
L'email è obbligatoria: dopo il pagamento arriva il biglietto con codice e QR. L'elenco Excel ha una riga per persona.
La cartina si può ingrandire/rimpicciolire (pulsanti, due dita, ctrl+rotella) e ruotare; sui tablet in orizzontale parte già ruotata.

## Stripe
1. Crea il webhook in Stripe verso `https://<indirizzo>/api/stripe/webhook` con gli eventi
   `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`.
2. Attiva in Stripe le ricevute email automatiche (Impostazioni > Email clienti > Pagamenti riusciti).

## Avvio locale
```
npm install
DATABASE_URL=postgres://... ADMIN_PASSWORD=... node server.js
```
