-- Lettura limitata per l'app dei contradaioli ("I miei biglietti"). Si esegue una volta su questo archivio, dopo il primo avvio
-- della versione con le tabelle booking_soci e sala. L'accesso area_biglietti non vede nessuna tabella: può solo chiamare due funzioni.
-- Celiaci, intolleranti, telefono, email e importi non escono. La password si crea qui: l'indirizzo completo si copia da Neon.
DO $do$
BEGIN
  EXECUTE format('CREATE ROLE area_biglietti LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT CONNECTION LIMIT 20 PASSWORD %L', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''));
  CREATE SCHEMA area;
  REVOKE ALL ON SCHEMA area FROM PUBLIC;

  CREATE FUNCTION area.biglietti(tessere integer[], caselle jsonb) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $f$
    SELECT jsonb_build_object('sala', (SELECT dati FROM public.sala WHERE id = 1), 'biglietti', coalesce((
      SELECT jsonb_agg(jsonb_build_object('codice', t.code, 'posti', t.posti) ORDER BY t.id) FROM (
        SELECT b.id, b.code, (SELECT jsonb_agg(jsonb_build_object('posto', s.seat_id, 'nome', coalesce(s.guest_name, ''), 'tipo', s.ticket)) FROM public.booking_seats s WHERE s.booking_id = b.id) AS posti
        FROM public.bookings b
        WHERE b.status IN ('paid', 'reserved') AND (
          b.id IN (SELECT c.booking_id FROM public.booking_soci c WHERE c.numero = ANY (tessere[1:20]))
          OR lower(btrim(b.email)) IN (SELECT lower(btrim(e)) FROM jsonb_array_elements_text(caselle) e WHERE btrim(e) <> ''))
      ) t WHERE t.posti IS NOT NULL), '[]'::jsonb))
  $f$;

  CREATE FUNCTION area.aggiungi_biglietto(codice text, tessera integer, chi text) RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $f$
    WITH b AS (SELECT id FROM public.bookings WHERE code = codice AND status IN ('paid', 'reserved')),
      messo AS (INSERT INTO public.booking_soci (booking_id, numero, nome, come) SELECT id, tessera, left(chi, 120), 'codice' FROM b ON CONFLICT DO NOTHING)
    SELECT EXISTS (SELECT 1 FROM b)
  $f$;

  REVOKE ALL ON ALL FUNCTIONS IN SCHEMA area FROM PUBLIC;
  GRANT USAGE ON SCHEMA area TO area_biglietti;
  GRANT EXECUTE ON FUNCTION area.biglietti(integer[], jsonb), area.aggiungi_biglietto(text, integer, text) TO area_biglietti;
END
$do$;
-- Per togliere tutto: DROP SCHEMA area CASCADE; DROP ROLE area_biglietti;
