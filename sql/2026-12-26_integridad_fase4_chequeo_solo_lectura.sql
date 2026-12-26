-- Fase 4 — chequeo de compatibilidad en producción. SOLO LECTURA: no modifica nada.
-- Correr en el editor SQL de Supabase ANTES de aplicar 2026-12-26_integridad_fase4.sql
-- (y después de 2.1, 2.2, 2.2b y 3). Cada fila dice qué se revisó, el resultado y si
-- está bien para seguir.

with
fn as (
  select
    (select md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'void_sale_atomic') as void_md5,
    (select md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'register_cash_diff') as rcd_md5,
    (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname in ('pos_confirm_sale', 'stock_adjust_apply', 'sale_offline_reconcile',
                                                   'stock_consistency_report', 'products_stock_page', 'products_code_guard')) as f4_count
),
dups as (
  select count(*) as grupos
  from (select ltrim(sku, '0') from public.products where active and sku ~ '^[0-9]+$' group by 1 having count(*) > 1) t
),
mov as (
  select count(*) filter (where ps.stock <> coalesce(m.total, 0)) as distintos, count(*) as total
  from public.product_stocks ps
  left join (select store_id, product_id, sum(coalesce(delta, qty_delta, 0)) as total
               from public.stock_movements group by 1, 2) m
         on m.store_id = ps.store_id and m.product_id = ps.product_id
),
deficit as (
  select count(*) as ventas_con_faltante
  from public.stock_movements where reason = 'sale_stock_deficit'
)
select '1. Fases previas: 2.2b (offline_sold_at, sale_shift) y 3 (carga rápida)' as chequeo,
       concat_ws(' · ',
         case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sales' and column_name = 'offline_sold_at') then '2.2b ok' else 'FALTA 2.2b' end,
         case when to_regclass('public.product_price_log') is not null then 'fase 3 ok' else 'FALTA fase 3' end) as resultado,
       case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sales' and column_name = 'offline_sold_at')
             and to_regclass('public.product_price_log') is not null then 'OK' else 'REVISAR' end as estado
union all
select '2. void_sale_atomic es la versión conocida (la reversión la restaura)',
       (select void_md5 from fn),
       case when (select void_md5 from fn) = '9d48c908346de23dbcb12913d93fa80a' then 'OK' else 'REVISAR: la migración se va a negar a seguir' end
union all
select '3. register_cash_diff es la versión de la 2.2b',
       (select rcd_md5 from fn),
       case when (select rcd_md5 from fn) = 'bc07e8e4946bbafe7eb45b48952f25d9' then 'OK' else 'REVISAR: la migración se va a negar a seguir' end
union all
select '4. Funciones de la fase 4 ya existentes (debería ser 0)',
       (select f4_count::text from fn),
       case when (select f4_count from fn) = 0 then 'OK' else 'REVISAR' end
union all
select '5. Columnas nuevas ya existentes en sales / sale_items (debería estar vacío)',
       coalesce((select string_agg(table_name || '.' || column_name, ', ') from information_schema.columns
                  where table_schema = 'public' and ((table_name = 'sales' and column_name in ('declared_sold_at', 'client_total', 'offline_review'))
                                                  or (table_name = 'sale_items' and column_name = 'stock_deducted'))), '(ninguna)'),
       case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sale_items' and column_name = 'stock_deducted') then 'REVISAR' else 'OK' end
union all
select '6. product_stocks: clave (product_id, store_id) y stock >= 0',
       concat_ws(' · ',
         (select string_agg(conname || '=' || pg_get_constraintdef(oid), ' / ') from pg_constraint where conrelid = 'public.product_stocks'::regclass and contype in ('p', 'c'))),
       'INFO'
union all
select '7. Productos ACTIVOS con código equivalente repetido (el control nuevo no los toca, solo impide nuevos)',
       (select grupos::text from dups), case when (select grupos from dups) = 0 then 'OK' else 'AVISO: revisarlos en Catálogo' end
union all
select '8. Existencias que no coinciden con la suma de movimientos (antes de la fase 4)',
       (select distintos || ' de ' || total from mov), 'INFO: el reporte nuevo las mostrará como informativas'
union all
select '9. Ventas con faltante de stock registrado (anulaciones viejas devuelven de más)',
       (select ventas_con_faltante::text from deficit), 'INFO'
union all
select '10. Ventas offline ya sincronizadas (2.2b)',
       (select count(*)::text from public.sales where offline_sold_at is not null), 'INFO'
union all
select '11. Cierres de caja diarios (cash_closures) existentes',
       (select count(*)::text from public.cash_closures), 'INFO'
union all
select '12. Cantidad de productos / activos',
       (select count(*) || ' / ' || count(*) filter (where active) from public.products), 'INFO'
union all
select '13. max_locks_per_transaction (importaciones grandes)',
       current_setting('max_locks_per_transaction'), case when current_setting('max_locks_per_transaction')::int >= 64 then 'OK' else 'REVISAR' end
union all
select '14. Versión de Postgres', current_setting('server_version'), 'INFO';
