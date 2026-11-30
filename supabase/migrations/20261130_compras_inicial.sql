-- App de compras Super Juampy. Todas las tablas con prefijo compras_.
-- Acceso solo desde el servidor (service role). RLS activo sin políticas = anon/authenticated sin acceso.
-- Es idempotente: se puede volver a correr.

create table if not exists public.compras_proveedores (
  id uuid primary key default gen_random_uuid(),
  nombre text not null,
  clave text not null unique,
  telefono text,
  notas text,
  activo boolean not null default true,
  pos_supplier_id uuid references public.suppliers(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.compras_productos (
  id uuid primary key default gen_random_uuid(),
  nombre text not null,
  marca text,
  presentacion text,
  unidad_compra text,
  unidades_por_bulto numeric check (unidades_por_bulto is null or unidades_por_bulto > 0),
  alias text[] not null default '{}',
  clave text not null unique,
  veces_pedido integer not null default 0,
  ultimo_pedido_at timestamptz,
  pos_product_id uuid,          -- futuro vínculo con public.products del POS
  codigo_barras text,           -- futuro escaneo
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.compras_jornadas (
  id uuid primary key default gen_random_uuid(),
  iniciada_at timestamptz not null default now(),
  finalizada_at timestamptz,
  resumen jsonb,
  notas text,
  created_at timestamptz not null default now()
);
create unique index if not exists compras_jornadas_una_abierta on public.compras_jornadas ((true)) where finalizada_at is null;

create table if not exists public.compras_items (
  id uuid primary key,
  producto_id uuid references public.compras_productos(id) on delete set null,
  nombre text not null,
  marca text,
  presentacion text,
  unidad text,
  cantidad numeric not null default 1 check (cantidad > 0),
  cantidad_comprada numeric not null default 0 check (cantidad_comprada >= 0),
  observaciones text,
  estado text not null default 'pendiente' check (estado in ('pendiente','parcial','comprado','sin_stock')),
  agregado_por text check (agregado_por in ('dueno','comprador')),
  orden double precision not null default 0,
  jornada_id uuid references public.compras_jornadas(id) on delete set null,
  archivado_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists compras_items_activos on public.compras_items (orden) where archivado_at is null;

create table if not exists public.compras_precios (
  id uuid primary key,
  producto_id uuid not null references public.compras_productos(id),
  proveedor_id uuid not null references public.compras_proveedores(id),
  item_id uuid references public.compras_items(id) on delete set null,
  jornada_id uuid references public.compras_jornadas(id) on delete set null,
  fecha timestamptz not null default now(),
  cantidad numeric not null check (cantidad > 0),
  unidad text,
  unidades_por_bulto numeric check (unidades_por_bulto is null or unidades_por_bulto > 0),
  precio_unidad_compra numeric not null check (precio_unidad_compra >= 0),
  descuento_pct numeric not null default 0 check (descuento_pct between 0 and 100),
  precio_neto numeric not null,
  importe_total numeric not null,
  costo_unitario numeric,
  anulado boolean not null default false,
  anulado_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists compras_precios_producto on public.compras_precios (producto_id, fecha desc);
create index if not exists compras_precios_proveedor on public.compras_precios (proveedor_id, fecha desc);
create index if not exists compras_precios_jornada on public.compras_precios (jornada_id);
create index if not exists compras_precios_fecha on public.compras_precios (fecha desc);
create index if not exists compras_precios_item on public.compras_precios (item_id);

-- Los precios nunca se sobrescriben ni se borran: solo se pueden anular.
create or replace function public.compras_precios_inmutables() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Los registros de precios no se borran: se anulan';
  end if;
  if (new.producto_id, new.proveedor_id, new.fecha, new.cantidad, new.precio_unidad_compra, new.descuento_pct, new.precio_neto, new.importe_total)
     is distinct from
     (old.producto_id, old.proveedor_id, old.fecha, old.cantidad, old.precio_unidad_compra, old.descuento_pct, old.precio_neto, old.importe_total) then
    raise exception 'Los registros de precios no se modifican: registrá una compra nueva';
  end if;
  return new;
end $$;
drop trigger if exists compras_precios_inmutables on public.compras_precios;
create trigger compras_precios_inmutables before update or delete on public.compras_precios
for each row execute function public.compras_precios_inmutables();

create or replace function public.compras_touch() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists compras_items_touch on public.compras_items;
create trigger compras_items_touch before update on public.compras_items for each row execute function public.compras_touch();
drop trigger if exists compras_productos_touch on public.compras_productos;
create trigger compras_productos_touch before update on public.compras_productos for each row execute function public.compras_touch();
drop trigger if exists compras_proveedores_touch on public.compras_proveedores;
create trigger compras_proveedores_touch before update on public.compras_proveedores for each row execute function public.compras_touch();

-- Aviso en tiempo real: solo dice "algo cambió" (sin datos); los celulares vuelven a pedir el estado por la API con su sesión.
create or replace function public.compras_notificar() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(jsonb_build_object('t', tg_table_name), 'cambio', 'compras-c28cc9a84bf5b2e1', false);
  return null;
exception when others then
  return null; -- nunca romper una escritura por el aviso
end $$;

do $$
declare t text;
begin
  foreach t in array array['compras_items','compras_precios','compras_proveedores','compras_jornadas','compras_productos'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_notificar', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each statement execute function public.compras_notificar()', t || '_notificar', t);
  end loop;
end $$;

-- ---------- Operaciones atómicas ----------

-- Sumar/restar cantidad sin pisar cambios simultáneos.
create or replace function public.compras_item_sumar(p_id uuid, p_delta numeric) returns void
language plpgsql set search_path = '' as $$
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
end $$;

-- Registra una compra (idempotente por id) y actualiza el ítem de la lista en la misma transacción.
create or replace function public.compras_registrar_precio(p jsonb) returns jsonb
language plpgsql set search_path = '' as $$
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
end $$;

-- Anular una compra: devuelve la cantidad al ítem de la lista.
create or replace function public.compras_anular_precio(p_id uuid) returns void
language plpgsql set search_path = '' as $$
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
end $$;

-- Cierra la jornada: guarda el resumen, archiva lo comprado y deja en la lista lo que faltó.
create or replace function public.compras_cerrar_jornada(p_id uuid, p_resumen jsonb) returns void
language plpgsql set search_path = '' as $$
begin
  update public.compras_jornadas set finalizada_at = now(), resumen = p_resumen
  where id = p_id and finalizada_at is null;
  if not found then return; end if;

  update public.compras_items set archivado_at = now(), jornada_id = p_id
  where archivado_at is null and estado = 'comprado';

  update public.compras_items set cantidad = cantidad - cantidad_comprada, cantidad_comprada = 0, estado = 'pendiente'
  where archivado_at is null and estado = 'parcial' and cantidad > cantidad_comprada;

  update public.compras_items set estado = 'pendiente',
    observaciones = case when coalesce(observaciones,'') ilike '%sin stock%' then observaciones
                         else trim(both ' ' from coalesce(observaciones,'') || ' (sin stock la última vez)') end
  where archivado_at is null and estado = 'sin_stock';
end $$;

-- ---------- Seguridad ----------
alter table public.compras_proveedores enable row level security;
alter table public.compras_productos enable row level security;
alter table public.compras_jornadas enable row level security;
alter table public.compras_items enable row level security;
alter table public.compras_precios enable row level security;
revoke all on public.compras_proveedores, public.compras_productos, public.compras_jornadas, public.compras_items, public.compras_precios from anon, authenticated;
revoke execute on function public.compras_notificar(), public.compras_item_sumar(uuid, numeric), public.compras_registrar_precio(jsonb),
  public.compras_anular_precio(uuid), public.compras_cerrar_jornada(uuid, jsonb),
  public.compras_precios_inmutables(), public.compras_touch() from public, anon, authenticated;
