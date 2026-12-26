-- Fase 3 — chequeo de compatibilidad en producción. SOLO LECTURA: no modifica nada.
-- Correr en el editor SQL de Supabase ANTES de aplicar 2026-12-26_carga_rapida_fase3.sql.
-- Cada fila dice qué se revisó, el resultado y si está bien para seguir.

with
cols as (
  select string_agg(column_name, ',' order by column_name) as c
  from information_schema.columns
  where table_schema = 'public' and table_name = 'products'
    and column_name in ('id','sku','name','price','active','price_updated_at','created_at','is_weighted','plu')
),
fn as (
  select string_agg(p.proname, ', ') as nombres
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname in ('product_code_matches','product_quick_create','product_price_set','products_price_audit','product_price_log_immutable')
),
trg as (
  select string_agg(tgname, ', ') as nombres
  from pg_trigger where tgrelid = 'public.products'::regclass and not tgisinternal
),
dups as (
  select count(*) as grupos, coalesce(sum(n), 0) as productos
  from (select ltrim(sku, '0') k, count(*) n
        from public.products where active and sku ~ '^[0-9]+$'
        group by 1 having count(*) > 1) t
),
inact as (
  select count(*) as n
  from (select ltrim(sku, '0') k
        from public.products where sku ~ '^[0-9]+$'
        group by 1 having count(*) filter (where active) = 1 and count(*) filter (where not active) >= 1) t
)
select '1. Columnas de products que usa la fase 3' as chequeo,
       (select c from cols) as resultado,
       case when (select c from cols) = 'active,created_at,id,is_weighted,name,plu,price,price_updated_at,sku' then 'OK' else 'REVISAR' end as estado
union all
select '2. Funciones de la fase 3 ya existentes (debería estar vacío)',
       coalesce((select nombres from fn), '(ninguna)'),
       case when (select nombres from fn) is null then 'OK' else 'REVISAR' end
union all
select '3. Tabla product_price_log ya existente (debería no existir)',
       coalesce(to_regclass('public.product_price_log')::text, '(no existe)'),
       case when to_regclass('public.product_price_log') is null then 'OK' else 'REVISAR' end
union all
select '4. Triggers actuales sobre products (informativo)',
       coalesce((select nombres from trg), '(ninguno)'), 'INFO'
union all
select '5. Grupos de códigos equivalentes con MÁS DE UN producto activo (conflictos)',
       (select grupos || ' grupos / ' || productos || ' productos' from dups),
       case when (select grupos from dups) = 0 then 'OK' else 'AVISO: la carga rápida los mostrará como conflicto; conviene revisarlos' end
union all
select '6. Códigos con un activo + variantes inactivas (ej. 4166 / 000000004166)',
       (select n::text from inact), 'INFO: ahora se elige el activo'
union all
select '7. Productos en el catálogo SEPA',
       (select count(*)::text from public.product_catalog), 'INFO'
union all
select '8. Cantidad de productos (para dimensionar el índice nuevo)',
       (select count(*)::text from public.products), 'INFO'
union all
select '9. Versión de Postgres',
       current_setting('server_version'), 'INFO';

-- Detalle de los conflictos del punto 5 (solo lectura), para revisarlos antes:
-- select ltrim(sku,'0') as codigo, string_agg(sku || ' · ' || name, '  |  ') as productos
-- from public.products where active and sku ~ '^[0-9]+$'
-- group by 1 having count(*) > 1 order by 1;
