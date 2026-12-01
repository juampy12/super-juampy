-- REVERSIÓN de la migración compras_etapa2 (30/11/2026).
-- Deja las tablas y funciones de compras exactamente como estaban antes de la etapa 2.
-- Solo toca objetos con prefijo compras_. No toca nada del POS.
--
-- Respaldo previo (30/11/2026 21:2x): todas las tablas compras_ tenían 0 filas
-- (items, precios, jornadas, productos, proveedores). Las definiciones de funciones de abajo
-- son copia textual de las que estaban en la base antes de migrar (pg_get_functiondef).
--
-- ANTES de correr esto con datos reales: exportar compras_consultas (se pierde al borrarla)
-- y tener en cuenta que compras_precios.cantidad_lista se elimina (las anulaciones vuelven a
-- descontar la cantidad comprada, como en la versión anterior).
-- Además hay que volver a publicar en Vercel el commit 9ecd3f6 de la rama compras-app.

begin;

drop trigger if exists compras_consultas_notificar on public.compras_consultas;
drop table if exists public.compras_consultas;
drop table if exists public.compras_ops_aplicadas;

drop function if exists public.compras_item_sumar(uuid, numeric, uuid, text);
CREATE OR REPLACE FUNCTION public.compras_item_sumar(p_id uuid, p_delta numeric)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare r record;
begin
  select * into r from public.compras_items where id = p_id and archivado_at is null for update;
  if not found then return; end if;
  if r.cantidad + p_delta <= 0 then
    if r.cantidad_comprada > 0 then
      update public.compras_items set cantidad = r.cantidad_comprada,
        estado = 'comprado' where id = p_id;
    else
      delete from public.compras_items where id = p_id;
    end if;
  else
    update public.compras_items set cantidad = r.cantidad + p_delta,
      estado = case
        when r.estado = 'sin_stock' then 'sin_stock'
        when r.cantidad_comprada <= 0 then 'pendiente'
        when r.cantidad_comprada >= r.cantidad + p_delta then 'comprado'
        else 'parcial' end
    where id = p_id;
  end if;
end $function$;

CREATE OR REPLACE FUNCTION public.compras_anular_precio(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare r public.compras_precios%rowtype; v_item public.compras_items%rowtype; v_nueva numeric;
begin
  select * into r from public.compras_precios where id = p_id for update;
  if not found or r.anulado then return; end if;
  update public.compras_precios set anulado = true, anulado_at = now() where id = p_id;
  if r.item_id is not null then
    select * into v_item from public.compras_items where id = r.item_id and archivado_at is null for update;
    if found then
      v_nueva := greatest(v_item.cantidad_comprada - r.cantidad, 0);
      update public.compras_items set cantidad_comprada = v_nueva,
        estado = case when v_nueva <= 0 then 'pendiente' when v_nueva >= v_item.cantidad then 'comprado' else 'parcial' end
      where id = v_item.id;
    end if;
  end if;
end $function$;

CREATE OR REPLACE FUNCTION public.compras_registrar_precio(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_jornada uuid;
  v_insertado uuid;
  v_item public.compras_items%rowtype;
  v_nueva numeric;
begin
  select id into v_jornada from public.compras_jornadas where finalizada_at is null limit 1;
  if v_jornada is null then
    insert into public.compras_jornadas default values on conflict do nothing returning id into v_jornada;
    if v_jornada is null then
      select id into v_jornada from public.compras_jornadas where finalizada_at is null limit 1;
    end if;
  end if;

  insert into public.compras_precios (id, producto_id, proveedor_id, item_id, jornada_id, fecha, cantidad, unidad,
    unidades_por_bulto, precio_unidad_compra, descuento_pct, precio_neto, importe_total, costo_unitario)
  values ((p->>'id')::uuid, (p->>'producto_id')::uuid, (p->>'proveedor_id')::uuid,
    nullif(p->>'item_id','')::uuid, v_jornada, coalesce((p->>'fecha')::timestamptz, now()),
    (p->>'cantidad')::numeric, nullif(p->>'unidad',''), nullif(p->>'unidades_por_bulto','')::numeric,
    (p->>'precio_unidad_compra')::numeric, coalesce((p->>'descuento_pct')::numeric, 0),
    (p->>'precio_neto')::numeric, (p->>'importe_total')::numeric, nullif(p->>'costo_unitario','')::numeric)
  on conflict (id) do nothing
  returning id into v_insertado;

  if v_insertado is null then
    return jsonb_build_object('duplicado', true, 'jornada_id', v_jornada);
  end if;

  if nullif(p->>'item_id','') is not null then
    select * into v_item from public.compras_items where id = (p->>'item_id')::uuid for update;
    if found then
      v_nueva := v_item.cantidad_comprada + (p->>'cantidad')::numeric;
      update public.compras_items set
        cantidad_comprada = v_nueva,
        estado = case when v_nueva >= v_item.cantidad then 'comprado' else 'parcial' end,
        jornada_id = v_jornada
      where id = v_item.id;
    end if;
  end if;

  update public.compras_productos set
    unidades_por_bulto = coalesce(nullif(p->>'unidades_por_bulto','')::numeric, unidades_por_bulto),
    unidad_compra = coalesce(nullif(p->>'unidad',''), unidad_compra)
  where id = (p->>'producto_id')::uuid;

  return jsonb_build_object('duplicado', false, 'jornada_id', v_jornada);
end $function$;

-- compras_notificar: se mantiene la versión que lee el canal de compras_config,
-- porque la anterior tenía el canal escrito en el código (publicado en el repositorio).
-- Si igualmente se quiere volver atrás, reemplazar por la definición con el canal fijo.

alter table public.compras_precios drop column if exists cantidad_lista;

revoke execute on function public.compras_item_sumar(uuid, numeric), public.compras_registrar_precio(jsonb),
  public.compras_anular_precio(uuid) from public, anon, authenticated;

commit;
