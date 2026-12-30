-- Fase 8.1 — Chequeo POSTERIOR (SOLO LECTURA). Correr después de aplicar 8c, 8d, 8e y 8a.
-- Valores esperados recalculados el 30/12 para la 8a corregida (sin SET en la definición de la función).
-- Todas las filas deben decir OK antes de reabrir las cajas. Si alguna dice FALLA: no reabrir y
-- seguir el procedimiento de reversión.
BEGIN READ ONLY;
SET LOCAL TIME ZONE 'UTC';
WITH f AS (
  SELECT 'funciones'::text AS clase, count(*)::text AS cnt,
         md5(string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')=' || md5(replace(pg_get_functiondef(p.oid), chr(13), '')), '|' ORDER BY p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' COLLATE "C")) AS h
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prokind = 'f'
  UNION ALL SELECT 'columnas', count(*)::text, md5(string_agg(c.table_name || '.' || c.column_name || ':' || c.data_type || ':' || c.is_nullable || ':' || coalesce(c.column_default, ''), '|' ORDER BY c.table_name || '.' || c.column_name COLLATE "C"))
  FROM information_schema.columns c WHERE c.table_schema = 'public'
  UNION ALL SELECT 'restricciones', count(*)::text, md5(string_agg(cl.relname || '.' || con.conname || '=' || pg_get_constraintdef(con.oid), '|' ORDER BY cl.relname || '.' || con.conname COLLATE "C"))
  FROM pg_constraint con JOIN pg_class cl ON cl.oid = con.conrelid JOIN pg_namespace n ON n.oid = cl.relnamespace WHERE n.nspname = 'public'
  UNION ALL SELECT 'indices', count(*)::text, md5(string_agg(indexdef, '|' ORDER BY indexname COLLATE "C")) FROM pg_indexes WHERE schemaname = 'public'
  UNION ALL SELECT 'disparadores', count(*)::text, md5(string_agg(c.relname || '.' || t.tgname || '=' || pg_get_triggerdef(t.oid), '|' ORDER BY c.relname || '.' || t.tgname COLLATE "C"))
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal
  UNION ALL SELECT 'vistas', count(*)::text, md5(string_agg(viewname || '=' || replace(definition, chr(13), ''), '|' ORDER BY viewname COLLATE "C")) FROM pg_views WHERE schemaname = 'public'
), esperado(clase, cnt, h) AS (VALUES
  ('columnas', '621', 'c8e9a2737ddcf815a376e0bb108540e3'),
  ('disparadores', '26', 'b79afbde8cfd62cab7038f7428c8ccf6'),
  ('funciones', '86', '1192614913b4179fc3e17905a232c618'),
  ('indices', '118', '115861b0725766cd5d53dd158d6a9671'),
  ('restricciones', '174', '6074ab2d5910f2ad47afd6eecac6d6bd'),
  ('vistas', '17', '32acb925dc423bdfcf51d35cd734a969'))
SELECT 'estructura: ' || e.clase AS control,
       CASE WHEN f.cnt = e.cnt AND f.h = e.h THEN 'OK' ELSE 'FALLA (la estructura no es la ensayada: ' || coalesce(f.cnt, '?') || ' / ' || coalesce(f.h, '?') || ')' END AS resultado
FROM esperado e LEFT JOIN f USING (clase)
UNION ALL
SELECT 'pos_confirm_sale es la versión 8.1 ensayada',
       CASE WHEN md5(replace(pg_get_functiondef('public.pos_confirm_sale(uuid,uuid,jsonb,numeric,jsonb,text,boolean,timestamptz,numeric,text[],text,numeric)'::regprocedure), chr(13), '')) = '0cb0be81cb920b719f9acb3d4de945e6'
            THEN 'OK' ELSE 'FALLA' END
UNION ALL
SELECT 'objetos de la fase 8 presentes (8c, 8d, 8e)',
       CASE WHEN to_regprocedure('public.pos_catalog_page(uuid,uuid)') IS NOT NULL AND to_regprocedure('public.pos_stock_minimums(uuid,text)') IS NOT NULL AND to_regclass('public.pos_sales_business_day') IS NOT NULL
            THEN 'OK' ELSE 'FALLA (falta alguna migración)' END
UNION ALL
SELECT 'pos_confirm_sale con importes exactos (8a: activa sj.exact_sale_subtotal dentro de la llamada)',
       CASE WHEN EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.pos_confirm_sale(uuid,uuid,jsonb,numeric,jsonb,text,boolean,timestamptz,numeric,text[],text,numeric)'::regprocedure
                           AND p.prosrc LIKE '%set_config(''sj.exact_sale_subtotal'', ''on'', true)%'
                           AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) c WHERE c LIKE 'sj.%'))
            THEN 'OK' ELSE 'FALLA' END
UNION ALL
SELECT 'sj.exact_sale_subtotal no queda activo en esta sesión',
       CASE WHEN coalesce(current_setting('sj.exact_sale_subtotal', true), '') <> 'on' THEN 'OK' ELSE 'FALLA' END
UNION ALL
SELECT 'ventas con cabecera distinta de la suma de sus líneas (debe ser 0)',
       (SELECT CASE WHEN count(*) = 0 THEN 'OK' ELSE 'FALLA (' || count(*) || ')' END FROM public.sales s WHERE s.status = 'confirmed' AND s.total <> (SELECT coalesce(sum(i.subtotal), 0) FROM public.sale_items i WHERE i.sale_id = s.id))
UNION ALL
SELECT 'turnos de caja abiertos (informativo)', (SELECT count(*)::text FROM public.cash_shifts WHERE status = 'open');
COMMIT;
