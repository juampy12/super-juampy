-- Reversión de 20261202b_compras_quien_anoto.sql (se pierde quién anotó cada cosa).
drop table if exists public.compras_movimientos;
alter table public.compras_items drop column if exists cambiado_por;
alter table public.compras_items drop column if exists anotado_por;
