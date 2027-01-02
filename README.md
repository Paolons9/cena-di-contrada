# Cena di Contrada: prenotazione posti

Webapp per scegliere il posto sulla cartina della sala (30 tavoli, 568 posti) e pagarlo online con Stripe.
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
| `EVENT_DATE` | `2027-08-13` | giorno della cena, per l'app dei contradaioli |
| `SOCI_ARCHIVIO_URL` | `postgres://cena_lettura:...` | facoltativo: ricerca del socio nella vendita (`sql/cerca-soci.sql`) |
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

## Venditori (tablet)

- L'amministratore principale entra con utente `admin` (o il valore di `ADMIN_USER`) e la password `ADMIN_PASSWORD`.
- Dal pulsante **Venditori** crea un accesso per ogni punto vendita (es. "Tabaccheria") con la sua password.
- Ogni vendita dal tablet è sempre pagata (contanti o SumUp) e registra chi l'ha fatta: si vede nei totali, nel dettaglio del posto e nell'elenco Excel ("Venduto da").
- Un venditore può liberare solo i posti venduti da lui; l'amministratore principale tutti.
- Dopo la vendita il tablet mostra il biglietto a schermo intero (QR, posti, cartina) da fotografare, con "Stampa / PDF" per chi non ha il telefono.

## Sezione dentro Gestione Contrada

Chi entra dal pulsante "Cena di contrada" di Gestione Contrada (variabili `SSO_SECRET` qui e `CENA_SSO_SECRET` là, stesso valore) vede la vendita con il menu: Gestione (lista prenotati, tavoli, venditori, Excel), Statistiche (grafici, costi, conto economico), Lavoratori (persone e ruoli). Le sue vendite contano come "Contrada". I tesserati dell'anno arrivano da Gestione Contrada (`SOCI_URL`, endpoint firmato `/cena/tesserati`). L'app aperta direttamente con un accesso da venditore (es. tabaccheria) mostra solo la vendita.

## Biglietti nell'app dei contradaioli

L'app (repository `sito-contrada-pila`, cartella `area/`) mostra a ogni socio i suoi biglietti in "I miei biglietti". Li trova in tre modi: l'email della prenotazione è quella della sua tessera; chi ha venduto ha scelto il socio nella vendita (tabella `booking_soci`); il socio ha scritto il codice del biglietto nell'app. Legge direttamente questo archivio con l'accesso `area_biglietti`, che può solo chiamare le due funzioni di `sql/area.sql`. Celiachia e intolleranze non escono. La ricerca del socio c'è solo per chi entra da Gestione Contrada, non per la tabaccheria.

Dall'app si possono anche scegliere e pagare i posti, con le funzioni di `sql/app-vendita.sql`: prezzi, tipi, massimo di posti e chiusura sono quelli di questo sito, che li scrive nella tabella `sala` a ogni avvio. Il pagamento lo apre l'app, con il suo avviso di Stripe. Nelle statistiche queste vendite sono il gruppo "App", e l'email con il biglietto parte da qui quando il sito è acceso.
