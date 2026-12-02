-- Etapa 3b: quién anotó / cambió cada cosa (Toro, Daya, Dani, Juampy). Solo tablas compras_. Idempotente.
alter table public.compras_items add column if not exists anotado_por text;
alter table public.compras_items add column if not exists cambiado_por text;

-- Registro de movimientos de la lista (también de lo que se saca, que desaparece de la lista).
create table if not exists public.compras_movimientos (
  id uuid primary key,              -- = id de la operación: si el celular la reenvía, no se duplica
  fecha timestamptz not null default now(),
  por text,
  rol text,
  accion text not null,
  item_id uuid,
  sucursal text,
  detalle text not null
);
create index if not exists compras_movimientos_fecha on public.compras_movimientos (fecha desc);
alter table public.compras_movimientos enable row level security;
revoke all on public.compras_movimientos from anon, authenticated;
