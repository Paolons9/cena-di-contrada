-- La ricerca del socio nella vendita. Si esegue una volta sull'archivio di Gestione Soci, dove lo schema "area" c'è già.
-- L'accesso cena_lettura può solo cercare per nome: escono numero di tessera, nome e, solo per gli omonimi, l'anno di nascita.
DO $do$
BEGIN
  EXECUTE format('CREATE ROLE cena_lettura LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT CONNECTION LIMIT 5 PASSWORD %L', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''));

  -- Con `uno` si ritrova un socio dal numero; altrimenti ogni parola scritta deve essere l'inizio di una parola del nome
  CREATE FUNCTION area.cerca_soci(testo text, uno integer) RETURNS TABLE (numero integer, nome text, nato integer)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $f$
    WITH tutti AS (
      SELECT s.codice_socio, initcap(btrim(s.nome)) || ' ' || initcap(btrim(s.cognome)) AS intero, s.data_nascita,
             -- con e senza apostrofo: "d'angelo", "d angelo" e "dangelo" trovano la stessa persona
             ' ' || regexp_replace(n.n || ' ' || regexp_replace(n.n, '[''’]', '', 'g'), '[^a-z]+', ' ', 'g') AS piano
      FROM public.soci s, LATERAL (SELECT translate(lower(s.nome || ' ' || s.cognome), 'àáèéìíòóùú', 'aaeeiioouu') AS n) n),
    contati AS (SELECT t.*, count(*) OVER (PARTITION BY btrim(t.piano)) AS uguali FROM tutti t),
    parole AS (SELECT p FROM regexp_split_to_table(regexp_replace(translate(lower(left(testo, 60)), 'àáèéìíòóùú', 'aaeeiioouu'), '[^a-z]+', ' ', 'g'), ' ') p WHERE p <> '')
    SELECT c.codice_socio, c.intero, CASE WHEN c.uguali > 1 THEN extract(year FROM c.data_nascita)::integer END
    FROM contati c
    WHERE CASE WHEN uno IS NOT NULL THEN c.codice_socio = uno
      ELSE (SELECT coalesce(sum(length(p)), 0) FROM parole) >= 3 AND NOT EXISTS (SELECT 1 FROM parole WHERE c.piano NOT LIKE '% ' || p || '%') END
    ORDER BY c.intero, c.codice_socio LIMIT 8
  $f$;
  REVOKE ALL ON FUNCTION area.cerca_soci(text, integer) FROM PUBLIC;
  GRANT USAGE ON SCHEMA area TO cena_lettura;
  GRANT EXECUTE ON FUNCTION area.cerca_soci(text, integer) TO cena_lettura;
END
$do$;
-- Per toglierla: DROP FUNCTION area.cerca_soci(text, integer); REVOKE ALL ON SCHEMA area FROM cena_lettura; DROP ROLE cena_lettura;
