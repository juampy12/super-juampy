-- =============================================================================
-- Fase 4.1 — REVERSIÓN de 2026-12-26_integridad_fase4_1.sql
-- =============================================================================
-- Deja las funciones como estaban al terminar la fase 4 (pos_confirm_sale,
-- sale_offline_reconcile, el disparador de protección, register_cash_diff y
-- stock_adjust_apply). CONSERVA LOS DATOS: huellas, referencias, diferencias
-- de precio y ajustes posteriores al cierre quedan guardados.
-- Antes de revertir: volver a publicar el código de la fase 4 y conciliar las
-- ventas "pendientes de asignación" (la fase 4 no las conoce y no se verían).
-- Para borrar las columnas y la tabla nuevas: …_limpieza_opcional.sql
-- =============================================================================

BEGIN;

DO $pre$
BEGIN
  IF to_regprocedure('public.pos_confirm_sale(uuid,uuid,jsonb,numeric,jsonb,text,boolean,timestamptz,numeric,text[],text,numeric)') IS NULL THEN
    RAISE EXCEPTION 'Reversión cancelada: la fase 4.1 no está aplicada';
  END IF;
  IF EXISTS (SELECT 1 FROM public.sales WHERE status = 'pendiente_asignacion') THEN
    RAISE EXCEPTION 'Reversión cancelada: hay ventas pendientes de asignación; conciliarlas primero en Auditoría';
  END IF;
END
$pre$;

DROP FUNCTION IF EXISTS public.pos_confirm_sale(uuid, uuid, jsonb, numeric, jsonb, text, boolean, timestamptz, numeric, text[], text, numeric);
DROP FUNCTION IF EXISTS public.sale_offline_reconcile(uuid, uuid, text, text);
DROP FUNCTION IF EXISTS public.stock_adjust_apply(uuid, jsonb, text, text, text);
DROP INDEX IF EXISTS public.sales_pending_assignment_idx;
DROP INDEX IF EXISTS public.sales_price_difference_idx;

-- Funciones de la fase 4, tal como estaban.
CREATE OR REPLACE FUNCTION public.pos_confirm_sale(p_store_id uuid, p_register_id uuid, p_items jsonb, p_total numeric, p_payment jsonb, p_idempotency_key text, p_offline boolean DEFAULT false, p_declared_sold_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_client_total numeric DEFAULT NULL::numeric, p_review_reasons text[] DEFAULT NULL::text[])
 RETURNS TABLE(sale_id uuid, duplicate boolean, total numeric, offline_review text, review_reasons text[])
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
#variable_conflict use_variable
DECLARE
  v_sale_id      uuid;
  v_existing     uuid;
  v_key          text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_raw          jsonb;
  v_line         record;
  v_group        record;
  v_offer        record;
  v_cur          numeric;
  v_deduct       numeric;
  v_deficit      numeric;
  v_item_id      uuid;
  v_full         numeric;
  v_rem          numeric;
  v_billed       numeric;
  v_final        numeric;
  v_qb           integer;
  v_qp           integer;
  v_pct          numeric;
  v_total        numeric := 0;
  v_now          timestamptz := now();
  v_priced_at    timestamptz := now();
  v_sold_at      timestamptz;
  v_reasons      text[] := coalesce(p_review_reasons, ARRAY[]::text[]);
  v_shift        record;
  v_bday         date;
  v_payment      jsonb;
BEGIN
  IF p_store_id IS NULL OR p_register_id IS NULL THEN
    RAISE EXCEPTION 'venta_invalida: falta sucursal o caja';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'venta_invalida: la venta no tiene ítems';
  END IF;
  FOR v_raw IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    IF (v_raw->>'product_id') IS NULL OR (v_raw->>'quantity') IS NULL
       OR (v_raw->>'quantity')::numeric <= 0 OR (v_raw->>'unit_price') IS NULL
       OR (v_raw->>'unit_price')::numeric < 0 THEN
      RAISE EXCEPTION 'venta_invalida: ítem inválido %', v_raw;
    END IF;
  END LOOP;

  -- Idempotencia: la misma clave devuelve la venta ya registrada.
  IF v_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('sale_key:' || v_key));
    SELECT s.id INTO v_existing FROM public.sales s WHERE s.payment->>'idempotency_key' = v_key LIMIT 1;
    IF FOUND THEN
      RETURN QUERY SELECT s.id, true, s.total, s.offline_review, s.offline_review_reasons
                     FROM public.sales s WHERE s.id = v_existing;
      RETURN;
    END IF;
  END IF;

  -- Hora de cobro declarada (solo ventas offline).
  IF p_offline AND p_declared_sold_at IS NOT NULL THEN
    IF p_declared_sold_at > v_now + interval '5 minutes' OR p_declared_sold_at < v_now - interval '7 days' THEN
      v_reasons := array_append(v_reasons, 'hora_fuera_de_rango');
    ELSE
      SELECT * INTO v_shift FROM public.sale_shift(p_register_id, p_declared_sold_at);
      v_bday := coalesce(v_shift.business_date, (p_declared_sold_at AT TIME ZONE 'America/Argentina/Cordoba')::date);
      IF v_shift.shift_id IS NOT NULL AND v_shift.closed_at IS NOT NULL THEN
        v_reasons := array_append(v_reasons, 'turno_cerrado');
      ELSIF EXISTS (SELECT 1 FROM public.cash_closures c
                     WHERE c.store_id = p_store_id AND c.register_id = p_register_id AND c.date = v_bday) THEN
        v_reasons := array_append(v_reasons, 'dia_cerrado');
      ELSE
        v_sold_at := p_declared_sold_at;
        v_priced_at := p_declared_sold_at;
      END IF;
    END IF;
  END IF;
  -- Ofertas a la hora en que se cobró (si la hora declarada es válida).
  IF p_offline AND p_declared_sold_at IS NOT NULL AND v_sold_at IS NULL
     AND p_declared_sold_at BETWEEN v_now - interval '7 days' AND v_now + interval '5 minutes' THEN
    v_priced_at := p_declared_sold_at;
  END IF;

  -- Bloquear el stock de todos los productos de la venta, siempre en el mismo
  -- orden: dos cajas que venden lo mismo se ordenan sin bloquearse entre sí.
  INSERT INTO public.product_stocks (store_id, product_id, stock)
  SELECT p_store_id, x.pid, 0
    FROM (SELECT DISTINCT (e->>'product_id')::uuid AS pid FROM jsonb_array_elements(p_items) e) x
   ORDER BY x.pid
  ON CONFLICT (product_id, store_id) DO NOTHING;
  PERFORM 1 FROM public.product_stocks ps
   WHERE ps.store_id = p_store_id
     AND ps.product_id IN (SELECT DISTINCT (e->>'product_id')::uuid FROM jsonb_array_elements(p_items) e)
   ORDER BY ps.product_id
   FOR UPDATE;

  v_payment := coalesce(p_payment, '{}'::jsonb)
               || CASE WHEN v_key IS NOT NULL THEN jsonb_build_object('idempotency_key', v_key) ELSE '{}'::jsonb END;

  INSERT INTO public.sales (store_id, total, payment, register_id, status, offline_sold_at, declared_sold_at, client_total)
  VALUES (p_store_id, 0, v_payment, p_register_id, 'confirmed', v_sold_at,
          CASE WHEN p_offline AND p_declared_sold_at BETWEEN v_now - interval '365 days' AND v_now + interval '365 days'
               THEN p_declared_sold_at END,
          CASE WHEN p_offline THEN round(p_client_total, 2) END)
  RETURNING id INTO v_sale_id;

  -- Ítems de balanza: una línea por etiqueta, sin ofertas.
  FOR v_line IN
    SELECT (e->>'product_id')::uuid AS product_id, (e->>'quantity')::numeric AS quantity,
           (e->>'unit_price')::numeric AS unit_price, ord
      FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(e, ord)
     WHERE e->>'source' = 'scale_barcode'
     ORDER BY ord
  LOOP
    SELECT coalesce(ps.stock, 0) INTO v_cur FROM public.product_stocks ps
     WHERE ps.store_id = p_store_id AND ps.product_id = v_line.product_id;
    v_cur := greatest(coalesce(v_cur, 0), 0);
    v_deduct := least(v_line.quantity, v_cur);
    v_deficit := v_line.quantity - v_deduct;

    INSERT INTO public.sale_items (sale_id, product_id, quantity, unit_price, qty_buy, qty_pay, promo_pct, source, stock_deducted)
    VALUES (v_sale_id, v_line.product_id, v_line.quantity, v_line.unit_price, NULL, NULL, NULL, 'scale_barcode', v_deduct)
    RETURNING id INTO v_item_id;
    v_total := v_total + round(v_line.quantity * v_line.unit_price, 2);

    UPDATE public.product_stocks SET stock = v_cur - v_deduct
     WHERE store_id = p_store_id AND product_id = v_line.product_id;
    INSERT INTO public.stock_movements (store_id, product_id, qty, qty_delta, delta, reason, note, created_at, sale_id, ref_sale_id, ref_item_id)
    VALUES (p_store_id, v_line.product_id, v_line.quantity, -v_line.quantity, -v_line.quantity, 'sale', NULL, v_now, v_sale_id, v_sale_id, v_item_id);
    IF v_deficit > 0 THEN
      INSERT INTO public.stock_movements (store_id, product_id, qty, qty_delta, delta, reason, note, created_at, sale_id, ref_sale_id, ref_item_id)
      VALUES (p_store_id, v_line.product_id, v_deficit, v_deficit, v_deficit, 'sale_stock_deficit',
              'Faltante: se vendieron ' || v_line.quantity || ' unidades con solo ' || v_cur || ' en stock',
              v_now, v_sale_id, v_sale_id, v_item_id);
    END IF;
  END LOOP;

  -- Resto: agrupado por producto, con ofertas (misma fórmula que confirm_sale_with_stock).
  FOR v_group IN
    WITH items AS (
      SELECT (e->>'product_id')::uuid AS product_id, (e->>'quantity')::numeric AS quantity,
             (e->>'unit_price')::numeric AS unit_price, ord
        FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(e, ord)
       WHERE coalesce(e->>'source', '') <> 'scale_barcode'
    )
    SELECT product_id, sum(quantity) AS quantity, (array_agg(unit_price ORDER BY ord))[1] AS unit_price
      FROM items GROUP BY product_id ORDER BY product_id
  LOOP
    SELECT po.type, po.value, po.qty_buy, po.qty_pay INTO v_offer
      FROM public.product_offers po
     WHERE po.product_id = v_group.product_id AND po.is_active = true
       AND po.starts_at <= v_priced_at AND po.ends_at >= v_priced_at
       AND (po.store_id = p_store_id OR po.store_id IS NULL)
     ORDER BY (po.store_id = p_store_id) DESC, po.created_at DESC
     LIMIT 1;
    IF FOUND AND v_offer.type = 'nxm' THEN
      v_qb := v_offer.qty_buy; v_qp := v_offer.qty_pay; v_pct := NULL;
      v_full := floor(v_group.quantity / v_qb);
      v_rem := v_group.quantity - (v_full * v_qb);
      v_billed := (v_full * v_qp) + v_rem;
      v_final := round((v_billed * v_group.unit_price) / v_group.quantity, 2);
    ELSIF FOUND AND v_offer.type = 'second_unit_pct' THEN
      v_qb := 2; v_qp := NULL; v_pct := v_offer.value;
      v_full := floor(v_group.quantity / 2);
      v_rem := v_group.quantity - (v_full * 2);
      v_billed := (v_full * (2 - v_pct / 100.0)) + v_rem;
      v_final := round((v_billed * v_group.unit_price) / v_group.quantity, 2);
    ELSE
      v_qb := NULL; v_qp := NULL; v_pct := NULL;
      v_final := v_group.unit_price;
    END IF;

    SELECT coalesce(ps.stock, 0) INTO v_cur FROM public.product_stocks ps
     WHERE ps.store_id = p_store_id AND ps.product_id = v_group.product_id;
    v_cur := greatest(coalesce(v_cur, 0), 0);
    v_deduct := least(v_group.quantity, v_cur);
    v_deficit := v_group.quantity - v_deduct;

    INSERT INTO public.sale_items (sale_id, product_id, quantity, unit_price, qty_buy, qty_pay, promo_pct, source, stock_deducted)
    VALUES (v_sale_id, v_group.product_id, v_group.quantity, v_final, v_qb, v_qp, v_pct, NULL, v_deduct)
    RETURNING id INTO v_item_id;
    v_total := v_total + round(v_final * v_group.quantity, 2);

    UPDATE public.product_stocks SET stock = v_cur - v_deduct
     WHERE store_id = p_store_id AND product_id = v_group.product_id;
    INSERT INTO public.stock_movements (store_id, product_id, qty, qty_delta, delta, reason, note, created_at, sale_id, ref_sale_id, ref_item_id)
    VALUES (p_store_id, v_group.product_id, v_group.quantity, -v_group.quantity, -v_group.quantity, 'sale', NULL, v_now, v_sale_id, v_sale_id, v_item_id);
    IF v_deficit > 0 THEN
      INSERT INTO public.stock_movements (store_id, product_id, qty, qty_delta, delta, reason, note, created_at, sale_id, ref_sale_id, ref_item_id)
      VALUES (p_store_id, v_group.product_id, v_deficit, v_deficit, v_deficit, 'sale_stock_deficit',
              'Faltante: se vendieron ' || v_group.quantity || ' unidades con solo ' || v_cur || ' en stock',
              v_now, v_sale_id, v_sale_id, v_item_id);
    END IF;
  END LOOP;

  IF p_offline AND p_client_total IS NOT NULL AND abs(round(p_client_total, 2) - v_total) > 0.01 THEN
    v_reasons := array_append(v_reasons, 'total_distinto');
  END IF;

  SELECT coalesce(array_agg(DISTINCT r ORDER BY r), ARRAY[]::text[]) INTO v_reasons FROM unnest(v_reasons) r;

  UPDATE public.sales s
     SET total = v_total,
         offline_review = CASE WHEN cardinality(v_reasons) > 0 THEN 'pendiente' END,
         offline_review_reasons = CASE WHEN cardinality(v_reasons) > 0 THEN v_reasons END
   WHERE s.id = v_sale_id;

  RETURN QUERY SELECT v_sale_id, false, v_total,
                      CASE WHEN cardinality(v_reasons) > 0 THEN 'pendiente' END,
                      CASE WHEN cardinality(v_reasons) > 0 THEN v_reasons END;
EXCEPTION WHEN unique_violation THEN
  -- Otra transacción registró la misma clave en paralelo: devolver esa venta.
  IF v_key IS NOT NULL THEN
    SELECT s.id INTO v_existing FROM public.sales s WHERE s.payment->>'idempotency_key' = v_key LIMIT 1;
    IF FOUND THEN
      RETURN QUERY SELECT s.id, true, s.total, s.offline_review, s.offline_review_reasons
                     FROM public.sales s WHERE s.id = v_existing;
      RETURN;
    END IF;
  END IF;
  RAISE;
END
$function$;

CREATE OR REPLACE FUNCTION public.sale_offline_reconcile(p_sale_id uuid, p_employee_id uuid, p_note text, p_assign_to_declared boolean DEFAULT false)
 RETURNS TABLE(status text, sale_id uuid, reviewed_at timestamp with time zone, assigned boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
#variable_conflict use_variable
DECLARE
  v_s record;
  v_note text := btrim(coalesce(p_note, ''));
  v_shift record;
  v_bday date;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = p_employee_id AND e.role = 'supervisor' AND e.is_active) THEN
    RAISE EXCEPTION 'no_supervisor: solo un supervisor puede conciliar ventas';
  END IF;
  IF length(v_note) < 3 OR length(v_note) > 500 THEN
    RAISE EXCEPTION 'nota_invalida: escribí qué se verificó (3 a 500 caracteres)';
  END IF;
  SELECT s.id, s.offline_review, s.declared_sold_at, s.offline_sold_at, s.created_at, s.store_id, s.register_id
    INTO v_s FROM public.sales s WHERE s.id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, p_sale_id, NULL::timestamptz, false; RETURN;
  END IF;
  IF v_s.offline_review IS DISTINCT FROM 'pendiente' THEN
    RETURN QUERY SELECT 'not_pending'::text, p_sale_id, NULL::timestamptz, false; RETURN;
  END IF;

  IF p_assign_to_declared THEN
    IF v_s.declared_sold_at IS NULL OR v_s.offline_sold_at IS NOT NULL
       OR v_s.declared_sold_at < v_s.created_at - interval '7 days'
       OR v_s.declared_sold_at > v_s.created_at + interval '5 minutes' THEN
      RAISE EXCEPTION 'no_asignable: esta venta no tiene una hora de cobro que se pueda usar';
    END IF;
    SELECT * INTO v_shift FROM public.sale_shift(v_s.register_id, v_s.declared_sold_at);
    v_bday := coalesce(v_shift.business_date, (v_s.declared_sold_at AT TIME ZONE 'America/Argentina/Cordoba')::date);
    IF EXISTS (SELECT 1 FROM public.cash_closures c
                WHERE c.store_id = v_s.store_id AND c.register_id = v_s.register_id AND c.date = v_bday) THEN
      RAISE EXCEPTION 'dia_cerrado: ese día ya tiene cierre de caja; la venta queda contada el día en que llegó';
    END IF;
    PERFORM set_config('sj.offline_assign', '1', true);
    UPDATE public.sales s SET offline_sold_at = v_s.declared_sold_at WHERE s.id = p_sale_id;
    PERFORM set_config('sj.offline_assign', '', true);
  END IF;

  RETURN QUERY
  UPDATE public.sales s
     SET offline_review = 'conciliada', offline_reviewed_by = p_employee_id,
         offline_reviewed_at = clock_timestamp(),
         offline_review_note = v_note || CASE WHEN p_assign_to_declared THEN ' [asignada al turno en que se cobró]' ELSE '' END
   WHERE s.id = p_sale_id
  RETURNING 'reconciled'::text, s.id, s.offline_reviewed_at, p_assign_to_declared;
END
$function$;

CREATE OR REPLACE FUNCTION public.sales_offline_review_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  IF OLD.offline_review = 'conciliada' AND (
       NEW.offline_review IS DISTINCT FROM OLD.offline_review
    OR NEW.offline_reviewed_by IS DISTINCT FROM OLD.offline_reviewed_by
    OR NEW.offline_reviewed_at IS DISTINCT FROM OLD.offline_reviewed_at
    OR NEW.offline_review_note IS DISTINCT FROM OLD.offline_review_note
    OR NEW.offline_review_reasons IS DISTINCT FROM OLD.offline_review_reasons) THEN
    RAISE EXCEPTION 'La conciliación de una venta offline no se puede modificar';
  END IF;
  IF NEW.declared_sold_at IS DISTINCT FROM OLD.declared_sold_at AND OLD.declared_sold_at IS NOT NULL THEN
    RAISE EXCEPTION 'La hora declarada de una venta offline no se puede modificar';
  END IF;
  IF NEW.offline_sold_at IS DISTINCT FROM OLD.offline_sold_at
     AND coalesce(current_setting('sj.offline_assign', true), '') <> '1' THEN
    RAISE EXCEPTION 'La hora de cobro de una venta solo la asigna un supervisor al conciliar';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.register_cash_diff(p_date_from date, p_date_to date, p_store_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(day date, store_id uuid, store_name text, register_id uuid, register_name text, expected_cash numeric, expected_debit numeric, expected_credit numeric, expected_mp numeric, expected_cuenta_corriente numeric, expected_mixto numeric, declared_cash numeric, declared_debit numeric, declared_credit numeric, declared_mp numeric, declared_cuenta_corriente numeric, declared_mixto numeric, diff_cash numeric, diff_debit numeric, diff_credit numeric, diff_mp numeric, diff_cuenta_corriente numeric, diff_mixto numeric, diff_total numeric, abs_diff_total numeric, risk_level text, reasons text[])
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  -- fase 4: ventas offline pendientes/conciliadas informadas aparte
  with sales_attr as (
    select s.store_id, s.register_id, s.created_at, a.cash_net, a.debit, a.credit, a.mp,
           a.cuenta_corriente, a.mixto_total, cov.shift_id, cov.closed_at as shift_closed_at,
           s.offline_review,
           coalesce(cov.business_date,
                    (coalesce(s.offline_sold_at, s.created_at) at time zone 'America/Argentina/Cordoba')::date) as bday
    from public.sales s
    cross join lateral public.closure_payment_amounts(s.payment, s.total) a
    left join lateral public.sale_shift(s.register_id, coalesce(s.offline_sold_at, s.created_at)) cov on true
    where s.status = 'confirmed'
      and s.store_id is not null
      and s.register_id is not null
      and (p_store_id is null or s.store_id = p_store_id)
      and s.created_at >= (p_date_from::timestamp at time zone 'America/Argentina/Cordoba') - interval '5 minutes'
      and s.created_at <  ((p_date_to + 15)::timestamp at time zone 'America/Argentina/Cordoba')
      and coalesce(s.offline_sold_at, s.created_at) >= (p_date_from::timestamp at time zone 'America/Argentina/Cordoba')
      and coalesce(s.offline_sold_at, s.created_at) <  ((p_date_to + 8)::timestamp at time zone 'America/Argentina/Cordoba')
  ),
  sales_by_day as (
    select bday as day, sa.store_id, sa.register_id,
           sum(sa.cash_net) as cash_sales, sum(sa.debit) as e_debit, sum(sa.credit) as e_credit,
           sum(sa.mp) as e_mp, sum(sa.cuenta_corriente) as e_cc, sum(sa.mixto_total) as e_mixto,
           -- Fase 4: las ventas offline que no se asignaron a su turno (cerrado) no
           -- son "ventas con la caja cerrada": se informan aparte, pendientes de
           -- conciliar o ya conciliadas por un supervisor.
           count(*) filter (where sa.shift_id is null and sa.offline_review is null) as n_outside,
           coalesce(sum(sa.cash_net) filter (where sa.shift_id is null and sa.offline_review is null), 0) as cash_outside,
           count(*) filter (where sa.offline_review = 'pendiente') as n_off_pend,
           coalesce(sum(sa.cash_net) filter (where sa.offline_review = 'pendiente'), 0) as cash_off_pend,
           count(*) filter (where sa.offline_review = 'conciliada') as n_off_ok
    from sales_attr sa
    where sa.bday between p_date_from and p_date_to
    group by 1, 2, 3
  ),
  live_by_shift as (
    -- Ventas que ya existían al cerrar el turno (para detectar cambios posteriores)
    -- y ventas offline cobradas en el turno pero sincronizadas después del cierre.
    select sa.shift_id,
           sum(sa.cash_net) filter (where sa.shift_closed_at is null or sa.created_at < sa.shift_closed_at) as cash_existing,
           count(*) filter (where sa.shift_closed_at is not null and sa.created_at >= sa.shift_closed_at) as n_offline_after,
           coalesce(sum(sa.cash_net) filter (where sa.shift_closed_at is not null and sa.created_at >= sa.shift_closed_at), 0) as cash_offline_after
    from sales_attr sa where sa.shift_id is not null group by 1
  ),
  shifts as (
    select sh.*,
           coalesce(sh.business_date, (sh.opened_at at time zone 'America/Argentina/Cordoba')::date) as bday,
           coalesce(m.cin, 0) as cin, coalesce(m.cout, 0) as cout,
           coalesce(l.cash_existing, 0) as live_cash,
           coalesce(l.n_offline_after, 0) as n_off_after,
           coalesce(l.cash_offline_after, 0) as cash_off_after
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
           coalesce(sum(sh.live_cash - sh.cash_sales_net) filter (where sh.status = 'closed' and sh.cash_sales_net is not null), 0) as late_cash,
           sum(sh.n_off_after) as n_off_after,
           sum(sh.cash_off_after) as cash_off_after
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
           coalesce(s.n_off_pend, 0) as n_off_pend,
           round(coalesce(s.cash_off_pend, 0), 2) as cash_off_pend,
           coalesce(s.n_off_ok, 0) as n_off_ok,
           coalesce(t.n_shifts, 0) as n_shifts,
           coalesce(t.n_open, 0) as n_open,
           coalesce(t.n_uncounted, 0) as n_uncounted,
           t.counted_net, coalesce(t.handover_diff, 0) as handover_diff,
           round(coalesce(t.cash_in, 0), 2) as cash_in, round(coalesce(t.cash_out, 0), 2) as cash_out,
           t.all_debit, t.all_credit, t.all_mp, t.d_debit, t.d_credit, t.d_mp,
           coalesce(t.n_review, 0) as n_review,
           round(coalesce(t.late_cash, 0), 2) as late_cash,
           coalesce(t.n_off_after, 0) as n_off_after,
           round(coalesce(t.cash_off_after, 0), 2) as cash_off_after,
           (s.day is not null) as has_sales
    from sales_by_day s
    full join shift_stats t
      on t.day = s.day and t.store_id = s.store_id and t.register_id = s.register_id
  ),
  d as (
    select j.*,
           (j.n_shifts > 0 and j.n_open = 0 and j.n_uncounted = 0) as complete,
           coalesce(ts.medio_threshold, tg.medio_threshold, 500) as thr_medio,
           coalesce(ts.alto_threshold, tg.alto_threshold, 2000) as thr_alto
    from joined j
    left join public.cash_risk_settings ts on ts.store_id = j.store_id
    left join public.cash_risk_settings tg on tg.store_id is null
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
      when r2.abs_tot >= r2.thr_alto then 'alto'
      when r2.abs_tot >= r2.thr_medio or r2.n_outside > 0 or r2.late_cash <> 0 or r2.n_review > 0 or r2.n_off_pend > 0 then 'medio'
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
      case when r2.n_off_pend > 0 then r2.n_off_pend::text || ' venta(s) offline sincronizada(s) tarde, pendiente(s) de conciliar en Auditoría (efectivo $' || r2.cash_off_pend::text || ')' end,
      case when r2.n_off_ok > 0 then r2.n_off_ok::text || ' venta(s) offline sincronizada(s) tarde, ya conciliada(s)' end,
      case when r2.late_cash <> 0 then 'Ventas o anulaciones de efectivo posteriores al cierre del turno: $' || r2.late_cash::text end,
      case when r2.n_off_after > 0 then r2.n_off_after::text || ' venta(s) offline cobrada(s) en el turno y sincronizada(s) después del cierre, efectivo $' || r2.cash_off_after::text || ' (se cuentan en su turno)' end,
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

CREATE OR REPLACE FUNCTION public.stock_adjust_apply(p_store_id uuid, p_changes jsonb, p_reason text, p_note text)
 RETURNS TABLE(product_id uuid, changed boolean, before numeric, stored numeric, delta numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
#variable_conflict use_variable
DECLARE
  v_c record;
  v_cur numeric;
  v_now timestamptz := now();
BEGIN
  IF p_store_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.stores st WHERE st.id = p_store_id) THEN
    RAISE EXCEPTION 'sucursal_invalida: la sucursal no existe';
  END IF;
  IF p_changes IS NULL OR jsonb_typeof(p_changes) <> 'array' OR jsonb_array_length(p_changes) = 0 THEN
    RAISE EXCEPTION 'cambios_invalidos: no hay cambios';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_changes) e
              WHERE (e->>'product_id') IS NULL OR (e->>'stock') IS NULL
                 OR (e->>'stock')::numeric < 0 OR (e->>'stock')::numeric > 10000000) THEN
    RAISE EXCEPTION 'cambios_invalidos: stock inválido';
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(p_changes)) <>
     (SELECT count(DISTINCT e->>'product_id') FROM jsonb_array_elements(p_changes) e) THEN
    RAISE EXCEPTION 'cambios_invalidos: un producto aparece dos veces';
  END IF;

  INSERT INTO public.product_stocks (store_id, product_id, stock)
  SELECT p_store_id, (e->>'product_id')::uuid, 0 FROM jsonb_array_elements(p_changes) e
   ORDER BY 2
  ON CONFLICT DO NOTHING;
  PERFORM 1 FROM public.product_stocks ps
   WHERE ps.store_id = p_store_id
     AND ps.product_id IN (SELECT (e->>'product_id')::uuid FROM jsonb_array_elements(p_changes) e)
   ORDER BY ps.product_id FOR UPDATE;

  FOR v_c IN SELECT (e->>'product_id')::uuid AS pid, round((e->>'stock')::numeric, 3) AS target
               FROM jsonb_array_elements(p_changes) e ORDER BY 1
  LOOP
    SELECT coalesce(ps.stock, 0) INTO v_cur FROM public.product_stocks ps
     WHERE ps.store_id = p_store_id AND ps.product_id = v_c.pid;
    IF v_cur = v_c.target THEN
      RETURN QUERY SELECT v_c.pid, false, v_cur, v_cur, 0::numeric;
      CONTINUE;
    END IF;
    UPDATE public.product_stocks SET stock = v_c.target
     WHERE store_id = p_store_id AND product_stocks.product_id = v_c.pid;
    INSERT INTO public.stock_movements (store_id, product_id, qty, qty_delta, delta, reason, note, created_at)
    VALUES (p_store_id, v_c.pid, abs(v_c.target - v_cur), v_c.target - v_cur, v_c.target - v_cur,
            coalesce(nullif(btrim(p_reason), ''), 'adjust'), p_note, v_now);
    RETURN QUERY SELECT v_c.pid, true, v_cur, v_c.target, v_c.target - v_cur;
  END LOOP;
END
$function$;

REVOKE ALL ON FUNCTION public.pos_confirm_sale(uuid, uuid, jsonb, numeric, jsonb, text, boolean, timestamptz, numeric, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sale_offline_reconcile(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.stock_adjust_apply(uuid, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_confirm_sale(uuid, uuid, jsonb, numeric, jsonb, text, boolean, timestamptz, numeric, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.sale_offline_reconcile(uuid, uuid, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.stock_adjust_apply(uuid, jsonb, text, text) TO service_role;

COMMIT;
