-- Etapa 2 de la app de compras. Solo toca tablas y funciones con prefijo compras_. Idempotente.

-- 1) Cuánto descuenta cada compra del renglón de la lista, en la unidad del renglón.
--    null en registros viejos = igual a "cantidad" (eran siempre de la misma unidad).
alter table public.compras_precios add column if not exists cantidad_lista numeric check (cantidad_lista is null or cantidad_lista >= 0);

-- 2) Precios consultados (sin comprar): no suman gastos ni tocan la lista.
create table if not exists public.compras_consultas (
  id uuid primary key,
  producto_id uuid not null references public.compras_productos(id),
  proveedor_id uuid not null references public.compras_proveedores(id),
  item_id uuid references public.compras_items(id) on delete set null,
  fecha timestamptz not null default now(),
  unidad text,
  unidades_por_bulto numeric check (unidades_por_bulto is null or unidades_por_bulto > 0),
  precio_unidad_compra numeric not null check (precio_unidad_compra >= 0),
  descuento_pct numeric not null default 0 check (descuento_pct between 0 and 100),
  precio_neto numeric not null,
  costo_unitario numeric,
  notas text,
  anulado boolean not null default false,
  anulado_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists compras_consultas_producto on public.compras_consultas (producto_id, fecha desc);
create index if not exists compras_consultas_proveedor on public.compras_consultas (proveedor_id, fecha desc);

-- 3) Operaciones ya aplicadas: evita sumar dos veces si el celular reenvía un cambio
--    (por ejemplo, cuando se corta internet justo después de guardar).
create table if not exists public.compras_ops_aplicadas (
  op_id uuid primary key,
  aplicada_at timestamptz not null default now()
);

-- 4) Configuración privada (el canal de tiempo real no queda escrito en el repositorio).
create table if not exists public.compras_config (
  clave text primary key,
  valor text not null
);

create or replace function public.compras_notificar() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_topic text;
begin
  select valor into v_topic from public.compras_config where clave = 'realtime_topic';
  if v_topic is not null then
    perform realtime.send(jsonb_build_object('t', tg_table_name), 'cambio', v_topic, false);
  end if;
  return null;
exception when others then
  return null; -- nunca romper una escritura por el aviso
end $$;

drop trigger if exists compras_consultas_notificar on public.compras_consultas;
create trigger compras_consultas_notificar after insert or update or delete on public.compras_consultas
for each statement execute function public.compras_notificar();

-- 5) Sumar/restar: atómico, idempotente por op_id y sin mezclar unidades.
drop function if exists public.compras_item_sumar(uuid, numeric);
create or replace function public.compras_item_sumar(p_id uuid, p_delta numeric, p_op_id uuid default null, p_unidad text default null)
returns text
language plpgsql set search_path = '' as $$
declare r record; v_ok uuid;
begin
  if p_op_id is not null then
    insert into public.compras_ops_aplicadas (op_id) values (p_op_id) on conflict do nothing returning op_id into v_ok;
    if v_ok is null then return 'duplicada'; end if;
  end if;
  select * into r from public.compras_items where id = p_id and archivado_at is null for update;
  if not found then return 'no_existe'; end if;
  if p_unidad is not null and r.unidad is not null and p_unidad <> r.unidad then
    raise exception 'Unidad distinta: el renglón está en % y se quiso sumar en %', r.unidad, p_unidad;
  end if;
  if r.cantidad + p_delta <= 0 then
    if r.cantidad_comprada > 0 then
      update public.compras_items set cantidad = r.cantidad_comprada, estado = 'comprado' where id = p_id;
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
  return 'ok';
end $$;

-- 6) Registrar compra: descuenta del renglón SOLO "cantidad_lista" (ya convertida a la unidad del renglón).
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

-- 7) Anular: devuelve al renglón exactamente lo que había descontado.
create or replace function public.compras_anular_precio(p_id uuid) returns void
language plpgsql set search_path = '' as $$
declare r public.compras_precios%rowtype; v_item public.compras_items%rowtype; v_nueva numeric; v_desc numeric;
begin
  select * into r from public.compras_precios where id = p_id for update;
  if not found or r.anulado then return; end if;
  update public.compras_precios set anulado = true, anulado_at = now() where id = p_id;
  v_desc := coalesce(r.cantidad_lista, r.cantidad);
  if r.item_id is not null and v_desc > 0 then
    select * into v_item from public.compras_items where id = r.item_id and archivado_at is null for update;
    if found then
      v_nueva := greatest(v_item.cantidad_comprada - v_desc, 0);
      update public.compras_items set cantidad_comprada = v_nueva,
        estado = case when v_nueva <= 0 then (case when v_item.estado = 'sin_stock' then 'sin_stock' else 'pendiente' end)
                      when v_nueva >= v_item.cantidad then 'comprado' else 'parcial' end
      where id = v_item.id;
    end if;
  end if;
end $$;

-- 8) Seguridad: nada accesible con la clave pública.
alter table public.compras_consultas enable row level security;
alter table public.compras_ops_aplicadas enable row level security;
alter table public.compras_config enable row level security;
revoke all on public.compras_consultas, public.compras_ops_aplicadas, public.compras_config from anon, authenticated;
revoke execute on function public.compras_notificar(), public.compras_item_sumar(uuid, numeric, uuid, text),
  public.compras_registrar_precio(jsonb), public.compras_anular_precio(uuid) from public, anon, authenticated;
