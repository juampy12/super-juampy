-- =============================================================================
-- Reversión de la fase 2.2 (turnos de caja) → vuelve a la fase 2.1
-- BORRADOR. NO APLICADO EN PRODUCCIÓN.
--
-- Conserva los datos: NO borra cash_movements, cash_shift_events ni las columnas
-- nuevas de cash_shifts (quedan inertes; la app de la fase 2.1 no las usa).
--   * Restaura register_cash_diff exactamente como en la fase 2.1 (md5 controlado).
--   * Elimina las funciones de apertura/movimientos/cierre/revisión.
--   * Devuelve cash_shifts a RLS desactivado (como está hoy en producción).
-- Si después se quiere borrar también las tablas y columnas nuevas, usar
-- sql/2026-12-22_caja_turnos_fase2_2_limpieza_opcional.sql (se niega si hay datos).
-- Se puede volver a aplicar la migración 2.2 después de esta reversión.
-- =============================================================================

BEGIN;

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.register_cash_diff(date,date,uuid)'::regprocedure)) <> 'faa3c19afb01c4325abc8bd9be8eb126' THEN
    RAISE EXCEPTION 'register_cash_diff no es la versión de la fase 2.2 (md5 distinto). Reversión cancelada.';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.register_cash_diff(p_date_from date, p_date_to date, p_store_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(day date, store_id uuid, store_name text, register_id uuid, register_name text, expected_cash numeric, expected_debit numeric, expected_credit numeric, expected_mp numeric, expected_cuenta_corriente numeric, expected_mixto numeric, declared_cash numeric, declared_debit numeric, declared_credit numeric, declared_mp numeric, declared_cuenta_corriente numeric, declared_mixto numeric, diff_cash numeric, diff_debit numeric, diff_credit numeric, diff_mp numeric, diff_cuenta_corriente numeric, diff_mixto numeric, diff_total numeric, abs_diff_total numeric, risk_level text, reasons text[])
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_catalog
AS $function$
  with sales_by_day as (
    -- Ventas confirmadas (las anuladas no suman), mismo criterio que el cierre.
    -- Día en hora de Argentina (UTC-3, sin horario de verano), igual que TS.
    select
      (s.created_at at time zone 'America/Argentina/Cordoba')::date as day,
      s.store_id,
      s.register_id,
      sum(a.cash_net)          as expected_cash,
      sum(a.debit)             as expected_debit,
      sum(a.credit)            as expected_credit,
      sum(a.mp)                as expected_mp,
      sum(a.cuenta_corriente)  as expected_cuenta_corriente,
      sum(a.mixto_total)       as expected_mixto
    from public.sales s
    cross join lateral public.closure_payment_amounts(s.payment, s.total) a
    where s.status = 'confirmed'
      and (s.created_at at time zone 'America/Argentina/Cordoba')::date >= p_date_from
      and (s.created_at at time zone 'America/Argentina/Cordoba')::date <= p_date_to
      and (p_store_id is null or s.store_id = p_store_id)
      and s.store_id is not null
      and s.register_id is not null
    group by 1,2,3
  ),
  closures as (
    select
      c.date as day,
      c.store_id,
      c.register_id,
      c.real_cash,
      -- Fondo de caja: primer turno del día de esa caja (si existe).
      (select sh.opening_cash
         from public.cash_shifts sh
        where sh.register_id = c.register_id
          and (sh.opened_at at time zone 'America/Argentina/Cordoba')::date = c.date
        order by sh.opened_at asc
        limit 1) as opening_cash,
      coalesce(c.total_cash, 0)             as booked_cash,
      coalesce(c.total_debit, 0)            as declared_debit,
      coalesce(c.total_credit, 0)           as declared_credit,
      coalesce(c.total_mp, 0)               as declared_mp,
      coalesce(c.total_cuenta_corriente, 0) as declared_cuenta_corriente,
      coalesce(c.total_mixto, 0)            as declared_mixto
    from public.cash_closures c
    where c.date >= p_date_from
      and c.date <= p_date_to
      and (p_store_id is null or c.store_id = p_store_id)
      and c.store_id is not null
      and c.register_id is not null
  ),
  joined as (
    select
      coalesce(s.day, c.day) as day,
      coalesce(s.store_id, c.store_id) as store_id,
      coalesce(s.register_id, c.register_id) as register_id,
      round(coalesce(s.expected_cash, 0), 2)             as expected_cash,
      round(coalesce(s.expected_debit, 0), 2)            as expected_debit,
      round(coalesce(s.expected_credit, 0), 2)           as expected_credit,
      round(coalesce(s.expected_mp, 0), 2)               as expected_mp,
      round(coalesce(s.expected_cuenta_corriente, 0), 2) as expected_cuenta_corriente,
      round(coalesce(s.expected_mixto, 0), 2)            as expected_mixto,
      c.real_cash,
      c.opening_cash,
      c.booked_cash,
      c.declared_debit, c.declared_credit, c.declared_mp, c.declared_cuenta_corriente, c.declared_mixto,
      (c.day is not null) as has_closure,
      (s.day is not null) as has_sales,
      (c.real_cash is not null) as has_count
    from sales_by_day s
    full join closures c
      on c.day = s.day and c.store_id = s.store_id and c.register_id = s.register_id
  ),
  d as (
    select j.*,
      case when j.has_count then round(j.real_cash - coalesce(j.opening_cash, 0), 2) end as decl_cash,
      case when j.has_count then round(j.real_cash - coalesce(j.opening_cash, 0) - j.expected_cash, 2) end as d_cash,
      case when j.has_closure then round(j.declared_debit - j.expected_debit, 2) end as d_debit,
      case when j.has_closure then round(j.declared_credit - j.expected_credit, 2) end as d_credit,
      case when j.has_closure then round(j.declared_mp - j.expected_mp, 2) end as d_mp,
      case when j.has_closure then round(j.declared_cuenta_corriente - j.expected_cuenta_corriente, 2) end as d_cc,
      case when j.has_closure then round(j.declared_mixto - j.expected_mixto, 2) end as d_mixto,
      case when j.has_closure then round(j.booked_cash - j.expected_cash, 2) end as d_booked_cash
    from joined j
  ),
  r as (
    select d.*,
      case when d.has_closure then
        coalesce(d.d_cash, 0) + d.d_debit + d.d_credit + d.d_mp + d.d_cc end as tot,
      case when d.has_closure then
        abs(coalesce(d.d_cash, 0)) + abs(d.d_debit) + abs(d.d_credit) + abs(d.d_mp) + abs(d.d_cc) end as abs_tot
    from d
  )
  select
    r.day,
    r.store_id,
    st.name as store_name,
    r.register_id,
    coalesce(rg.name, r.register_id::text) as register_name,
    r.expected_cash, r.expected_debit, r.expected_credit, r.expected_mp, r.expected_cuenta_corriente, r.expected_mixto,
    r.decl_cash as declared_cash,
    case when r.has_closure then round(r.declared_debit, 2) end as declared_debit,
    case when r.has_closure then round(r.declared_credit, 2) end as declared_credit,
    case when r.has_closure then round(r.declared_mp, 2) end as declared_mp,
    case when r.has_closure then round(r.declared_cuenta_corriente, 2) end as declared_cuenta_corriente,
    case when r.has_closure then round(r.declared_mixto, 2) end as declared_mixto,
    r.d_cash as diff_cash,
    r.d_debit as diff_debit,
    r.d_credit as diff_credit,
    r.d_mp as diff_mp,
    r.d_cc as diff_cuenta_corriente,
    r.d_mixto as diff_mixto,
    round(r.tot, 2) as diff_total,
    round(r.abs_tot, 2) as abs_diff_total,
    case
      when r.has_sales and not r.has_closure then 'pendiente'
      when r.has_closure and r.abs_tot >= 2000 then 'alto'
      when r.has_closure and r.abs_tot >= 500 then 'medio'
      else 'bajo'
    end as risk_level,
    array_remove(array[
      case when r.has_sales and not r.has_closure then 'No hay cierre cargado para esta caja/fecha' end,
      case when r.has_closure and not r.has_count then 'Efectivo no contado en el cierre: no se puede verificar faltante ni sobrante' end,
      case when r.has_count and r.opening_cash is null then 'Sin fondo de caja registrado para el día (se asume $0)' end,
      case when r.has_count and r.d_cash <= -0.01 then 'Faltante de efectivo: $' || abs(r.d_cash)::text end,
      case when r.has_count and r.d_cash >= 0.01 then 'Sobrante de efectivo: $' || r.d_cash::text end,
      case when r.has_closure and abs(r.d_debit) >= 0.01 then 'Débito distinto de lo asentado en el cierre: $' || r.d_debit::text end,
      case when r.has_closure and abs(r.d_credit) >= 0.01 then 'Crédito distinto de lo asentado en el cierre: $' || r.d_credit::text end,
      case when r.has_closure and abs(r.d_mp) >= 0.01 then 'Mercado Pago distinto de lo asentado en el cierre: $' || r.d_mp::text end,
      case when r.has_closure and abs(r.d_cc) >= 0.01 then 'Cuenta corriente distinta de lo asentado en el cierre: $' || r.d_cc::text end,
      case when r.has_closure and abs(r.d_booked_cash) >= 0.01 then 'Ventas o anulaciones de efectivo posteriores al cierre: $' || (-r.d_booked_cash)::text end
    ], null) as reasons
  from r
  left join public.stores st on st.id = r.store_id
  left join public.registers rg on rg.id = r.register_id
  order by r.day desc, r.store_id,
           (case when r.has_sales and not r.has_closure then 1 else 0 end) desc,
           coalesce(r.abs_tot, 0) desc;
$function$;

DROP FUNCTION IF EXISTS public.cash_shift_review(uuid, uuid, text, numeric, numeric, numeric);
DROP FUNCTION IF EXISTS public.cash_shift_close(uuid, uuid, numeric, numeric, numeric, numeric, text, boolean);
DROP FUNCTION IF EXISTS public.cash_movement_add(uuid, text, numeric, text, uuid, uuid);
DROP FUNCTION IF EXISTS public.cash_shift_open(uuid, uuid, numeric, boolean);
DROP FUNCTION IF EXISTS public.cash_shift_compute(uuid, timestamptz);

ALTER TABLE public.cash_shifts DISABLE ROW LEVEL SECURITY;

REVOKE ALL ON FUNCTION public.register_cash_diff(date, date, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_cash_diff(date, date, uuid) TO service_role;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.register_cash_diff(date,date,uuid)'::regprocedure)) <> '0d8fd4f9983bf8689458bdee6c32706c' THEN
    RAISE EXCEPTION 'La función restaurada no coincide con la fase 2.1. Reversión cancelada (no se cambió nada).';
  END IF;
END
$post$;

COMMIT;
