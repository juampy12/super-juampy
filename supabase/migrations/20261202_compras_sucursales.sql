-- Etapa 3 de la app de compras: sucursales (Av. San Martín / Alberdi) y unidades por caja/bulto en la lista.
-- Solo toca tablas y funciones con prefijo compras_. Idempotente y compatible con los datos existentes
-- (todas las columnas nuevas aceptan null; los renglones viejos quedan "sin sucursal").

-- 1) Lista: para qué sucursal es cada renglón y cuántas unidades trae cada caja/bulto pedido.
alter table public.compras_items add column if not exists sucursal text;
alter table public.compras_items add column if not exists unidades_por_bulto numeric;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'compras_items_sucursal_check') then
    alter table public.compras_items add constraint compras_items_sucursal_check check (sucursal is null or sucursal in ('san_martin','alberdi'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'compras_items_upb_check') then
    alter table public.compras_items add constraint compras_items_upb_check check (unidades_por_bulto is null or unidades_por_bulto > 0);
  end if;
end $$;

-- 2) Compras: para qué sucursal fue cada compra, y "grupo" cuando una sola compra se repartió entre las dos.
alter table public.compras_precios add column if not exists sucursal text;
alter table public.compras_precios add column if not exists grupo_id uuid;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'compras_precios_sucursal_check') then
    alter table public.compras_precios add constraint compras_precios_sucursal_check check (sucursal is null or sucursal in ('san_martin','alberdi'));
  end if;
end $$;
create index if not exists compras_precios_grupo on public.compras_precios (grupo_id) where grupo_id is not null;

-- 3) Registrar compra: igual que antes + guarda sucursal (la del renglón de la lista) y grupo.
create or replace function public.compras_registrar_precio(p jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_jornada uuid;
  v_insertado uuid;
  v_item public.compras_items%rowtype;
  v_nueva numeric;
  v_lista numeric := coalesce(nullif(p->>'cantidad_lista','')::numeric, 0);
  v_sucursal text := nullif(p->>'sucursal','');
begin
  select id into v_jornada from public.compras_jornadas where finalizada_at is null limit 1;
  if v_jornada is null then
    insert into public.compras_jornadas default values on conflict do nothing returning id into v_jornada;
    if v_jornada is null then
      select id into v_jornada from public.compras_jornadas where finalizada_at is null limit 1;
    end if;
  end if;

  if nullif(p->>'item_id','') is not null then
    select sucursal into v_sucursal from public.compras_items where id = (p->>'item_id')::uuid;
    v_sucursal := coalesce(v_sucursal, nullif(p->>'sucursal',''));
  end if;

  insert into public.compras_precios (id, producto_id, proveedor_id, item_id, jornada_id, fecha, cantidad, unidad,
    unidades_por_bulto, precio_unidad_compra, descuento_pct, precio_neto, importe_total, costo_unitario, cantidad_lista,
    sucursal, grupo_id)
  values ((p->>'id')::uuid, (p->>'producto_id')::uuid, (p->>'proveedor_id')::uuid,
    nullif(p->>'item_id','')::uuid, v_jornada, coalesce((p->>'fecha')::timestamptz, now()),
    (p->>'cantidad')::numeric, nullif(p->>'unidad',''), nullif(p->>'unidades_por_bulto','')::numeric,
    (p->>'precio_unidad_compra')::numeric, coalesce((p->>'descuento_pct')::numeric, 0),
    (p->>'precio_neto')::numeric, (p->>'importe_total')::numeric, nullif(p->>'costo_unitario','')::numeric,
    case when nullif(p->>'item_id','') is null then 0 else v_lista end,
    v_sucursal, nullif(p->>'grupo_id','')::uuid)
  on conflict (id) do nothing
  returning id into v_insertado;

  if v_insertado is null then
    return jsonb_build_object('duplicado', true, 'jornada_id', v_jornada);
  end if;

  if nullif(p->>'item_id','') is not null and v_lista > 0 then
    select * into v_item from public.compras_items where id = (p->>'item_id')::uuid for update;
    if found then
      v_nueva := v_item.cantidad_comprada + v_lista;
      update public.compras_items set
        cantidad_comprada = v_nueva,
        estado = case when v_nueva >= v_item.cantidad then 'comprado' else 'parcial' end,
        jornada_id = v_jornada
      where id = v_item.id;
    end if;
  end if;

  -- el catálogo recuerda la última unidad con contenido conocido (no pisa "caja x6" con una compra suelta)
  if nullif(p->>'unidad','') is not null then
    update public.compras_productos set
      unidad_compra = case when unidad_compra is null or nullif(p->>'unidades_por_bulto','') is not null then p->>'unidad' else unidad_compra end,
      unidades_por_bulto = case when nullif(p->>'unidades_por_bulto','') is not null then (p->>'unidades_por_bulto')::numeric
                                when unidad_compra is null then null else unidades_por_bulto end
    where id = (p->>'producto_id')::uuid;
  end if;

  return jsonb_build_object('duplicado', false, 'jornada_id', v_jornada);
end $$;

revoke execute on function public.compras_registrar_precio(jsonb) from public, anon, authenticated;
