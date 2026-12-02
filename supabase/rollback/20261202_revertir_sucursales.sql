-- Reversión de 20261202_compras_sucursales.sql. Solo tablas/funciones compras_.
-- 1) Vuelve la función de registrar compra a la versión de la etapa 2.
create or replace function public.compras_registrar_precio(p jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_jornada uuid;
  v_insertado uuid;
  v_item public.compras_items%rowtype;
  v_nueva numeric;
  v_lista numeric := coalesce(nullif(p->>'cantidad_lista','')::numeric, 0);
begin
  select id into v_jornada from public.compras_jornadas where finalizada_at is null limit 1;
  if v_jornada is null then
    insert into public.compras_jornadas default values on conflict do nothing returning id into v_jornada;
    if v_jornada is null then
      select id into v_jornada from public.compras_jornadas where finalizada_at is null limit 1;
    end if;
  end if;

  insert into public.compras_precios (id, producto_id, proveedor_id, item_id, jornada_id, fecha, cantidad, unidad,
    unidades_por_bulto, precio_unidad_compra, descuento_pct, precio_neto, importe_total, costo_unitario, cantidad_lista)
  values ((p->>'id')::uuid, (p->>'producto_id')::uuid, (p->>'proveedor_id')::uuid,
    nullif(p->>'item_id','')::uuid, v_jornada, coalesce((p->>'fecha')::timestamptz, now()),
    (p->>'cantidad')::numeric, nullif(p->>'unidad',''), nullif(p->>'unidades_por_bulto','')::numeric,
    (p->>'precio_unidad_compra')::numeric, coalesce((p->>'descuento_pct')::numeric, 0),
    (p->>'precio_neto')::numeric, (p->>'importe_total')::numeric, nullif(p->>'costo_unitario','')::numeric,
    case when nullif(p->>'item_id','') is null then 0 else v_lista end)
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

-- 2) Quita las columnas nuevas (se pierde a qué sucursal era cada renglón/compra).
drop index if exists public.compras_precios_grupo;
alter table public.compras_precios drop constraint if exists compras_precios_sucursal_check;
alter table public.compras_precios drop column if exists grupo_id;
alter table public.compras_precios drop column if exists sucursal;
alter table public.compras_items drop constraint if exists compras_items_upb_check;
alter table public.compras_items drop constraint if exists compras_items_sucursal_check;
alter table public.compras_items drop column if exists unidades_por_bulto;
alter table public.compras_items drop column if exists sucursal;
