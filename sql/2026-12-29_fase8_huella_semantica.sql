-- Fase 8.1 — Huella SEMÁNTICA de la base (solo lectura).
-- Igual que la huella usada en las fases anteriores, pero las definiciones de
-- funciones y vistas se comparan SIN los retornos de carro de Windows (\r):
-- producción tiene funciones guardadas con finales de línea CRLF y las
-- reversiones los escriben con LF. Esa diferencia no cambia el comportamiento
-- y no debe confundirse con una falla.
--
-- Uso: correr ANTES de migrar y DESPUÉS de revertir; las 7 filas deben coincidir.
-- En Supabase se puede correr en el editor SQL (no modifica nada).
BEGIN READ ONLY;
SET LOCAL TIME ZONE 'UTC';
SELECT clase, cnt::text AS cantidad, h AS md5 FROM (
  SELECT 'funciones' AS clase, count(*) AS cnt,
         md5(string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')=' || md5(replace(pg_get_functiondef(p.oid), chr(13), '')), '|' ORDER BY p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' COLLATE "C")) AS h
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prokind = 'f'
  UNION ALL
  SELECT 'columnas', count(*), md5(string_agg(c.table_name || '.' || c.column_name || ':' || c.data_type || ':' || c.is_nullable || ':' || coalesce(c.column_default, ''), '|' ORDER BY c.table_name || '.' || c.column_name COLLATE "C"))
  FROM information_schema.columns c WHERE c.table_schema = 'public'
  UNION ALL
  SELECT 'restricciones', count(*), md5(string_agg(cl.relname || '.' || con.conname || '=' || pg_get_constraintdef(con.oid), '|' ORDER BY cl.relname || '.' || con.conname COLLATE "C"))
  FROM pg_constraint con JOIN pg_class cl ON cl.oid = con.conrelid JOIN pg_namespace n ON n.oid = cl.relnamespace WHERE n.nspname = 'public'
  UNION ALL
  SELECT 'indices', count(*), md5(string_agg(indexdef, '|' ORDER BY indexname COLLATE "C")) FROM pg_indexes WHERE schemaname = 'public'
  UNION ALL
  SELECT 'disparadores', count(*), md5(string_agg(c.relname || '.' || t.tgname || '=' || pg_get_triggerdef(t.oid), '|' ORDER BY c.relname || '.' || t.tgname COLLATE "C"))
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal
  UNION ALL
  SELECT 'vistas', count(*), md5(string_agg(viewname || '=' || replace(definition, chr(13), ''), '|' ORDER BY viewname COLLATE "C")) FROM pg_views WHERE schemaname = 'public'
  UNION ALL
  SELECT 'datos', sum((xpath('/row/n/text()', x))[1]::text::bigint), md5(string_agg(c.relname || '=' || (xpath('/row/n/text()', x))[1]::text || ':' || (xpath('/row/h/text()', x))[1]::text, '|' ORDER BY c.relname COLLATE "C"))
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace,
  LATERAL query_to_xml(format('select count(*) as n, md5(coalesce(string_agg(h, %L order by h collate "C"), %L)) as h from (select md5(row_to_json(t)::text) as h from public.%I t) s', '', '', c.relname), false, true, '') AS x
  WHERE n.nspname = 'public' AND c.relkind IN ('r','p')
) z ORDER BY clase;
-- Detalle por función (para ubicar una diferencia si la huella no coincide):
SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS funcion,
       md5(replace(pg_get_functiondef(p.oid), chr(13), '')) AS md5_semantico,
       md5(pg_get_functiondef(p.oid)) <> md5(replace(pg_get_functiondef(p.oid), chr(13), '')) AS tiene_crlf
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.prokind = 'f' ORDER BY 1;
COMMIT;
