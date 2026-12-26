-- =============================================================================
-- Fase 2.2b — Ajustes finales del circuito de caja
-- BORRADOR. NO APLICADO EN PRODUCCIÓN. Requiere aprobación explícita.
-- Orden: 2.1 → 2.2 → 2.2b. Se cancela sola si la 2.2 no está aplicada tal cual.
-- Reversión: sql/2026-12-26_caja_ajustes_fase2_2b_rollback.sql (vuelve a la 2.2).
--
-- Qué hace (sin borrar ni modificar datos existentes):
--  1) Umbrales de riesgo configurables por el supervisor: general y por sucursal
--     (public.cash_risk_settings, empieza en 500 / 2000) con historial
--     append-only (public.cash_settings_log).
--  2) Retiros e ingresos exigen un supervisor también en la base
--     (cash_movement_add rechaza cualquier movimiento sin supervisor activo).
--     El cierre administrativo exige que quien cierra sea supervisor.
--  3) Un solo criterio de día: el día operativo. Una venta pertenece al día del
--     turno que estaba abierto en su caja cuando se hizo; sin turno, a su fecha.
--     sale_shift() es la única definición; la usan register_cash_diff y
--     sales_for_business_day() (que usa el cierre del día).
--  4) Ventas offline: sales.offline_sold_at guarda la hora real de cobro de una
--     venta offline (acotada a 7 días antes de sincronizar). Para turnos y días
--     se usa coalesce(offline_sold_at, created_at).
--  5) Protección en la base: un turno cerrado no se puede modificar salvo la
--     revisión y la conciliación; un turno del circuito no se puede borrar; los
--     movimientos de efectivo no se pueden modificar ni borrar.
-- =============================================================================

BEGIN;

DO $pre$
BEGIN
  IF to_regprocedure('public.cash_movement_add(uuid,text,numeric,text,uuid,uuid)') IS NULL
     OR to_regprocedure('public.cash_shift_close(uuid,uuid,numeric,numeric,numeric,numeric,text,boolean)') IS NULL
     OR to_regprocedure('public.cash_shift_compute(uuid,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'Falta la fase 2.2 (funciones de turnos). Migración cancelada.';
  END IF;
  IF md5(pg_get_functiondef('public.register_cash_diff(date,date,uuid)'::regprocedure)) <> 'faa3c19afb01c4325abc8bd9be8eb126'
     OR md5(pg_get_functiondef('public.cash_movement_add(uuid,text,numeric,text,uuid,uuid)'::regprocedure)) <> '7e6e115a50ecd8a6a1133b5c22b773d1'
     OR md5(pg_get_functiondef('public.cash_shift_close(uuid,uuid,numeric,numeric,numeric,numeric,text,boolean)'::regprocedure)) <> '8a25da6b69a22cf7a85bd974b14b15c8'
     OR md5(pg_get_functiondef('public.cash_shift_compute(uuid,timestamptz)'::regprocedure)) <> '1373ed05e01fc84e5d999a706886ca60' THEN
    RAISE EXCEPTION 'La fase 2.2 no está aplicada tal cual (md5 distinto). Migración cancelada.';
  END IF;
END
$pre$;

-- -----------------------------------------------------------------------------
-- 4) Hora real de las ventas offline
-- -----------------------------------------------------------------------------
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS offline_sold_at timestamptz;
DO $con$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sales_offline_sold_at_chk') THEN
    ALTER TABLE public.sales ADD CONSTRAINT sales_offline_sold_at_chk CHECK (
      offline_sold_at IS NULL
      OR (offline_sold_at <= created_at + interval '5 minutes'
          AND offline_sold_at >= created_at - interval '7 days'));
  END IF;
END
$con$;

-- -----------------------------------------------------------------------------
-- 1) Umbrales de riesgo configurables
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cash_risk_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid UNIQUE REFERENCES public.stores(id),   -- NULL = general
  medio_threshold numeric(14,2) NOT NULL,
  alto_threshold numeric(14,2) NOT NULL,
  updated_by uuid REFERENCES public.employees(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cash_risk_settings_values_chk CHECK (medio_threshold > 0 AND alto_threshold > medio_threshold AND alto_threshold <= 100000000)
);
CREATE UNIQUE INDEX IF NOT EXISTS cash_risk_settings_one_global ON public.cash_risk_settings ((true)) WHERE store_id IS NULL;
INSERT INTO public.cash_risk_settings (store_id, medio_threshold, alto_threshold)
SELECT NULL, 500, 2000
WHERE NOT EXISTS (SELECT 1 FROM public.cash_risk_settings WHERE store_id IS NULL);

CREATE TABLE IF NOT EXISTS public.cash_settings_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id uuid REFERENCES public.stores(id),
  employee_id uuid NOT NULL REFERENCES public.employees(id),
  action text NOT NULL CHECK (action IN ('set', 'clear')),
  before jsonb,
  after jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE TRIGGER cash_settings_log_no_update
  BEFORE UPDATE OR DELETE ON public.cash_settings_log
  FOR EACH ROW EXECUTE FUNCTION public.cash_shift_events_immutable();

CREATE OR REPLACE FUNCTION public.cash_risk_settings_set(p_supervisor_id uuid, p_store_id uuid,
                                                         p_medio numeric, p_alto numeric,
                                                         p_clear boolean DEFAULT false)
RETURNS TABLE(store_id uuid, medio_threshold numeric, alto_threshold numeric)
LANGUAGE plpgsql SET search_path = public, pg_catalog
AS $fn$
#variable_conflict use_column
DECLARE
  v_before jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = p_supervisor_id AND e.role = 'supervisor' AND e.is_active) THEN
    RAISE EXCEPTION 'no_supervisor: solo un supervisor puede cambiar los umbrales';
  END IF;
  IF p_store_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = p_store_id) THEN
    RAISE EXCEPTION 'sucursal_invalida: la sucursal no existe';
  END IF;
  SELECT to_jsonb(c) - 'id' INTO v_before FROM public.cash_risk_settings c
   WHERE c.store_id IS NOT DISTINCT FROM p_store_id FOR UPDATE;

  IF p_clear THEN
    IF p_store_id IS NULL THEN
      RAISE EXCEPTION 'umbral_invalido: el umbral general no se puede borrar, solo cambiar';
    END IF;
    DELETE FROM public.cash_risk_settings c WHERE c.store_id = p_store_id;
    INSERT INTO public.cash_settings_log (store_id, employee_id, action, before, after)
    VALUES (p_store_id, p_supervisor_id, 'clear', v_before, NULL);
  ELSE
    IF p_medio IS NULL OR p_alto IS NULL OR p_medio <= 0 OR p_alto <= p_medio OR p_alto > 100000000 THEN
      RAISE EXCEPTION 'umbral_invalido: los umbrales tienen que ser mayores a 0 y el de ALTO mayor que el de ATENCIÓN';
    END IF;
    IF p_store_id IS NULL THEN
      UPDATE public.cash_risk_settings c
         SET medio_threshold = round(p_medio, 2), alto_threshold = round(p_alto, 2),
             updated_by = p_supervisor_id, updated_at = now()
       WHERE c.store_id IS NULL;
      IF NOT FOUND THEN
        INSERT INTO public.cash_risk_settings (store_id, medio_threshold, alto_threshold, updated_by)
        VALUES (NULL, round(p_medio, 2), round(p_alto, 2), p_supervisor_id);
      END IF;
    ELSE
      INSERT INTO public.cash_risk_settings AS c (store_id, medio_threshold, alto_threshold, updated_by)
      VALUES (p_store_id, round(p_medio, 2), round(p_alto, 2), p_supervisor_id)
      ON CONFLICT (store_id) DO UPDATE
        SET medio_threshold = excluded.medio_threshold, alto_threshold = excluded.alto_threshold,
            updated_by = excluded.updated_by, updated_at = now();
    END IF;
    INSERT INTO public.cash_settings_log (store_id, employee_id, action, before, after)
    VALUES (p_store_id, p_supervisor_id, 'set', v_before,
            jsonb_build_object('medio_threshold', round(p_medio, 2), 'alto_threshold', round(p_alto, 2)));
  END IF;

  RETURN QUERY
    SELECT c.store_id, c.medio_threshold, c.alto_threshold FROM public.cash_risk_settings c
     WHERE c.store_id IS NOT DISTINCT FROM p_store_id;
END
$fn$;

-- -----------------------------------------------------------------------------
-- 3) Un solo criterio de día operativo
-- -----------------------------------------------------------------------------
-- Turno del circuito que estaba abierto en la caja en ese momento (si hubo).
CREATE OR REPLACE FUNCTION public.sale_shift(p_register_id uuid, p_at timestamptz)
RETURNS TABLE(shift_id uuid, business_date date, closed_at timestamptz)
LANGUAGE sql STABLE SET search_path = public, pg_catalog
AS $fn$
  SELECT sh.id,
         coalesce(sh.business_date, (sh.opened_at AT TIME ZONE 'America/Argentina/Cordoba')::date),
         sh.closed_at
  FROM public.cash_shifts sh
  WHERE sh.register_id = p_register_id
    AND sh.opened_by IS NOT NULL
    AND sh.opened_at <= p_at
    AND (sh.closed_at IS NULL OR p_at < sh.closed_at)
  ORDER BY sh.opened_at DESC
  LIMIT 1
$fn$;

-- Ventas de un día operativo (todas las estados; el cierre filtra confirmadas).
CREATE OR REPLACE FUNCTION public.sales_for_business_day(p_date date, p_store_id uuid, p_register_id uuid DEFAULT NULL)
RETURNS SETOF public.sales
LANGUAGE sql STABLE SET search_path = public, pg_catalog
AS $fn$
  SELECT s.*
  FROM public.sales s
  LEFT JOIN LATERAL public.sale_shift(s.register_id, coalesce(s.offline_sold_at, s.created_at)) cov ON true
  WHERE s.store_id = p_store_id
    AND (p_register_id IS NULL OR s.register_id = p_register_id)
    AND s.created_at >= (p_date::timestamp AT TIME ZONE 'America/Argentina/Cordoba') - interval '5 minutes'
    AND s.created_at <  ((p_date + 15)::timestamp AT TIME ZONE 'America/Argentina/Cordoba')
    AND coalesce(s.offline_sold_at, s.created_at) >= (p_date::timestamp AT TIME ZONE 'America/Argentina/Cordoba')
    AND coalesce(s.offline_sold_at, s.created_at) <  ((p_date + 8)::timestamp AT TIME ZONE 'America/Argentina/Cordoba')
    AND coalesce(cov.business_date, (coalesce(s.offline_sold_at, s.created_at) AT TIME ZONE 'America/Argentina/Cordoba')::date) = p_date
$fn$;

-- Totales del turno: misma regla de hora (venta offline = su hora real).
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
                       AND x.created_at >= sh.opened_at - interval '5 minutes'
                       AND coalesce(x.offline_sold_at, x.created_at) >= sh.opened_at
                       AND coalesce(x.offline_sold_at, x.created_at) < p_until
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

-- -----------------------------------------------------------------------------
-- 2) Retiros e ingresos con supervisor (en la base, no solo en la pantalla)
-- -----------------------------------------------------------------------------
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
  IF NOT EXISTS (SELECT 1 FROM public.employees WHERE id = p_employee_id AND is_active) THEN
    RAISE EXCEPTION 'empleado_invalido: empleado inexistente o inactivo';
  END IF;
  IF p_authorized_by IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.employees WHERE id = p_authorized_by AND role = 'supervisor' AND is_active) THEN
    RAISE EXCEPTION 'falta_supervisor: los retiros e ingresos de efectivo requieren autorización de un supervisor';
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
  IF NOT EXISTS (SELECT 1 FROM public.employees WHERE id = p_employee_id AND is_active) THEN
    RAISE EXCEPTION 'empleado_invalido: empleado inexistente o inactivo';
  END IF;
  IF p_admin AND NOT EXISTS (SELECT 1 FROM public.employees WHERE id = p_employee_id AND role = 'supervisor' AND is_active) THEN
    RAISE EXCEPTION 'no_supervisor: solo un supervisor puede cerrar un turno sin conteo';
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

-- -----------------------------------------------------------------------------
-- 5) Protección en la base
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cash_shifts_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.opened_by IS NOT NULL THEN
      RAISE EXCEPTION 'turno_protegido: un turno del circuito de caja no se puede borrar';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'closed' AND (
       (NEW.status, NEW.closed_at, NEW.closed_by, NEW.opened_at, NEW.opened_by, NEW.register_id, NEW.store_id,
        NEW.business_date, NEW.opening_cash, NEW.handover_expected, NEW.previous_shift_id,
        NEW.counted_cash, NEW.counted_at, NEW.closing_cash, NEW.expected_cash, NEW.cash_diff,
        NEW.cash_sales_net, NEW.cash_in_total, NEW.cash_out_total, NEW.sales_count, NEW.sales_total,
        NEW.system_debit, NEW.system_credit, NEW.system_mp, NEW.system_cuenta_corriente,
        NEW.close_kind, NEW.close_note)
       IS DISTINCT FROM
       (OLD.status, OLD.closed_at, OLD.closed_by, OLD.opened_at, OLD.opened_by, OLD.register_id, OLD.store_id,
        OLD.business_date, OLD.opening_cash, OLD.handover_expected, OLD.previous_shift_id,
        OLD.counted_cash, OLD.counted_at, OLD.closing_cash, OLD.expected_cash, OLD.cash_diff,
        OLD.cash_sales_net, OLD.cash_in_total, OLD.cash_out_total, OLD.sales_count, OLD.sales_total,
        OLD.system_debit, OLD.system_credit, OLD.system_mp, OLD.system_cuenta_corriente,
        OLD.close_kind, OLD.close_note)) THEN
    RAISE EXCEPTION 'turno_protegido: un turno cerrado no se puede modificar (solo la revisión y la conciliación)';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE OR REPLACE TRIGGER cash_shifts_guard_trg
  BEFORE UPDATE OR DELETE ON public.cash_shifts
  FOR EACH ROW EXECUTE FUNCTION public.cash_shifts_guard();

CREATE OR REPLACE FUNCTION public.cash_movements_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  RAISE EXCEPTION 'Un movimiento de caja no se puede modificar ni borrar: registrá uno inverso';
END
$fn$;

CREATE OR REPLACE TRIGGER cash_movements_no_update
  BEFORE UPDATE OR DELETE ON public.cash_movements
  FOR EACH ROW EXECUTE FUNCTION public.cash_movements_immutable();

-- -----------------------------------------------------------------------------
-- register_cash_diff (misma firma y columnas): día operativo con sale_shift(),
-- hora real de ventas offline y umbrales configurables.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_cash_diff(p_date_from date, p_date_to date, p_store_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(day date, store_id uuid, store_name text, register_id uuid, register_name text, expected_cash numeric, expected_debit numeric, expected_credit numeric, expected_mp numeric, expected_cuenta_corriente numeric, expected_mixto numeric, declared_cash numeric, declared_debit numeric, declared_credit numeric, declared_mp numeric, declared_cuenta_corriente numeric, declared_mixto numeric, diff_cash numeric, diff_debit numeric, diff_credit numeric, diff_mp numeric, diff_cuenta_corriente numeric, diff_mixto numeric, diff_total numeric, abs_diff_total numeric, risk_level text, reasons text[])
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_catalog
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

-- -----------------------------------------------------------------------------
-- Seguridad y permisos: solo el servidor (service_role)
-- -----------------------------------------------------------------------------
ALTER TABLE public.cash_risk_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_settings_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cash_risk_settings, public.cash_settings_log FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.cash_risk_settings, public.cash_settings_log TO service_role;
REVOKE ALL ON SEQUENCE public.cash_settings_log_id_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.cash_settings_log_id_seq TO service_role;

REVOKE ALL ON FUNCTION public.cash_risk_settings_set(uuid, uuid, numeric, numeric, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sale_shift(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sales_for_business_day(date, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cash_shifts_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cash_movements_immutable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cash_shift_compute(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cash_movement_add(uuid, text, numeric, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cash_shift_close(uuid, uuid, numeric, numeric, numeric, numeric, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.register_cash_diff(date, date, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cash_risk_settings_set(uuid, uuid, numeric, numeric, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.sale_shift(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.sales_for_business_day(date, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.cash_shift_compute(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.cash_movement_add(uuid, text, numeric, text, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.cash_shift_close(uuid, uuid, numeric, numeric, numeric, numeric, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.register_cash_diff(date, date, uuid) TO service_role;

COMMIT;
