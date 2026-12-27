-- =============================================================================
-- Fase 6A — CHEQUEO PREVIO DE PRODUCCIÓN. SOLO LECTURA: no modifica nada.
-- =============================================================================
-- Se corre en el editor SQL de Supabase ANTES de empezar con las migraciones
-- (2.1 → 2.2 → 2.2b → 3 → 4 → 4.1). Usa solo tablas y columnas que ya existen
-- hoy en producción. Cada fila dice qué se revisó, el resultado y si se puede
-- seguir (OK), si hay que mirarlo (REVISAR) o si es solo informativo (INFO).
-- =============================================================================

WITH
fn AS (
  SELECT p.proname, md5(pg_get_functiondef(p.oid)) AS h
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
),
cols AS (
  SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'
),
need(t, c) AS (VALUES
  ('stores','id'), ('stores','name'), ('stores','active'),
  ('registers','id'), ('registers','store_id'), ('registers','name'),
  ('employees','id'), ('employees','code'), ('employees','role'), ('employees','pin_hash'), ('employees','is_active'), ('employees','store_id'), ('employees','register_id'),
  ('sales','id'), ('sales','created_at'), ('sales','total'), ('sales','store_id'), ('sales','register_id'), ('sales','status'), ('sales','payment'), ('sales','cash_shift_id'),
  ('sale_items','sale_id'), ('sale_items','product_id'), ('sale_items','quantity'), ('sale_items','unit_price'),
  ('products','id'), ('products','sku'), ('products','name'), ('products','price'), ('products','active'), ('products','plu'), ('products','price_updated_at'),
  ('product_stocks','product_id'), ('product_stocks','store_id'), ('product_stocks','stock'),
  ('stock_movements','product_id'), ('stock_movements','store_id'),
  ('product_offers','product_id'), ('product_offers','type'),
  ('cash_shifts','id'), ('cash_shifts','register_id'), ('cash_shifts','opened_at'), ('cash_shifts','closed_at'), ('cash_shifts','opening_cash'), ('cash_shifts','status'),
  ('cash_closures','id')
),
missing AS (
  SELECT string_agg(need.t || '.' || need.c, ', ') AS lista
  FROM need LEFT JOIN cols ON cols.table_name = need.t AND cols.column_name = need.c
  WHERE cols.column_name IS NULL
),
rcd AS (SELECT h FROM fn WHERE proname = 'register_cash_diff' LIMIT 1)
SELECT '01. Extensión pgcrypto (crypt) para los PIN' AS chequeo,
       CASE WHEN to_regprocedure('extensions.crypt(text,text)') IS NOT NULL OR to_regprocedure('public.crypt(text,text)') IS NOT NULL THEN 'presente' ELSE 'falta' END AS resultado,
       CASE WHEN to_regprocedure('extensions.crypt(text,text)') IS NOT NULL OR to_regprocedure('public.crypt(text,text)') IS NOT NULL THEN 'OK' ELSE 'REVISAR' END AS estado
UNION ALL
SELECT '02. Tablas y columnas que usan las migraciones',
       coalesce((SELECT lista FROM missing), 'todas presentes'),
       CASE WHEN (SELECT lista FROM missing) IS NULL THEN 'OK' ELSE 'REVISAR: falta lo listado' END
UNION ALL
SELECT '03. Punto de partida de la migración 2.1 (register_cash_diff)',
       CASE (SELECT h FROM rcd)
         WHEN 'e573b3399f81df8b9030cd4f52b66819' THEN 'versión de producción revisada: se empieza por la 2.1'
         WHEN '0d8fd4f9983bf8689458bdee6c32706c' THEN '2.1 ya aplicada: seguir por la 2.2'
         WHEN 'faa3c19afb01c4325abc8bd9be8eb126' THEN '2.2 ya aplicada: seguir por la 2.2b'
         WHEN 'bc07e8e4946bbafe7eb45b48952f25d9' THEN '2.2b ya aplicada: seguir por la 3 o la 4'
         ELSE 'versión desconocida (' || coalesce((SELECT h FROM rcd), 'no existe') || ')' END,
       CASE WHEN (SELECT h FROM rcd) IN ('e573b3399f81df8b9030cd4f52b66819','0d8fd4f9983bf8689458bdee6c32706c','faa3c19afb01c4325abc8bd9be8eb126','bc07e8e4946bbafe7eb45b48952f25d9')
            THEN 'OK' ELSE 'REVISAR: alguien cambió la función; las migraciones se van a negar a seguir' END
UNION ALL
SELECT '04. void_sale_atomic es la versión que conoce la fase 4',
       coalesce((SELECT h FROM fn WHERE proname = 'void_sale_atomic' LIMIT 1), 'no existe'),
       CASE WHEN EXISTS (SELECT 1 FROM fn WHERE proname = 'void_sale_atomic' AND h = '9d48c908346de23dbcb12913d93fa80a')
            THEN 'OK' ELSE 'REVISAR antes de la fase 4' END
UNION ALL
SELECT '05. Turnos con fondo negativo (la 2.2 agrega una regla que lo prohíbe)',
       (SELECT count(*)::text FROM public.cash_shifts WHERE coalesce(opening_cash, 0) < 0 OR coalesce(closing_cash, 0) < 0),
       CASE WHEN (SELECT count(*) FROM public.cash_shifts WHERE coalesce(opening_cash, 0) < 0) = 0 THEN 'OK' ELSE 'REVISAR: la 2.2 fallaría' END
UNION ALL
SELECT '06. Turnos con estado distinto de open/closed (la 2.2 lo prohíbe)',
       (SELECT count(*)::text FROM public.cash_shifts WHERE status IS NOT NULL AND status NOT IN ('open','closed')),
       CASE WHEN (SELECT count(*) FROM public.cash_shifts WHERE status IS NOT NULL AND status NOT IN ('open','closed')) = 0 THEN 'OK' ELSE 'REVISAR: la 2.2 fallaría' END
UNION ALL
SELECT '07. Cajas con más de un turno abierto (conviene cerrarlos antes de publicar)',
       (SELECT count(*)::text FROM (SELECT register_id FROM public.cash_shifts WHERE status = 'open' GROUP BY 1 HAVING count(*) > 1) x),
       CASE WHEN (SELECT count(*) FROM (SELECT register_id FROM public.cash_shifts WHERE status = 'open' GROUP BY 1 HAVING count(*) > 1) x) = 0 THEN 'OK' ELSE 'REVISAR' END
UNION ALL
SELECT '08. Turnos abiertos en este momento (lo ideal: publicar con las cajas cerradas)',
       (SELECT count(*)::text FROM public.cash_shifts WHERE status = 'open'),
       'INFO'
UNION ALL
SELECT '09. Sucursales activas / cajas / empleados activos (supervisores, cajeros)',
       (SELECT count(*) FROM public.stores WHERE active)::text || ' / ' || (SELECT count(*) FROM public.registers)::text || ' / '
         || (SELECT count(*) FROM public.employees WHERE is_active)::text || ' ('
         || (SELECT count(*) FROM public.employees WHERE is_active AND role = 'supervisor')::text || ', '
         || (SELECT count(*) FROM public.employees WHERE is_active AND role <> 'supervisor')::text || ')',
       'INFO'
UNION ALL
SELECT '10. Cajeros activos sin sucursal o sin caja asignada',
       (SELECT count(*)::text FROM public.employees WHERE is_active AND role <> 'supervisor' AND (store_id IS NULL OR register_id IS NULL)),
       CASE WHEN (SELECT count(*) FROM public.employees WHERE is_active AND role <> 'supervisor' AND (store_id IS NULL OR register_id IS NULL)) = 0 THEN 'OK' ELSE 'REVISAR: asignarlos antes de las pruebas' END
UNION ALL
SELECT '11. Cajeros con caja de otra sucursal',
       (SELECT count(*)::text FROM public.employees e JOIN public.registers r ON r.id = e.register_id WHERE e.is_active AND r.store_id IS DISTINCT FROM e.store_id),
       CASE WHEN (SELECT count(*) FROM public.employees e JOIN public.registers r ON r.id = e.register_id WHERE e.is_active AND r.store_id IS DISTINCT FROM e.store_id) = 0 THEN 'OK' ELSE 'REVISAR' END
UNION ALL
SELECT '12. Productos activos sin precio (no se pueden vender; no se cambian solos)',
       (SELECT count(*)::text FROM public.products WHERE active AND coalesce(price, 0) <= 0),
       'INFO'
UNION ALL
SELECT '13. Productos activos con precio sin actualizar hace más de 60 días (no se cambian solos)',
       (SELECT count(*)::text FROM public.products WHERE active AND coalesce(price, 0) > 0 AND (price_updated_at IS NULL OR price_updated_at < now() - interval '60 days')),
       'INFO'
UNION ALL
SELECT '14. Productos pesables o de balanza con PLU cargado',
       (SELECT count(*)::text FROM public.products WHERE active AND plu IS NOT NULL),
       'INFO'
UNION ALL
SELECT '15. Códigos numéricos repetidos entre productos activos (la fase 4 los detecta)',
       (SELECT count(*)::text FROM (SELECT ltrim(sku, '0') FROM public.products WHERE active AND sku ~ '^[0-9]+$' GROUP BY 1 HAVING count(*) > 1) t),
       'INFO'
UNION ALL
SELECT '16. Ventas de los últimos 30 días / total de ventas',
       (SELECT count(*) FROM public.sales WHERE created_at > now() - interval '30 days')::text || ' / ' || (SELECT count(*) FROM public.sales)::text,
       'INFO'
UNION ALL
SELECT '17. Tamaño de la base (para estimar el respaldo)',
       pg_size_pretty(pg_database_size(current_database())),
       'INFO';
