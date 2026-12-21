-- =============================================================================
-- REVERSIÓN de sql/2026-12-21_register_cash_diff_fase2_1.sql
-- Restaura register_cash_diff EXACTAMENTE como está hoy en producción
-- (md5(pg_get_functiondef) = e573b3399f81df8b9030cd4f52b66819, verificado por
-- consulta de solo lectura el 21/12/2026), deja sus permisos como hoy
-- ({postgres=X, service_role=X}) y elimina las funciones auxiliares nuevas.
-- No toca tablas ni datos.
--
-- El cuerpo original en producción usa saltos de línea CRLF. Para que este
-- archivo funcione igual aunque git/editores conviertan los finales de línea,
-- el cuerpo se guarda con LF y se reconvierte a CRLF al ejecutar. Al final se
-- verifica el md5: si no coincide, la transacción entera se revierte.
-- =============================================================================

BEGIN;

DO $do$
DECLARE
  v_body text := $body$
  with sales_by_day as (
    select
      (s.created_at at time zone 'America/Argentina/Cordoba')::date as day,
      s.store_id,
      s.register_id,

      sum(coalesce((s.payment->'breakdown'->>'cash')::numeric, 0)) as expected_cash,
      sum(coalesce((s.payment->'breakdown'->>'debit')::numeric, 0)) as expected_debit,
      sum(coalesce((s.payment->'breakdown'->>'credit')::numeric, 0)) as expected_credit,
      sum(coalesce((s.payment->'breakdown'->>'mp')::numeric, 0)) as expected_mp,
      sum(coalesce((s.payment->'breakdown'->>'cuenta_corriente')::numeric, 0)) as expected_cuenta_corriente,
      sum(coalesce((s.payment->'breakdown'->>'mixto')::numeric, 0)) as expected_mixto
    from public.sales s
    where s.status in ('confirmed','completed')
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

      coalesce(c.total_cash, 0) as declared_cash,
      coalesce(c.total_debit, 0) as declared_debit,
      coalesce(c.total_credit, 0) as declared_credit,
      coalesce(c.total_mp, 0) as declared_mp,
      coalesce(c.total_cuenta_corriente, 0) as declared_cuenta_corriente,
      coalesce(c.total_mixto, 0) as declared_mixto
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

      coalesce(s.expected_cash, 0) as expected_cash,
      coalesce(s.expected_debit, 0) as expected_debit,
      coalesce(s.expected_credit, 0) as expected_credit,
      coalesce(s.expected_mp, 0) as expected_mp,
      coalesce(s.expected_cuenta_corriente, 0) as expected_cuenta_corriente,
      coalesce(s.expected_mixto, 0) as expected_mixto,

      c.declared_cash,
      c.declared_debit,
      c.declared_credit,
      c.declared_mp,
      c.declared_cuenta_corriente,
      c.declared_mixto,

      (c.day is not null) as has_closure,
      (s.day is not null) as has_sales
    from sales_by_day s
    full join closures c
      on c.day = s.day
     and c.store_id = s.store_id
     and c.register_id = s.register_id
  )
  select
    j.day,
    j.store_id,
    st.name as store_name,
    j.register_id,
    coalesce(rg.name, j.register_id::text) as register_name,

    round(j.expected_cash, 2),
    round(j.expected_debit, 2),
    round(j.expected_credit, 2),
    round(j.expected_mp, 2),
    round(j.expected_cuenta_corriente, 2),
    round(j.expected_mixto, 2),

    case when j.has_closure then round(j.declared_cash,2) else null end as declared_cash,
    case when j.has_closure then round(j.declared_debit,2) else null end as declared_debit,
    case when j.has_closure then round(j.declared_credit,2) else null end as declared_credit,
    case when j.has_closure then round(j.declared_mp,2) else null end as declared_mp,
    case when j.has_closure then round(j.declared_cuenta_corriente,2) else null end as declared_cuenta_corriente,
    case when j.has_closure then round(j.declared_mixto,2) else null end as declared_mixto,

    case when j.has_closure then round(j.declared_cash - j.expected_cash,2) else null end as diff_cash,
    case when j.has_closure then round(j.declared_debit - j.expected_debit,2) else null end as diff_debit,
    case when j.has_closure then round(j.declared_credit - j.expected_credit,2) else null end as diff_credit,
    case when j.has_closure then round(j.declared_mp - j.expected_mp,2) else null end as diff_mp,
    case when j.has_closure then round(j.declared_cuenta_corriente - j.expected_cuenta_corriente,2) else null end as diff_cuenta_corriente,
    case when j.has_closure then round(j.declared_mixto - j.expected_mixto,2) else null end as diff_mixto,

    case when j.has_closure then round(
      (j.declared_cash - j.expected_cash)
    + (j.declared_debit - j.expected_debit)
    + (j.declared_credit - j.expected_credit)
    + (j.declared_mp - j.expected_mp)
    + (j.declared_cuenta_corriente - j.expected_cuenta_corriente)
    + (j.declared_mixto - j.expected_mixto), 2
    ) else null end as diff_total,

    case when j.has_closure then round(abs(
      (j.declared_cash - j.expected_cash)
    + (j.declared_debit - j.expected_debit)
    + (j.declared_credit - j.expected_credit)
    + (j.declared_mp - j.expected_mp)
    + (j.declared_cuenta_corriente - j.expected_cuenta_corriente)
    + (j.declared_mixto - j.expected_mixto)
    ), 2
    ) else null end as abs_diff_total,

    case
      when j.has_sales and not j.has_closure then 'pendiente'
      when j.has_closure and abs(
        (j.declared_cash - j.expected_cash)
      + (j.declared_debit - j.expected_debit)
      + (j.declared_credit - j.expected_credit)
      + (j.declared_mp - j.expected_mp)
      + (j.declared_cuenta_corriente - j.expected_cuenta_corriente)
      + (j.declared_mixto - j.expected_mixto)
      ) >= 2000 then 'alto'
      when j.has_closure and abs(
        (j.declared_cash - j.expected_cash)
      + (j.declared_debit - j.expected_debit)
      + (j.declared_credit - j.expected_credit)
      + (j.declared_mp - j.expected_mp)
      + (j.declared_cuenta_corriente - j.expected_cuenta_corriente)
      + (j.declared_mixto - j.expected_mixto)
      ) >= 500 then 'medio'
      else 'bajo'
    end as risk_level,

    array_remove(array[
      case when j.has_sales and not j.has_closure then 'No hay cierre cargado para esta caja/fecha' end,
      case when j.has_closure and j.declared_cash = 0 and j.expected_cash > 0 then 'Cierre efectivo en 0 pero ventas con efectivo > 0' end,
      case when j.has_closure and abs(j.declared_cash - j.expected_cash) >= 500 then 'Diferencia en efectivo: $' || round(j.declared_cash - j.expected_cash,2)::text end,
      case when j.has_closure and abs(j.declared_debit - j.expected_debit) >= 500 then 'Diferencia en débito: $' || round(j.declared_debit - j.expected_debit,2)::text end,
      case when j.has_closure and abs(j.declared_mp - j.expected_mp) >= 500 then 'Diferencia en MP: $' || round(j.declared_mp - j.expected_mp,2)::text end
    ], null) as reasons

  from joined j
  left join public.stores st on st.id = j.store_id
  left join public.registers rg on rg.id = j.register_id
  order by j.day desc, j.store_id, (case when j.has_sales and not j.has_closure then 1 else 0 end) desc,
           coalesce(abs(
             (j.declared_cash - j.expected_cash)
           + (j.declared_debit - j.expected_debit)
           + (j.declared_credit - j.expected_credit)
           + (j.declared_mp - j.expected_mp)
           + (j.declared_cuenta_corriente - j.expected_cuenta_corriente)
           + (j.declared_mixto - j.expected_mixto)
           ), 0) desc;
$body$;
BEGIN
  EXECUTE 'CREATE OR REPLACE FUNCTION public.register_cash_diff(p_date_from date, p_date_to date, p_store_id uuid DEFAULT NULL::uuid)'
    || ' RETURNS TABLE(day date, store_id uuid, store_name text, register_id uuid, register_name text, expected_cash numeric, expected_debit numeric, expected_credit numeric, expected_mp numeric, expected_cuenta_corriente numeric, expected_mixto numeric, declared_cash numeric, declared_debit numeric, declared_credit numeric, declared_mp numeric, declared_cuenta_corriente numeric, declared_mixto numeric, diff_cash numeric, diff_debit numeric, diff_credit numeric, diff_mp numeric, diff_cuenta_corriente numeric, diff_mixto numeric, diff_total numeric, abs_diff_total numeric, risk_level text, reasons text[])'
    || ' LANGUAGE sql STABLE AS '
    || quote_literal(replace(replace(v_body, E'\r\n', E'\n'), E'\n', E'\r\n'));
END
$do$;

REVOKE ALL ON FUNCTION public.register_cash_diff(date, date, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_cash_diff(date, date, uuid) TO service_role;

DROP FUNCTION IF EXISTS public.closure_payment_amounts(jsonb, numeric);
DROP FUNCTION IF EXISTS public.closure_num(jsonb);

-- Control: la función restaurada debe ser byte a byte la de producción.
DO $chk$
BEGIN
  IF md5(pg_get_functiondef('public.register_cash_diff(date,date,uuid)'::regprocedure)) <> 'e573b3399f81df8b9030cd4f52b66819' THEN
    RAISE EXCEPTION 'La reversión no reprodujo la definición original (md5 distinto). Se revierte todo.';
  END IF;
END
$chk$;

COMMIT;
