-- Posti scelti e pagati dall'app dei contradaioli. Si esegue una volta su questo archivio, dopo area.sql e dopo il primo avvio della
-- versione che scrive `vendita` nella tabella sala. L'accesso area_biglietti può solo chiamare queste funzioni, non vede le tabelle.
-- Prezzi, tipi, massimo di posti e chiusura sono quelli di server.js: l'app non può cambiarli. I posti sono gli stessi del sito:
-- la chiave di booking_seats impedisce di venderne uno due volte, da qualunque parte arrivi.
BEGIN;
-- I posti occupati. Quelli di un pagamento scaduto sono già liberi, anche se il sito dorme e non li ha ancora tolti
CREATE FUNCTION area.cena_posti() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $f$
  SELECT coalesce(jsonb_agg(s.seat_id), '[]'::jsonb) FROM public.booking_seats s JOIN public.bookings b ON b.id = s.booking_id
  WHERE NOT (b.status = 'pending' AND b.expires_at < now())
$f$;

-- Blocca i posti per chi sta pagando. scelti: [{ posto, tipo, nome, celiaco, lattosio }]. Risponde { fatto: true },
-- { presi: [...] } se qualcuno è arrivato prima, oppure { errore } se la vendita è chiusa o i dati non tornano
CREATE FUNCTION area.cena_prenota(codice text, sessione text, scelti jsonb, pagati integer, casella text, tessera integer, chi text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $f$
DECLARE
  sala jsonb := (SELECT dati FROM public.sala WHERE id = 1);
  vendita jsonb := sala -> 'vendita';
  quanti integer := jsonb_array_length(scelti);
  buoni integer;
  totale integer;
  nuova integer;
  occupati jsonb;
BEGIN
  IF vendita IS NULL OR (vendita ->> 'chiude')::timestamptz <= now() OR (now() AT TIME ZONE 'Europe/Rome')::date > (sala ->> 'data')::date THEN RETURN '{"errore":"chiusa"}'; END IF;
  -- Ogni posto deve esistere nella pianta, una volta sola, con un tipo in vendita online e un nome
  SELECT count(DISTINCT s ->> 'posto'), sum((t ->> 'centesimi')::integer) INTO buoni, totale
  FROM jsonb_array_elements(scelti) s
  JOIN jsonb_array_elements((sala -> 'sinistra') || (sala -> 'destra')) f ON s ->> 'posto' ~ '^[1-9]\d?-[1-9]\d?$'
    AND split_part(s ->> 'posto', '-', 1) = f ->> 0 AND split_part(s ->> 'posto', '-', 2) IN (SELECT generate_series(1, (f ->> 1)::integer)::text)
  JOIN jsonb_array_elements(vendita -> 'biglietti') t ON t ->> 'id' = s ->> 'tipo'
  WHERE length(btrim(s ->> 'nome')) BETWEEN 2 AND 80;
  IF quanti = 0 OR quanti > (vendita ->> 'massimo')::integer OR buoni <> quanti OR coalesce(totale, 0) = 0 OR totale <> pagati THEN RETURN '{"errore":"dati"}'; END IF;

  DELETE FROM public.bookings b WHERE b.status = 'pending' AND b.expires_at < now();
  -- Il pagamento si può fare per 31 minuti: il posto resta bloccato di più, perché la conferma può tardare
  INSERT INTO public.bookings (code, name, email, source, status, amount_cents, expires_at, stripe_session_id, pay_method, sold_group)
  VALUES (codice, btrim(scelti -> 0 ->> 'nome'), nullif(btrim(casella), ''), 'online', 'pending', totale, now() + interval '45 minutes', sessione, 'carta', 'App')
  RETURNING id INTO nuova;
  INSERT INTO public.booking_seats (seat_id, booking_id, ticket, price_cents, guest_name, celiaco, lattosio)
  SELECT s ->> 'posto', nuova, t ->> 'id', (t ->> 'centesimi')::integer, btrim(s ->> 'nome'), coalesce((s ->> 'celiaco')::boolean, false), coalesce((s ->> 'lattosio')::boolean, false)
  FROM jsonb_array_elements(scelti) s JOIN jsonb_array_elements(vendita -> 'biglietti') t ON t ->> 'id' = s ->> 'tipo'
  ORDER BY 1 ON CONFLICT (seat_id) DO NOTHING;
  SELECT jsonb_agg(s ->> 'posto') INTO occupati FROM jsonb_array_elements(scelti) s
  WHERE NOT EXISTS (SELECT 1 FROM public.booking_seats x WHERE x.seat_id = s ->> 'posto' AND x.booking_id = nuova);
  IF occupati IS NOT NULL THEN
    DELETE FROM public.bookings b WHERE b.id = nuova;       -- con lei se ne vanno anche i posti presi a metà
    RETURN jsonb_build_object('presi', occupati);
  END IF;
  INSERT INTO public.booking_soci (booking_id, numero, nome, come) VALUES (nuova, tessera, left(chi, 120), 'vendita');
  RETURN '{"fatto":true}';
END
$f$;

-- Il pagamento è riuscito. Si può chiamare più volte. Falso se la prenotazione non c'è più o l'importo non torna: da sistemare a mano
CREATE FUNCTION area.cena_pagata(codice text, sessione text, pagati integer) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $f$
BEGIN
  UPDATE public.bookings b SET status = 'paid', paid_at = now(), expires_at = NULL
  WHERE b.code = codice AND b.stripe_session_id = sessione AND b.status = 'pending' AND b.amount_cents = pagati;
  RETURN EXISTS (SELECT 1 FROM public.bookings b WHERE b.code = codice AND b.stripe_session_id = sessione AND b.status = 'paid');
END
$f$;

-- Chi torna indietro senza pagare libera subito i posti
CREATE FUNCTION area.cena_libera(codice text, sessione text) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $f$
  WITH tolta AS (DELETE FROM public.bookings b WHERE b.code = codice AND b.stripe_session_id = sessione AND b.status = 'pending' RETURNING 1) SELECT EXISTS (SELECT 1 FROM tolta)
$f$;

REVOKE ALL ON FUNCTION area.cena_posti(), area.cena_prenota(text, text, jsonb, integer, text, integer, text), area.cena_pagata(text, text, integer), area.cena_libera(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION area.cena_posti(), area.cena_prenota(text, text, jsonb, integer, text, integer, text), area.cena_pagata(text, text, integer), area.cena_libera(text, text) TO area_biglietti;
COMMIT;
-- Per toglierle: DROP FUNCTION area.cena_posti(), area.cena_prenota(text, text, jsonb, integer, text, integer, text), area.cena_pagata(text, text, integer), area.cena_libera(text, text);
