-- =============================================================================
-- Fase 2.1 — register_cash_diff alineada con lib/closureMath.ts
-- BORRADOR. NO APLICADO EN PRODUCCIÓN. Requiere aprobación explícita.
-- Reversión: sql/2026-12-21_register_cash_diff_fase2_1_rollback.sql
--
-- No toca tablas ni datos: solo crea 2 funciones auxiliares nuevas y reemplaza
-- register_cash_diff con la MISMA firma y las MISMAS columnas de salida
-- (CREATE OR REPLACE compatible; consumidores: /api/intelligence/register-diff
-- y /api/home-summary).
--
-- Conceptos (no confundir):
--   expected_cash  = efectivo que DEBERÍA haber entrado por ventas confirmadas
--                    del día = Σ (efectivo recibido − vuelto). Mismo cálculo que
--                    lib/closureMath.ts (cierre guardado y pantalla de cierres).
--   fondo de caja  = cash_shifts.opening_cash del primer turno del día de esa
--                    caja (0 si no hay turno registrado, y se avisa).
--   real_cash      = efectivo CONTADO físicamente al cerrar (cash_closures).
--   declared_cash  = efectivo contado neto de fondo = real_cash − fondo.
--                    NULL si el cierre no tiene conteo (real_cash vacío).
--   total_cash     = efectivo ASENTADO por el sistema al cerrar (snapshot de
--                    expected_cash en ese momento). NO es un conteo: se usa
--                    solo para detectar ventas/anulaciones posteriores al cierre.
--
-- Medios electrónicos: no existe conteo propio en el esquema; "declarado" es
-- lo asentado en el cierre (total_debit, etc.) y la diferencia indica cambios
-- posteriores al cierre (conciliar contra posnet/MP queda fuera de alcance).
--
-- Riesgo: se calcula sobre la SUMA DE VALORES ABSOLUTOS por medio de pago, para
-- que un faltante en un medio no se compense con un sobrante en otro. El total
-- de las ventas mixtas (declared/expected_mixto) es informativo y NO entra en
-- diff_total / abs_diff_total / riesgo: sus partes ya están en efectivo,
-- débito, etc. (evita contarlas dos veces).
-- =============================================================================

BEGIN;

-- Control previo: solo se aplica sobre la versión revisada de producción
-- (md5 e573b3399f81df8b9030cd4f52b66819). Si alguien la cambió desde la
-- revisión, se aborta sin tocar nada.
DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.register_cash_diff(date,date,uuid)'::regprocedure)) <> 'e573b3399f81df8b9030cd4f52b66819' THEN
    RAISE EXCEPTION 'register_cash_diff no es la versión revisada (md5 distinto). Migración cancelada.';
  END IF;
END
$pre$;

-- Número seguro desde jsonb, con la misma semántica que safeNum() en TS:
-- number → valor; string numérica → valor; string vacía/no numérica → 0;
-- boolean → 1/0; null/objeto/array/ausente → 0.
CREATE FUNCTION public.closure_num(p jsonb)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $fn$
  SELECT CASE jsonb_typeof(p)
    WHEN 'number'  THEN (p #>> '{}')::numeric
    WHEN 'string'  THEN CASE
        WHEN btrim(p #>> '{}') ~ '^[-+]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][-+]?[0-9]+)?$'
          THEN btrim(p #>> '{}')::numeric
        ELSE 0 END
    WHEN 'boolean' THEN CASE WHEN p = 'true'::jsonb THEN 1 ELSE 0 END
    ELSE 0
  END
$fn$;

-- Importes por medio de pago de UNA venta, con la semántica exacta de
-- cashOfSale() y accumulateClosureTotals() de lib/closureMath.ts:
--  * efectivo: recibido = breakdown.cash ?? total_paid ?? total
--  * mixto:    recibido = breakdown.cash ?? 0; resto = debit+credit+mp+(cuenta_corriente ?? account)
--  * vuelto = payment.change si existe y no es null/"" (si no es numérico → 0);
--             si no existe, se deduce: max(0, recibido + resto − total);
--             siempre acotado a [0, recibido]
--  * efectivo neto = recibido − vuelto (redondeo a centavos igual que TS)
--  * débito/crédito/MP/cta. cte. con método simple: breakdown.X ?? total_paid ?? total
--    (cuenta corriente acepta la clave vieja "account")
--  * mixto: cada parte con ?? 0, y mixto_total = total de la venta (informativo)
--  * breakdown que no es objeto se trata como {} (igual que TS)
CREATE FUNCTION public.closure_payment_amounts(p_payment jsonb, p_total numeric)
RETURNS TABLE(cash_in numeric, cash_change numeric, cash_net numeric,
              debit numeric, credit numeric, mp numeric, cuenta_corriente numeric,
              mixto_total numeric)
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public, pg_catalog
AS $fn$
  WITH b AS (
    SELECT
      coalesce(p_payment ->> 'method', '') AS method,
      CASE WHEN jsonb_typeof(p_payment -> 'breakdown') = 'object' THEN p_payment -> 'breakdown' ELSE '{}'::jsonb END AS bd,
      coalesce(p_total, 0) AS sale_total,
      nullif(p_payment -> 'total_paid', 'null'::jsonb) AS total_paid_j,
      nullif(p_payment -> 'change', 'null'::jsonb) AS change_j
  ),
  k AS (
    SELECT b.*,
      nullif(bd -> 'cash', 'null'::jsonb)             AS cash_j,
      nullif(bd -> 'debit', 'null'::jsonb)            AS debit_j,
      nullif(bd -> 'credit', 'null'::jsonb)           AS credit_j,
      nullif(bd -> 'mp', 'null'::jsonb)               AS mp_j,
      coalesce(nullif(bd -> 'cuenta_corriente', 'null'::jsonb), nullif(bd -> 'account', 'null'::jsonb)) AS cc_j,
      coalesce(total_paid_j, to_jsonb(coalesce(p_total, 0))) AS paid_j
    FROM b
  ),
  c AS (
    SELECT k.*,
      CASE k.method
        WHEN 'efectivo' THEN closure_num(coalesce(cash_j, paid_j))
        WHEN 'mixto'    THEN closure_num(coalesce(cash_j, '0'::jsonb))
        ELSE 0 END AS cin,
      CASE WHEN k.method = 'mixto'
        THEN closure_num(debit_j) + closure_num(credit_j) + closure_num(mp_j) + closure_num(cc_j)
        ELSE 0 END AS non_cash
    FROM k
  ),
  d AS (
    SELECT c.*,
      CASE WHEN c.method IN ('efectivo','mixto') THEN
        least(c.cin, greatest(0,
          CASE WHEN c.change_j IS NOT NULL AND c.change_j <> '""'::jsonb
               THEN closure_num(c.change_j)
               ELSE greatest(0, c.cin + c.non_cash - c.sale_total) END))
      ELSE 0 END AS chg
    FROM c
  )
  SELECT
    floor(d.cin * 100 + 0.5) / 100                                  AS cash_in,
    floor(d.chg * 100 + 0.5) / 100                                  AS cash_change,
    floor((d.cin - d.chg) * 100 + 0.5) / 100                        AS cash_net,
    CASE d.method WHEN 'debito' THEN closure_num(coalesce(d.debit_j, d.paid_j))
                  WHEN 'mixto'  THEN closure_num(coalesce(d.debit_j, '0'::jsonb)) ELSE 0 END AS debit,
    CASE d.method WHEN 'credito' THEN closure_num(coalesce(d.credit_j, d.paid_j))
                  WHEN 'mixto'   THEN closure_num(coalesce(d.credit_j, '0'::jsonb)) ELSE 0 END AS credit,
    CASE d.method WHEN 'mp'    THEN closure_num(coalesce(d.mp_j, d.paid_j))
                  WHEN 'mixto' THEN closure_num(coalesce(d.mp_j, '0'::jsonb)) ELSE 0 END AS mp,
    CASE d.method WHEN 'cuenta_corriente' THEN closure_num(coalesce(d.cc_j, d.paid_j))
                  WHEN 'mixto'            THEN closure_num(coalesce(d.cc_j, '0'::jsonb)) ELSE 0 END AS cuenta_corriente,
    CASE WHEN d.method = 'mixto' THEN d.sale_total ELSE 0 END         AS mixto_total
  FROM d
$fn$;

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

-- Permisos: igual que la función actual en producción (solo postgres y
-- service_role). Supabase da EXECUTE por defecto a anon/authenticated en
-- funciones nuevas de public: se revoca explícitamente.
REVOKE ALL ON FUNCTION public.closure_num(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.closure_payment_amounts(jsonb, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.closure_num(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.closure_payment_amounts(jsonb, numeric) TO service_role;
REVOKE ALL ON FUNCTION public.register_cash_diff(date, date, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_cash_diff(date, date, uuid) TO service_role;

COMMIT;
