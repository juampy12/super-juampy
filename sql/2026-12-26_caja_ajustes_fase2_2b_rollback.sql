-- =============================================================================
-- Reversión de la fase 2.2b (ajustes de caja) → vuelve a la fase 2.2
-- BORRADOR. NO APLICADO EN PRODUCCIÓN.
--
-- Conserva los datos: NO borra cash_risk_settings, cash_settings_log ni la
-- columna sales.offline_sold_at (quedan inertes; la app de la 2.2 no los usa).
--   * Restaura register_cash_diff, cash_shift_compute, cash_movement_add y
--     cash_shift_close exactamente como en la 2.2 (md5 controlado al final).
--   * Elimina sale_shift, sales_for_business_day, cash_risk_settings_set y las
--     protecciones de cash_shifts y cash_movements.
-- Para borrar también lo nuevo: sql/2026-12-26_caja_ajustes_fase2_2b_limpieza_opcional.sql
-- Después de esta reversión se puede volver a aplicar la 2.2b, o revertir la 2.2.
-- =============================================================================

BEGIN;

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.register_cash_diff(date,date,uuid)'::regprocedure)) <> 'bc07e8e4946bbafe7eb45b48952f25d9' THEN
    RAISE EXCEPTION 'register_cash_diff no es la versión de la fase 2.2b (md5 distinto). Reversión cancelada.';
  END IF;
END
$pre$;

DROP TRIGGER IF EXISTS cash_shifts_guard_trg ON public.cash_shifts;
DROP TRIGGER IF EXISTS cash_movements_no_update ON public.cash_movements;
DROP FUNCTION IF EXISTS public.cash_shifts_guard();
DROP FUNCTION IF EXISTS public.cash_movements_immutable();
DROP FUNCTION IF EXISTS public.cash_risk_settings_set(uuid, uuid, numeric, numeric, boolean);
DROP FUNCTION IF EXISTS public.sales_for_business_day(date, uuid, uuid);

CREATE OR REPLACE FUNCTION public.register_cash_diff(p_date_from date, p_date_to date, p_store_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(day date, store_id uuid, store_name text, register_id uuid, register_name text, expected_cash numeric, expected_debit numeric, expected_credit numeric, expected_mp numeric, expected_cuenta_corriente numeric, expected_mixto numeric, declared_cash numeric, declared_debit numeric, declared_credit numeric, declared_mp numeric, declared_cuenta_corriente numeric, declared_mixto numeric, diff_cash numeric, diff_debit numeric, diff_credit numeric, diff_mp numeric, diff_cuenta_corriente numeric, diff_mixto numeric, diff_total numeric, abs_diff_total numeric, risk_level text, reasons text[])
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_catalog
AS $function$
  with sales_attr as (
    select s.store_id, s.register_id, a.cash_net, a.debit, a.credit, a.mp,
           a.cuenta_corriente, a.mixto_total, cov.id as shift_id,
           coalesce(cov.bday, (s.created_at at time zone 'America/Argentina/Cordoba')::date) as bday
    from public.sales s
    cross join lateral public.closure_payment_amounts(s.payment, s.total) a
    left join lateral (
      select sh.id,
             coalesce(sh.business_date, (sh.opened_at at time zone 'America/Argentina/Cordoba')::date) as bday
      from public.cash_shifts sh
      where sh.register_id = s.register_id
        and sh.opened_by is not null
        and sh.opened_at <= s.created_at
        and (sh.closed_at is null or s.created_at < sh.closed_at)
      order by sh.opened_at desc
      limit 1
    ) cov on true
    where s.status = 'confirmed'
      and s.store_id is not null
      and s.register_id is not null
      and (p_store_id is null or s.store_id = p_store_id)
      and s.created_at >= ((p_date_from - 7)::timestamp at time zone 'America/Argentina/Cordoba')
      and s.created_at <  ((p_date_to + 8)::timestamp at time zone 'America/Argentina/Cordoba')
  ),
  sales_by_day as (
    select bday as day, sa.store_id, sa.register_id,
           sum(sa.cash_net) as cash_sales, sum(sa.debit) as e_debit, sum(sa.credit) as e_credit,
           sum(sa.mp) as e_mp, sum(sa.cuenta_corriente) as e_cc, sum(sa.mixto_total) as e_mixto,
           count(*) filter (where sa.shift_id is null) as n_outside,
           coalesce(sum(sa.cash_net) filter (where sa.shift_id is null), 0) as cash_outside
    from sales_attr sa
    where sa.bday between p_date_from and p_date_to
    group by 1, 2, 3
  ),
  live_by_shift as (
    select sa.shift_id, sum(sa.cash_net) as cash_net
    from sales_attr sa where sa.shift_id is not null group by 1
  ),
  shifts as (
    select sh.*,
           coalesce(sh.business_date, (sh.opened_at at time zone 'America/Argentina/Cordoba')::date) as bday,
           coalesce(m.cin, 0) as cin, coalesce(m.cout, 0) as cout,
           coalesce(l.cash_net, 0) as live_cash
    from public.cash_shifts sh
    left join lateral (
      select sum(amount) filter (where kind = 'ingreso') as cin,
             sum(amount) filter (where kind = 'retiro') as cout
      from public.cash_movements cm where cm.shift_id = sh.id
    ) m on true
    left join live_by_shift l on l.shift_id = sh.id
    where sh.opened_by is not null
      and coalesce(sh.business_date, (sh.opened_at at time zone 'America/Argentina/Cordoba')::date) between p_date_from and p_date_to
      and (p_store_id is null or sh.store_id = p_store_id)
  ),
  shift_stats as (
    select sh.bday as day, sh.store_id, sh.register_id,
           count(*) as n_shifts,
           count(*) filter (where sh.status = 'open') as n_open,
           count(*) filter (where sh.status = 'closed' and sh.counted_cash is null) as n_uncounted,
           sum(sh.counted_cash - sh.opening_cash) filter (where sh.counted_cash is not null) as counted_net,
           coalesce(sum(sh.opening_cash - sh.handover_expected) filter (where sh.handover_expected is not null), 0) as handover_diff,
           sum(sh.cin) as cash_in, sum(sh.cout) as cash_out,
           bool_and(sh.declared_debit is not null) as all_debit,
           bool_and(sh.declared_credit is not null) as all_credit,
           bool_and(sh.declared_mp is not null) as all_mp,
           sum(sh.declared_debit) as d_debit, sum(sh.declared_credit) as d_credit, sum(sh.declared_mp) as d_mp,
           count(*) filter (where sh.review_status = 'pendiente') as n_review,
           coalesce(sum(sh.live_cash - sh.cash_sales_net) filter (where sh.status = 'closed' and sh.cash_sales_net is not null), 0) as late_cash
    from shifts sh
    group by 1, 2, 3
  ),
  joined as (
    select coalesce(s.day, t.day) as day,
           coalesce(s.store_id, t.store_id) as store_id,
           coalesce(s.register_id, t.register_id) as register_id,
           round(coalesce(s.cash_sales, 0) + coalesce(t.cash_in, 0) - coalesce(t.cash_out, 0), 2) as e_cash,
           round(coalesce(s.e_debit, 0), 2) as e_debit,
           round(coalesce(s.e_credit, 0), 2) as e_credit,
           round(coalesce(s.e_mp, 0), 2) as e_mp,
           round(coalesce(s.e_cc, 0), 2) as e_cc,
           round(coalesce(s.e_mixto, 0), 2) as e_mixto,
           coalesce(s.n_outside, 0) as n_outside,
           round(coalesce(s.cash_outside, 0), 2) as cash_outside,
           coalesce(t.n_shifts, 0) as n_shifts,
           coalesce(t.n_open, 0) as n_open,
           coalesce(t.n_uncounted, 0) as n_uncounted,
           t.counted_net, coalesce(t.handover_diff, 0) as handover_diff,
           round(coalesce(t.cash_in, 0), 2) as cash_in, round(coalesce(t.cash_out, 0), 2) as cash_out,
           t.all_debit, t.all_credit, t.all_mp, t.d_debit, t.d_credit, t.d_mp,
           coalesce(t.n_review, 0) as n_review,
           round(coalesce(t.late_cash, 0), 2) as late_cash,
           (s.day is not null) as has_sales
    from sales_by_day s
    full join shift_stats t
      on t.day = s.day and t.store_id = s.store_id and t.register_id = s.register_id
  ),
  d as (
    select j.*,
           (j.n_shifts > 0 and j.n_open = 0 and j.n_uncounted = 0) as complete
    from joined j
  ),
  d2 as (
    select d.*,
      case when d.complete then round(coalesce(d.counted_net, 0) + d.handover_diff, 2) end as decl_cash,
      case when d.complete then
        case when d.all_debit then round(d.d_debit, 2) when d.e_debit = 0 and d.d_debit is null then 0 end end as decl_debit,
      case when d.complete then
        case when d.all_credit then round(d.d_credit, 2) when d.e_credit = 0 and d.d_credit is null then 0 end end as decl_credit,
      case when d.complete then
        case when d.all_mp then round(d.d_mp, 2) when d.e_mp = 0 and d.d_mp is null then 0 end end as decl_mp
    from d
  ),
  r as (
    select d2.*,
      round(d2.decl_cash - d2.e_cash, 2) as df_cash,
      round(d2.decl_debit - d2.e_debit, 2) as df_debit,
      round(d2.decl_credit - d2.e_credit, 2) as df_credit,
      round(d2.decl_mp - d2.e_mp, 2) as df_mp
    from d2
  ),
  r2 as (
    select r.*,
      case when r.complete then
        coalesce(r.df_cash, 0) + coalesce(r.df_debit, 0) + coalesce(r.df_credit, 0) + coalesce(r.df_mp, 0) end as tot,
      case when r.complete then
        abs(coalesce(r.df_cash, 0)) + abs(coalesce(r.df_debit, 0)) + abs(coalesce(r.df_credit, 0)) + abs(coalesce(r.df_mp, 0)) end as abs_tot,
      (r.complete and ((r.e_debit <> 0 and r.decl_debit is null) or (r.e_credit <> 0 and r.decl_credit is null)
                       or (r.e_mp <> 0 and r.decl_mp is null))) as unreconciled
    from r
  )
  select
    r2.day,
    r2.store_id,
    st.name as store_name,
    r2.register_id,
    coalesce(rg.name, r2.register_id::text) as register_name,
    r2.e_cash as expected_cash, r2.e_debit as expected_debit, r2.e_credit as expected_credit,
    r2.e_mp as expected_mp, r2.e_cc as expected_cuenta_corriente, r2.e_mixto as expected_mixto,
    r2.decl_cash as declared_cash,
    r2.decl_debit as declared_debit,
    r2.decl_credit as declared_credit,
    r2.decl_mp as declared_mp,
    null::numeric as declared_cuenta_corriente,
    null::numeric as declared_mixto,
    r2.df_cash as diff_cash,
    r2.df_debit as diff_debit,
    r2.df_credit as diff_credit,
    r2.df_mp as diff_mp,
    null::numeric as diff_cuenta_corriente,
    null::numeric as diff_mixto,
    round(r2.tot, 2) as diff_total,
    round(r2.abs_tot, 2) as abs_diff_total,
    case
      when r2.n_shifts = 0 or r2.n_open > 0 then 'pendiente'
      when r2.n_uncounted > 0 then 'sin_conteo'
      when r2.abs_tot >= 2000 then 'alto'
      when r2.abs_tot >= 500 or r2.n_outside > 0 or r2.late_cash <> 0 or r2.n_review > 0 then 'medio'
      when r2.unreconciled then 'sin_conciliar'
      else 'bajo'
    end as risk_level,
    array_remove(array[
      case when r2.n_shifts = 0 and r2.has_sales then 'Hay ventas pero la caja no se abrió: falta apertura con fondo y cierre con conteo' end,
      case when r2.n_open > 0 then 'Turno abierto: falta cerrar la caja con el conteo de efectivo' end,
      case when r2.n_uncounted > 0 then 'Turno cerrado sin conteo de efectivo (cierre administrativo): no se puede verificar faltante ni sobrante' end,
      case when r2.df_cash <= -0.01 then 'Faltante de efectivo: $' || abs(r2.df_cash)::text end,
      case when r2.df_cash >= 0.01 then 'Sobrante de efectivo: $' || r2.df_cash::text end,
      case when r2.n_shifts > 0 and r2.handover_diff <> 0 then 'Diferencia en el traspaso entre turnos: $' || r2.handover_diff::text end,
      case when r2.n_outside > 0 then r2.n_outside::text || ' venta(s) con la caja cerrada (fuera de turno), efectivo $' || r2.cash_outside::text end,
      case when r2.late_cash <> 0 then 'Ventas o anulaciones de efectivo posteriores al cierre del turno: $' || r2.late_cash::text end,
      case when abs(r2.df_debit) >= 0.01 then 'Débito: el cierre de lote difiere de lo asentado: $' || r2.df_debit::text end,
      case when abs(r2.df_credit) >= 0.01 then 'Crédito: el cierre de lote difiere de lo asentado: $' || r2.df_credit::text end,
      case when abs(r2.df_mp) >= 0.01 then 'Mercado Pago: lo informado difiere de lo asentado: $' || r2.df_mp::text end,
      case when r2.complete and r2.e_debit <> 0 and r2.decl_debit is null then 'Débito sin conciliar ($' || r2.e_debit::text || ' asentado)' end,
      case when r2.complete and r2.e_credit <> 0 and r2.decl_credit is null then 'Crédito sin conciliar ($' || r2.e_credit::text || ' asentado)' end,
      case when r2.complete and r2.e_mp <> 0 and r2.decl_mp is null then 'Mercado Pago sin conciliar ($' || r2.e_mp::text || ' asentado)' end,
      case when r2.n_review > 0 then r2.n_review::text || ' turno(s) con diferencia pendiente de revisión' end,
      case when r2.cash_out <> 0 or r2.cash_in <> 0 then 'Retiros: $' || r2.cash_out::text || ' · Ingresos: $' || r2.cash_in::text end
    ], null) as reasons
  from r2
  left join public.stores st on st.id = r2.store_id
  left join public.registers rg on rg.id = r2.register_id
  order by r2.day desc, r2.store_id,
           (case when r2.n_shifts = 0 or r2.n_open > 0 or r2.n_uncounted > 0 then 1 else 0 end) desc,
           coalesce(r2.abs_tot, 0) desc;
$function$;

CREATE OR REPLACE FUNCTION public.cash_shift_compute(p_shift_id uuid, p_until timestamptz)
RETURNS TABLE(sales_count integer, sales_total numeric, cash_sales_net numeric,
              cash_in_total numeric, cash_out_total numeric,
              system_debit numeric, system_credit numeric, system_mp numeric,
              system_cuenta_corriente numeric)
LANGUAGE sql STABLE SET search_path = public, pg_catalog
AS $fn$
  WITH sh AS (SELECT * FROM public.cash_shifts WHERE id = p_shift_id),
  s AS (
    SELECT count(*)::int AS n, coalesce(sum(x.total), 0) AS tot,
           coalesce(sum(a.cash_net), 0) AS cash, coalesce(sum(a.debit), 0) AS debit,
           coalesce(sum(a.credit), 0) AS credit, coalesce(sum(a.mp), 0) AS mp,
           coalesce(sum(a.cuenta_corriente), 0) AS cc
    FROM sh
    JOIN public.sales x ON x.register_id = sh.register_id
                       AND x.status = 'confirmed'
                       AND x.created_at >= sh.opened_at
                       AND x.created_at < p_until
    CROSS JOIN LATERAL public.closure_payment_amounts(x.payment, x.total) a
  ),
  m AS (
    SELECT coalesce(sum(amount) FILTER (WHERE kind = 'ingreso'), 0) AS cin,
           coalesce(sum(amount) FILTER (WHERE kind = 'retiro'), 0) AS cout
    FROM public.cash_movements WHERE shift_id = p_shift_id
  )
  SELECT s.n, round(s.tot, 2), round(s.cash, 2), round(m.cin, 2), round(m.cout, 2),
         round(s.debit, 2), round(s.credit, 2), round(s.mp, 2), round(s.cc, 2)
  FROM s, m
$fn$;

CREATE OR REPLACE FUNCTION public.cash_movement_add(p_shift_id uuid, p_kind text, p_amount numeric,
                                                    p_reason text, p_employee_id uuid,
                                                    p_authorized_by uuid DEFAULT NULL)
RETURNS public.cash_movements
LANGUAGE plpgsql SET search_path = public, pg_catalog
AS $fn$
DECLARE
  v_sh public.cash_shifts;
  v_row public.cash_movements;
BEGIN
  SELECT * INTO v_sh FROM public.cash_shifts WHERE id = p_shift_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'turno_inexistente: el turno no existe'; END IF;
  IF v_sh.status <> 'open' OR v_sh.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'turno_cerrado: el turno ya está cerrado';
  END IF;
  IF p_kind NOT IN ('retiro', 'ingreso') THEN RAISE EXCEPTION 'tipo_invalido: tipo de movimiento inválido'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 100000000 THEN
    RAISE EXCEPTION 'importe_invalido: el importe tiene que ser mayor a 0';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN
    RAISE EXCEPTION 'motivo_invalido: indicá el motivo (mínimo 3 letras)';
  END IF;

  INSERT INTO public.cash_movements (shift_id, kind, amount, reason, employee_id, authorized_by)
  VALUES (p_shift_id, p_kind, round(p_amount, 2), left(btrim(p_reason), 200), p_employee_id, p_authorized_by)
  RETURNING * INTO v_row;

  INSERT INTO public.cash_shift_events (shift_id, event, employee_id, data)
  VALUES (p_shift_id, p_kind, p_employee_id,
          jsonb_build_object('movement_id', v_row.id, 'amount', v_row.amount, 'reason', v_row.reason,
                             'authorized_by', p_authorized_by));
  RETURN v_row;
END
$fn$;

CREATE OR REPLACE FUNCTION public.cash_shift_close(p_shift_id uuid, p_employee_id uuid,
                                                   p_counted_cash numeric,
                                                   p_declared_debit numeric DEFAULT NULL,
                                                   p_declared_credit numeric DEFAULT NULL,
                                                   p_declared_mp numeric DEFAULT NULL,
                                                   p_note text DEFAULT NULL,
                                                   p_admin boolean DEFAULT false)
RETURNS public.cash_shifts
LANGUAGE plpgsql SET search_path = public, pg_catalog
AS $fn$
DECLARE
  v_sh public.cash_shifts;
  v_t record;
  v_now timestamptz := now();
  v_expected numeric;
  v_diff numeric;
  v_needs_review boolean;
BEGIN
  SELECT * INTO v_sh FROM public.cash_shifts WHERE id = p_shift_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'turno_inexistente: el turno no existe'; END IF;
  IF v_sh.status <> 'open' OR v_sh.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'turno_cerrado: el turno ya está cerrado';
  END IF;
  IF NOT p_admin AND p_counted_cash IS NULL THEN
    RAISE EXCEPTION 'falta_conteo: para cerrar la caja hay que ingresar el efectivo contado';
  END IF;
  IF p_counted_cash IS NOT NULL AND (p_counted_cash < 0 OR p_counted_cash > 100000000) THEN
    RAISE EXCEPTION 'conteo_invalido: el efectivo contado no es válido';
  END IF;
  IF coalesce(p_declared_debit, 0) < 0 OR coalesce(p_declared_credit, 0) < 0 OR coalesce(p_declared_mp, 0) < 0 THEN
    RAISE EXCEPTION 'lote_invalido: los totales de cierre de lote no pueden ser negativos';
  END IF;
  IF p_admin AND (p_note IS NULL OR length(btrim(p_note)) < 3) THEN
    RAISE EXCEPTION 'motivo_invalido: el cierre administrativo requiere motivo';
  END IF;

  SELECT * INTO v_t FROM public.cash_shift_compute(p_shift_id, v_now);
  v_expected := round(coalesce(v_sh.opening_cash, 0) + v_t.cash_sales_net + v_t.cash_in_total - v_t.cash_out_total, 2);
  v_diff := CASE WHEN p_counted_cash IS NOT NULL THEN round(p_counted_cash - v_expected, 2) END;
  v_needs_review := p_counted_cash IS NULL
    OR abs(v_diff) >= 0.01
    OR (v_sh.handover_expected IS NOT NULL AND v_sh.opening_cash <> v_sh.handover_expected)
    OR (p_declared_debit IS NOT NULL AND abs(p_declared_debit - v_t.system_debit) >= 0.01)
    OR (p_declared_credit IS NOT NULL AND abs(p_declared_credit - v_t.system_credit) >= 0.01)
    OR (p_declared_mp IS NOT NULL AND abs(p_declared_mp - v_t.system_mp) >= 0.01);

  UPDATE public.cash_shifts SET
    status = 'closed', closed_at = v_now, closed_by = p_employee_id,
    counted_cash = round(p_counted_cash, 2),
    counted_at = CASE WHEN p_counted_cash IS NOT NULL THEN v_now END,
    closing_cash = round(p_counted_cash, 2),
    sales_count = v_t.sales_count, sales_total = v_t.sales_total,
    cash_sales_net = v_t.cash_sales_net, cash_in_total = v_t.cash_in_total, cash_out_total = v_t.cash_out_total,
    expected_cash = v_expected, cash_diff = v_diff,
    system_debit = v_t.system_debit, system_credit = v_t.system_credit, system_mp = v_t.system_mp,
    system_cuenta_corriente = v_t.system_cuenta_corriente,
    declared_debit = round(p_declared_debit, 2), declared_credit = round(p_declared_credit, 2),
    declared_mp = round(p_declared_mp, 2),
    reconciled_by = CASE WHEN coalesce(p_declared_debit, p_declared_credit, p_declared_mp) IS NOT NULL THEN p_employee_id END,
    reconciled_at = CASE WHEN coalesce(p_declared_debit, p_declared_credit, p_declared_mp) IS NOT NULL THEN v_now END,
    close_kind = CASE WHEN p_counted_cash IS NULL THEN 'administrativo' ELSE 'conteo' END,
    close_note = nullif(left(btrim(coalesce(p_note, '')), 300), ''),
    review_status = CASE WHEN v_needs_review THEN 'pendiente' END
  WHERE id = p_shift_id
  RETURNING * INTO v_sh;

  INSERT INTO public.cash_shift_events (shift_id, event, employee_id, data)
  VALUES (p_shift_id, CASE WHEN p_counted_cash IS NULL THEN 'cierre_administrativo' ELSE 'cierre' END, p_employee_id,
          jsonb_build_object('counted_cash', v_sh.counted_cash, 'expected_cash', v_sh.expected_cash,
                             'cash_diff', v_sh.cash_diff, 'opening_cash', v_sh.opening_cash,
                             'cash_sales_net', v_sh.cash_sales_net, 'cash_in', v_sh.cash_in_total,
                             'cash_out', v_sh.cash_out_total, 'sales_count', v_sh.sales_count,
                             'system_debit', v_sh.system_debit, 'declared_debit', v_sh.declared_debit,
                             'system_credit', v_sh.system_credit, 'declared_credit', v_sh.declared_credit,
                             'system_mp', v_sh.system_mp, 'declared_mp', v_sh.declared_mp,
                             'note', v_sh.close_note));
  RETURN v_sh;
END
$fn$;

DROP FUNCTION IF EXISTS public.sale_shift(uuid, timestamptz);

REVOKE ALL ON FUNCTION public.register_cash_diff(date, date, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cash_shift_compute(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cash_movement_add(uuid, text, numeric, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cash_shift_close(uuid, uuid, numeric, numeric, numeric, numeric, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_cash_diff(date, date, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.cash_shift_compute(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.cash_movement_add(uuid, text, numeric, text, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.cash_shift_close(uuid, uuid, numeric, numeric, numeric, numeric, text, boolean) TO service_role;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.register_cash_diff(date,date,uuid)'::regprocedure)) <> 'faa3c19afb01c4325abc8bd9be8eb126'
     OR md5(pg_get_functiondef('public.cash_shift_compute(uuid,timestamptz)'::regprocedure)) <> '1373ed05e01fc84e5d999a706886ca60'
     OR md5(pg_get_functiondef('public.cash_movement_add(uuid,text,numeric,text,uuid,uuid)'::regprocedure)) <> '7e6e115a50ecd8a6a1133b5c22b773d1'
     OR md5(pg_get_functiondef('public.cash_shift_close(uuid,uuid,numeric,numeric,numeric,numeric,text,boolean)'::regprocedure)) <> '8a25da6b69a22cf7a85bd974b14b15c8' THEN
    RAISE EXCEPTION 'Las funciones restauradas no coinciden con la fase 2.2. Reversión cancelada (no se cambió nada).';
  END IF;
END
$post$;

COMMIT;
