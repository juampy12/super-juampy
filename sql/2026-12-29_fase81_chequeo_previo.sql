-- Fase 8.1 — Chequeo previo a publicar (SOLO LECTURA). Correr en el editor SQL de Supabase
-- con la ventana de mantenimiento ya abierta. Todas las filas deben decir OK; si alguna dice
-- FALLA, NO aplicar ninguna migración.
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
  ('columnas', '613', '26d19a70104ebc656eab63f092a10c33'),
  ('disparadores', '26', 'b79afbde8cfd62cab7038f7428c8ccf6'),
  ('funciones', '84', '181b0b03c1c70d8326a2427186f01f46'),
  ('indices', '118', '115861b0725766cd5d53dd158d6a9671'),
  ('restricciones', '174', '6074ab2d5910f2ad47afd6eecac6d6bd'),
  ('vistas', '16', '5e6c1f9fc9b9a0e578ab49b4d22500fc'))
SELECT 'estructura: ' || e.clase AS control,
       CASE WHEN f.cnt = e.cnt AND f.h = e.h THEN 'OK' ELSE 'FALLA (la estructura no es la ensayada: ' || coalesce(f.cnt, '?') || ' / ' || coalesce(f.h, '?') || ')' END AS resultado
FROM esperado e LEFT JOIN f USING (clase)
UNION ALL
SELECT 'pos_confirm_sale es la versión ensayada',
       CASE WHEN md5(replace(pg_get_functiondef('public.pos_confirm_sale(uuid,uuid,jsonb,numeric,jsonb,text,boolean,timestamptz,numeric,text[],text,numeric)'::regprocedure), chr(13), '')) = '1af003154b64b582abf7e4a87a268078'
            THEN 'OK' ELSE 'FALLA' END
UNION ALL
SELECT 'migraciones de la fase 8 todavía sin aplicar',
       CASE WHEN to_regprocedure('public.pos_catalog_page(uuid,uuid)') IS NULL AND to_regprocedure('public.pos_stock_minimums(uuid,text)') IS NULL AND to_regclass('public.pos_sales_business_day') IS NULL
            THEN 'OK' ELSE 'FALLA (ya hay objetos de la fase 8)' END
UNION ALL
SELECT 'ventana de mantenimiento: ninguna caja activa (bloqueo aplicado)',
       CASE WHEN NOT EXISTS (SELECT 1 FROM public.registers WHERE active) THEN 'OK' ELSE 'FALLA (hay cajas activas: correr el bloqueo)' END
UNION ALL
SELECT 'ventana de mantenimiento: sin ventas en los últimos 10 minutos',
       CASE WHEN NOT EXISTS (SELECT 1 FROM public.sales WHERE created_at > now() - interval '10 minutes') THEN 'OK' ELSE 'FALLA (todavía entran ventas)' END
UNION ALL
SELECT 'ventas con cabecera distinta de la suma de sus líneas (informativo)',
       (SELECT count(*)::text FROM public.sales s WHERE s.status = 'confirmed' AND s.total <> (SELECT coalesce(sum(i.subtotal), 0) FROM public.sale_items i WHERE i.sale_id = s.id))
UNION ALL
SELECT 'turnos de caja abiertos (informativo)', (SELECT count(*)::text FROM public.cash_shifts WHERE status = 'open');
COMMIT;
