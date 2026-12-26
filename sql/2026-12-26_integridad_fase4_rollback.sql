-- =============================================================================
-- Fase 4 — REVERSIÓN de 2026-12-26_integridad_fase4.sql
-- =============================================================================
-- Vuelve a dejar las funciones como estaban al terminar la fase 3:
--   * quita pos_confirm_sale, la conciliación offline, el ajuste atómico de
--     stock, el reporte de inconsistencias, el Inventario paginado y el
--     control de códigos duplicados en todas las vías;
--   * restaura void_sale_atomic, product_code_matches, product_price_set,
--     product_quick_create y products_price_audit de la fase 3, y el control
--     diario de caja (register_cash_diff) de la fase 2.2b.
-- CONSERVA LOS DATOS: las columnas nuevas (hora declarada, conciliación, stock
-- descontado por línea, código y nombre en el historial de precios) quedan con
-- su contenido. Para borrarlas: 2026-12-26_integridad_fase4_limpieza_opcional.sql
-- IMPORTANTE: antes de revertir, volver a publicar el código anterior (la caja
-- llama a pos_confirm_sale; sin la función las ventas quedan en la cola offline
-- y se reintentan, no se pierden).
-- =============================================================================

BEGIN;

DO $pre$
BEGIN
  IF to_regprocedure('public.pos_confirm_sale(uuid,uuid,jsonb,numeric,jsonb,text,boolean,timestamptz,numeric,text[])') IS NULL THEN
    RAISE EXCEPTION 'Reversión cancelada: la fase 4 no está aplicada';
  END IF;
END
$pre$;

DROP TRIGGER IF EXISTS products_code_guard_trg ON public.products;
DROP TRIGGER IF EXISTS sales_offline_review_guard_trg ON public.sales;

DROP FUNCTION IF EXISTS public.pos_confirm_sale(uuid, uuid, jsonb, numeric, jsonb, text, boolean, timestamptz, numeric, text[]);
DROP FUNCTION IF EXISTS public.sale_offline_reconcile(uuid, uuid, text, boolean);
DROP FUNCTION IF EXISTS public.sale_offline_reconcile(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.stock_adjust_apply(uuid, jsonb, text, text);
DROP FUNCTION IF EXISTS public.stock_consistency_report(uuid);
DROP FUNCTION IF EXISTS public.products_stock_page(uuid, text, text, integer, integer);
DROP FUNCTION IF EXISTS public.products_code_guard();
DROP FUNCTION IF EXISTS public.sales_offline_review_guard();
DROP FUNCTION IF EXISTS public.product_code_lock_key(text);

DROP INDEX IF EXISTS public.products_active_name_idx;
DROP INDEX IF EXISTS public.stock_movements_sale_idx;
DROP INDEX IF EXISTS public.sales_offline_review_idx;

-- Funciones de la fase 3 y anulación, tal como estaban (la anulación conserva
-- sus saltos de línea CRLF originales, como está hoy en producción).

CREATE OR REPLACE FUNCTION public.void_sale_atomic(p_sale_id uuid, p_reason text, p_void_authorized_by uuid, p_void_authorized_code text, p_void_authorized_name text, p_voided_by uuid, p_voided_by_role text, p_voided_from_store_id uuid, p_voided_from_register_id uuid)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_sale    record;
  v_item    record;
  v_now     timestamptz := now();
  v_payment jsonb;
BEGIN
  -- Lock de la fila de venta: evita que dos voids concurrentes
  -- sobre la misma venta devuelvan stock dos veces.
  SELECT s.id, s.status, s.store_id, s.register_id, s.payment
    INTO v_sale
  FROM public.sales s
  WHERE s.id = p_sale_id
  FOR UPDATE;

  IF v_sale.id IS NULL THEN
    RAISE EXCEPTION 'sale_not_found';
  END IF;

  IF v_sale.status = 'anulada' THEN
    RAISE EXCEPTION 'sale_already_voided';
  END IF;

  IF v_sale.status <> 'confirmed' THEN
    RAISE EXCEPTION 'sale_not_confirmed';
  END IF;

  -- Devolver stock de cada item (si la venta tiene store_id; igual
  -- que el código TS original, que omitía la devolución si era NULL).
  IF v_sale.store_id IS NOT NULL THEN
    FOR v_item IN
      SELECT product_id, quantity
      FROM public.sale_items
      WHERE sale_id = p_sale_id
        AND product_id IS NOT NULL
        AND quantity > 0
    LOOP
      INSERT INTO public.product_stocks (store_id, product_id, stock)
      VALUES (v_sale.store_id, v_item.product_id, v_item.quantity)
      ON CONFLICT (store_id, product_id)
      DO UPDATE SET stock = product_stocks.stock + EXCLUDED.stock;

      INSERT INTO public.stock_movements
        (store_id, product_id, qty, qty_delta, delta, reason, note, created_at)
      VALUES (
        v_sale.store_id,
        v_item.product_id,
        v_item.quantity,
        v_item.quantity,
        v_item.quantity,
        'void_sale',
        'Anulación de venta ' || p_sale_id ||
          '. Autorizó ' || COALESCE(p_void_authorized_code, '') ||
          '. Motivo: ' || COALESCE(p_reason, ''),
        v_now
      );
    END LOOP;
  END IF;

  -- Marcar la venta como anulada, fusionando metadata de auditoría
  -- en el mismo JSONB payment que usaba el código TS original.
  v_payment := COALESCE(v_sale.payment, '{}'::jsonb) || jsonb_build_object(
    'voided_at', v_now,
    'voided_by', p_voided_by,
    'voided_by_role', p_voided_by_role,
    'voided_from_store_id', p_voided_from_store_id,
    'voided_from_register_id', p_voided_from_register_id,
    'void_authorized_by', p_void_authorized_by,
    'void_authorized_code', p_void_authorized_code,
    'void_authorized_name', p_void_authorized_name,
    'void_reason', p_reason,
    'void_sale_store_id', v_sale.store_id,
    'void_sale_register_id', v_sale.register_id
  );

  UPDATE public.sales
  SET status = 'anulada', payment = v_payment
  WHERE id = p_sale_id;

  RETURN v_now;
END;
$function$;

CREATE OR REPLACE FUNCTION public.product_code_matches(p_code text)
 RETURNS TABLE(id uuid, sku text, plu text, name text, price numeric, active boolean, price_updated_at timestamp with time zone, created_at timestamp with time zone, is_weighted boolean, exact boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  WITH c AS (SELECT btrim(p_code) AS code)
  SELECT p.id, p.sku, p.plu, p.name, p.price, p.active, p.price_updated_at, p.created_at, p.is_weighted,
         (p.sku = c.code) AS exact
  FROM public.products p, c
  WHERE p.sku = c.code
  UNION
  SELECT p.id, p.sku, p.plu, p.name, p.price, p.active, p.price_updated_at, p.created_at, p.is_weighted,
         (p.sku = c.code) AS exact
  FROM public.products p, c
  WHERE c.code ~ '^[0-9]+$'
    AND p.sku ~ '^[0-9]+$'
    AND ltrim(p.sku, '0') = ltrim(c.code, '0')
  LIMIT 20
$function$;

CREATE OR REPLACE FUNCTION public.product_price_set(p_product_id uuid, p_price numeric, p_employee_id uuid, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_source text DEFAULT 'carga_rapida'::text)
 RETURNS TABLE(status text, product_id uuid, old_price numeric, price numeric, price_updated_at timestamp with time zone)
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
#variable_conflict use_column
DECLARE
  v_p record;
  v_new numeric := round(p_price, 2);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = p_employee_id AND e.role = 'supervisor' AND e.is_active) THEN
    RAISE EXCEPTION 'no_supervisor: solo un supervisor puede cambiar precios';
  END IF;
  IF p_price IS NULL OR p_price <= 0 OR p_price > 100000000 THEN
    RAISE EXCEPTION 'precio_invalido: el precio tiene que ser mayor a 0';
  END IF;
  IF p_source NOT IN ('carga_rapida', 'edicion') THEN
    RAISE EXCEPTION 'origen_invalido: origen de cambio de precio inválido';
  END IF;

  SELECT * INTO v_p FROM public.products p WHERE p.id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, p_product_id, NULL::numeric, NULL::numeric, NULL::timestamptz;
    RETURN;
  END IF;
  IF NOT v_p.active THEN
    RETURN QUERY SELECT 'inactive'::text, v_p.id, v_p.price, v_p.price, v_p.price_updated_at;
    RETURN;
  END IF;
  IF v_p.price = v_new THEN
    RETURN QUERY SELECT 'unchanged'::text, v_p.id, v_p.price, v_p.price, v_p.price_updated_at;
    RETURN;
  END IF;
  IF p_expected_updated_at IS NOT NULL AND v_p.price_updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN QUERY SELECT 'conflict'::text, v_p.id, v_p.price, v_p.price, v_p.price_updated_at;
    RETURN;
  END IF;

  PERFORM set_config('sj.price_employee', p_employee_id::text, true);
  PERFORM set_config('sj.price_source', p_source, true);

  RETURN QUERY
  UPDATE public.products p SET price = v_new, price_updated_at = clock_timestamp()
   WHERE p.id = p_product_id
  RETURNING 'updated'::text, p.id, v_p.price, p.price, p.price_updated_at;
END
$function$;

CREATE OR REPLACE FUNCTION public.products_price_audit()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_emp text := nullif(current_setting('sj.price_employee', true), '');
  v_src text := coalesce(nullif(current_setting('sj.price_source', true), ''), 'sin_detalle');
BEGIN
  IF TG_OP = 'INSERT' OR NEW.price IS DISTINCT FROM OLD.price THEN
    INSERT INTO public.product_price_log (product_id, old_price, new_price, source, employee_id)
    VALUES (NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.price END, NEW.price, v_src,
            CASE WHEN v_emp ~ '^[0-9a-f-]{36}$' THEN v_emp::uuid END);
  END IF;
  RETURN NULL;
END
$function$;

CREATE OR REPLACE FUNCTION public.product_quick_create(p_code text, p_name text, p_price numeric, p_employee_id uuid, p_is_weighted boolean DEFAULT false)
 RETURNS TABLE(status text, product_id uuid, sku text, name text, price numeric, active boolean)
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
#variable_conflict use_column
DECLARE
  v_code text := btrim(coalesce(p_code, ''));
  v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  v_n_active int;
  v_n_total int;
  v_row record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = p_employee_id AND e.role = 'supervisor' AND e.is_active) THEN
    RAISE EXCEPTION 'no_supervisor: solo un supervisor puede crear productos';
  END IF;
  IF v_code = '' OR length(v_code) > 64 OR v_code ~ '\s' THEN
    RAISE EXCEPTION 'codigo_invalido: el código no es válido';
  END IF;
  IF length(v_name) < 2 OR length(v_name) > 200 THEN
    RAISE EXCEPTION 'nombre_invalido: el nombre tiene que tener entre 2 y 200 caracteres';
  END IF;
  IF p_price IS NULL OR p_price <= 0 OR p_price > 100000000 THEN
    RAISE EXCEPTION 'precio_invalido: el precio tiene que ser mayor a 0';
  END IF;

  -- Mismo código normalizado = mismo candado: dos altas simultáneas se ordenan.
  PERFORM pg_advisory_xact_lock(hashtext('product_code:' ||
    CASE WHEN v_code ~ '^[0-9]+$' THEN ltrim(v_code, '0') ELSE v_code END));

  SELECT count(*) FILTER (WHERE m.active), count(*) INTO v_n_active, v_n_total
  FROM public.product_code_matches(v_code) m;

  IF v_n_total > 0 THEN
    IF v_n_active > 1 THEN
      RETURN QUERY SELECT 'conflict'::text, NULL::uuid, NULL::text, NULL::text, NULL::numeric, NULL::boolean;
      RETURN;
    END IF;
    SELECT * INTO v_row FROM public.product_code_matches(v_code) m
      ORDER BY m.active DESC, m.exact DESC LIMIT 1;
    IF v_row.active AND v_row.name = v_name AND v_row.price = round(p_price, 2)
       AND v_row.created_at > now() - interval '10 minutes' THEN
      RETURN QUERY SELECT 'already_created'::text, v_row.id, v_row.sku, v_row.name, v_row.price, v_row.active;
      RETURN;
    END IF;
    RETURN QUERY SELECT CASE WHEN v_row.active THEN 'exists' ELSE 'exists_inactive' END,
                        v_row.id, v_row.sku, v_row.name, v_row.price, v_row.active;
    RETURN;
  END IF;

  PERFORM set_config('sj.price_employee', p_employee_id::text, true);
  PERFORM set_config('sj.price_source', 'carga_rapida_alta', true);

  RETURN QUERY
  INSERT INTO public.products AS p (sku, name, price, cost_net, vat_rate, markup_rate, units_per_case, is_weighted, active, price_updated_at)
  VALUES (v_code, v_name, round(p_price, 2), NULL, 21, 0, 1, coalesce(p_is_weighted, false), true, now())
  RETURNING 'created'::text, p.id, p.sku, p.name, p.price, p.active;
END
$function$;

-- Control diario de caja tal como lo dejó la fase 2.2b.
CREATE OR REPLACE FUNCTION public.register_cash_diff(p_date_from date, p_date_to date, p_store_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(day date, store_id uuid, store_name text, register_id uuid, register_name text, expected_cash numeric, expected_debit numeric, expected_credit numeric, expected_mp numeric, expected_cuenta_corriente numeric, expected_mixto numeric, declared_cash numeric, declared_debit numeric, declared_credit numeric, declared_mp numeric, declared_cuenta_corriente numeric, declared_mixto numeric, diff_cash numeric, diff_debit numeric, diff_credit numeric, diff_mp numeric, diff_cuenta_corriente numeric, diff_mixto numeric, diff_total numeric, abs_diff_total numeric, risk_level text, reasons text[])
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  with sales_attr as (
    select s.store_id, s.register_id, s.created_at, a.cash_net, a.debit, a.credit, a.mp,
           a.cuenta_corriente, a.mixto_total, cov.shift_id, cov.closed_at as shift_closed_at,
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
           count(*) filter (where sa.shift_id is null) as n_outside,
           coalesce(sum(sa.cash_net) filter (where sa.shift_id is null), 0) as cash_outside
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
      when r2.abs_tot >= r2.thr_medio or r2.n_outside > 0 or r2.late_cash <> 0 or r2.n_review > 0 then 'medio'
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

-- Historial de precios: vuelve a borrarse con el producto SOLO si ninguna fila
-- quedó huérfana (producto borrado durante la fase 4). Si hay huérfanas se
-- deja como está para no perder historial.
DO $fk$
DECLARE r record;
BEGIN
  IF EXISTS (SELECT 1 FROM public.product_price_log WHERE product_id IS NULL) THEN
    RAISE NOTICE 'Hay historial de productos borrados: se mantiene sin borrado en cascada';
  ELSE
    FOR r IN SELECT conname FROM pg_constraint
              WHERE conrelid = 'public.product_price_log'::regclass AND contype = 'f'
                AND conkey = ARRAY[(SELECT attnum FROM pg_attribute
                                     WHERE attrelid = 'public.product_price_log'::regclass AND attname = 'product_id')]
    LOOP
      EXECUTE format('ALTER TABLE public.product_price_log DROP CONSTRAINT %I', r.conname);
    END LOOP;
    ALTER TABLE public.product_price_log ALTER COLUMN product_id SET NOT NULL;
    ALTER TABLE public.product_price_log
      ADD CONSTRAINT product_price_log_product_id_fkey
      FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;
  END IF;
END
$fk$;

REVOKE ALL ON FUNCTION public.product_code_matches(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.product_quick_create(text, text, numeric, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.product_price_set(uuid, numeric, uuid, timestamptz, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.products_price_audit() FROM PUBLIC, anon, authenticated;

COMMIT;
