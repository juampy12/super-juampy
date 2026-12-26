-- =============================================================================
-- Fase 4 — Integridad de ventas, stock y funcionamiento offline
--          + correcciones de la fase 3
-- =============================================================================
-- Requiere: fases 2.1, 2.2, 2.2b y 3 ya aplicadas. Se puede reaplicar.
-- Reversión: 2026-12-26_integridad_fase4_rollback.sql
--
-- Qué hace:
--   A) Fase 3:
--      1. Historial de precios: identifica al empleado también en edición,
--         importación y altas (encabezado del servidor x-sj-employee, solo
--         aceptado con la clave del servidor). Sin dato: queda vacío, no se inventa.
--      2. product_price_set: el control de concurrencia ya no se saltea cuando
--         el producto nunca tuvo fecha de actualización.
--      3. Duplicados: candado y control de código equivalente en TODAS las vías
--         (alta, edición de código, reactivación). product_code_matches sin tope de 20.
--      4. Historial de precios inalterable aunque se borre el producto
--         (ya no se borra en cascada; guarda código y nombre).
--      5. Un precio positivo que redondea a 0,00 se rechaza.
--   B) Ventas:
--      - pos_confirm_sale: venta, ítems, pago y movimientos de stock en una sola
--        transacción, con idempotencia, stock bloqueado en orden fijo (sin
--        carreras ni bloqueos cruzados), movimientos ligados a la venta y al
--        ítem, y el stock realmente descontado guardado por línea.
--      - Ventas offline: hora declarada de cobro y hora de recepción por
--        separado, en la misma transacción. Nunca se asignan a un turno o día
--        ya cerrado: quedan marcadas para conciliar por un supervisor.
--      - void_sale_atomic: devuelve exactamente lo que se descontó.
--      - register_cash_diff (control diario 2.2b): informa las ventas offline
--        pendientes de conciliar / conciliadas, sin cambiar importes.
--   C) Stock: ajuste de Inventario atómico (stock_adjust_apply) y reporte de
--      inconsistencias entre existencias y movimientos (solo lectura).
--   D) Inventario paginado en el servidor (products_stock_page).
--
-- NO modifica confirm_sale_with_stock ni bulk_update_product_prices_v3.
-- Mantiene la regla vigente de stock insuficiente: se vende igual, el stock
-- no baja de 0 y el faltante queda registrado (sale_stock_deficit).
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 0) Verificaciones previas
-- -----------------------------------------------------------------------------
DO $pre$
DECLARE
  v_md5 text;
BEGIN
  IF to_regprocedure('public.product_quick_create(text,text,numeric,uuid,boolean)') IS NULL
     OR to_regprocedure('public.product_price_set(uuid,numeric,uuid,timestamptz,text)') IS NULL
     OR to_regclass('public.product_price_log') IS NULL THEN
    RAISE EXCEPTION 'Falta la fase 3: aplicar 2026-12-26_carga_rapida_fase3.sql antes';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'sales' AND column_name = 'offline_sold_at')
     OR to_regprocedure('public.sale_shift(uuid,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'Falta la fase 2.2b: aplicar 2026-12-26_caja_ajustes_fase2_2b.sql antes';
  END IF;
  IF to_regprocedure('public.register_cash_diff(date,date,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Falta register_cash_diff (fase 2.2b)';
  END IF;
  SELECT md5(pg_get_functiondef('public.register_cash_diff(date,date,uuid)'::regprocedure)) INTO v_md5;
  IF v_md5 <> 'bc07e8e4946bbafe7eb45b48952f25d9'
     AND pg_get_functiondef('public.register_cash_diff(date,date,uuid)'::regprocedure) NOT LIKE '%fase 4%' THEN
    RAISE EXCEPTION 'register_cash_diff no es la versión de la fase 2.2b (md5 %). Revisar antes de seguir.', v_md5;
  END IF;
  IF to_regprocedure('public.void_sale_atomic(uuid,text,uuid,text,text,uuid,text,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'No existe void_sale_atomic con la firma esperada';
  END IF;
  -- La anulación se reemplaza: tiene que ser la versión conocida (la que guarda
  -- la reversión) o la de esta fase (reaplicación).
  SELECT md5(pg_get_functiondef('public.void_sale_atomic(uuid,text,uuid,text,text,uuid,text,uuid,uuid)'::regprocedure)) INTO v_md5;
  IF v_md5 <> '9d48c908346de23dbcb12913d93fa80a'
     AND pg_get_functiondef('public.void_sale_atomic(uuid,text,uuid,text,text,uuid,text,uuid,uuid)'::regprocedure) NOT LIKE '%fase 4%' THEN
    RAISE EXCEPTION 'void_sale_atomic no es la versión esperada (md5 %). Revisar antes de seguir.', v_md5;
  END IF;
END
$pre$;

-- -----------------------------------------------------------------------------
-- A4) Historial de precios: no se borra con el producto
-- -----------------------------------------------------------------------------
ALTER TABLE public.product_price_log ADD COLUMN IF NOT EXISTS product_sku text;
ALTER TABLE public.product_price_log ADD COLUMN IF NOT EXISTS product_name text;
ALTER TABLE public.product_price_log ALTER COLUMN product_id DROP NOT NULL;

-- Completar código y nombre de las filas que ya existían (el candado de
-- inalterable se saltea solo para este relleno, dentro de esta transacción).
ALTER TABLE public.product_price_log DISABLE TRIGGER product_price_log_no_update;
UPDATE public.product_price_log l
   SET product_sku = p.sku, product_name = p.name
  FROM public.products p
 WHERE p.id = l.product_id AND l.product_name IS NULL;
ALTER TABLE public.product_price_log ENABLE TRIGGER product_price_log_no_update;

DO $fk$
DECLARE r record;
BEGIN
  FOR r IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'public.product_price_log'::regclass AND contype = 'f'
              AND conkey = ARRAY[(SELECT attnum FROM pg_attribute
                                   WHERE attrelid = 'public.product_price_log'::regclass AND attname = 'product_id')]
  LOOP
    EXECUTE format('ALTER TABLE public.product_price_log DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE public.product_price_log
    ADD CONSTRAINT product_price_log_product_id_fkey
    FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE SET NULL;
END
$fk$;

-- -----------------------------------------------------------------------------
-- A1) Quién cambió el precio
-- -----------------------------------------------------------------------------
-- 1º lo que informa una función de la base (set_config, dentro de su transacción).
-- 2º el encabezado x-sj-employee que manda el servidor de la app, SOLO si la
--    llamada viene con la clave del servidor (rol service_role).
-- Sin ninguno: empleado vacío y origen 'sin_detalle' (operaciones automáticas).
CREATE OR REPLACE FUNCTION public.products_price_audit()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $fn$
DECLARE
  v_emp text := nullif(current_setting('sj.price_employee', true), '');
  v_src text := nullif(current_setting('sj.price_source', true), '');
  v_hdr jsonb;
  v_role text;
BEGIN
  IF TG_OP = 'INSERT' OR NEW.price IS DISTINCT FROM OLD.price THEN
    IF v_emp IS NULL THEN
      BEGIN
        v_role := nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role';
        v_hdr  := nullif(current_setting('request.headers', true), '')::jsonb;
      EXCEPTION WHEN others THEN
        v_role := NULL; v_hdr := NULL;
      END;
      IF v_role = 'service_role' AND v_hdr IS NOT NULL THEN
        v_emp := v_hdr ->> 'x-sj-employee';
        IF v_src IS NULL AND (v_hdr ->> 'x-sj-price-source') IN
           ('edicion', 'importacion', 'alta', 'alta_masiva', 'edicion_masiva') THEN
          v_src := v_hdr ->> 'x-sj-price-source';
        END IF;
      END IF;
    END IF;
    IF v_emp IS NOT NULL AND (v_emp !~ '^[0-9a-f-]{36}$'
        OR NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = v_emp::uuid)) THEN
      v_emp := NULL;
    END IF;
    INSERT INTO public.product_price_log (product_id, old_price, new_price, source, employee_id, product_sku, product_name)
    VALUES (NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.price END, NEW.price,
            coalesce(v_src, 'sin_detalle'), v_emp::uuid, NEW.sku, NEW.name);
  END IF;
  RETURN NULL;
END
$fn$;

-- -----------------------------------------------------------------------------
-- A3) Códigos equivalentes: sin tope y con el mismo candado en todas las vías
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.product_code_matches(p_code text)
RETURNS TABLE(id uuid, sku text, plu text, name text, price numeric, active boolean,
              price_updated_at timestamptz, created_at timestamptz, is_weighted boolean, exact boolean)
LANGUAGE sql STABLE SET search_path = public, pg_catalog
AS $fn$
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
$fn$;

DO $d$ BEGIN
  -- Reaplicación sobre una versión de prueba que devolvía integer.
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND p.proname = 'product_code_lock_key'
                AND p.prorettype = 'integer'::regtype) THEN
    DROP FUNCTION public.product_code_lock_key(text);
  END IF;
END $d$;

-- Candado por código normalizado (mismo criterio de equivalencia que la fase 3),
-- repartido en 1.024 "cajones": dos códigos equivalentes caen siempre en el
-- mismo cajón, y una importación de miles de productos en una sola
-- transacción toma como mucho 1.024 candados (sin cajones, 20.000 altas
-- agotaban la memoria de candados de la base).
CREATE OR REPLACE FUNCTION public.product_code_lock_key(p_code text)
RETURNS bigint LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $fn$
  SELECT 7390000000::bigint + (hashtext('product_code:' ||
    CASE WHEN btrim(p_code) ~ '^[0-9]+$' THEN ltrim(btrim(p_code), '0') ELSE btrim(p_code) END) & 1023)
$fn$;

-- Ningún producto ACTIVO puede quedar con un código igual o equivalente al de
-- otro activo: alta (cualquier pantalla), cambio de código y reactivación.
-- No toca los pares que ya existían (no fusiona ni desactiva nada): solo
-- impide crear uno nuevo.
CREATE OR REPLACE FUNCTION public.products_code_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $fn$
DECLARE
  v_code text := btrim(coalesce(NEW.sku, ''));
  v_other record;
BEGIN
  IF NOT coalesce(NEW.active, false) OR v_code = '' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.sku IS NOT DISTINCT FROM OLD.sku
     AND coalesce(OLD.active, false) = coalesce(NEW.active, false) THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(public.product_code_lock_key(v_code));
  SELECT m.id, m.sku, m.name INTO v_other
    FROM public.product_code_matches(v_code) m
   WHERE m.active AND m.id <> NEW.id
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'codigo_duplicado: ya existe un producto activo con ese código (% · %)', v_other.sku, v_other.name
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS products_code_guard_trg ON public.products;
CREATE TRIGGER products_code_guard_trg
  BEFORE INSERT OR UPDATE OF sku, active ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.products_code_guard();

-- -----------------------------------------------------------------------------
-- A2 + A5) Precio: concurrencia siempre controlada y nada que redondee a 0
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.product_quick_create(p_code text, p_name text, p_price numeric,
                                                       p_employee_id uuid, p_is_weighted boolean DEFAULT false)
RETURNS TABLE(status text, product_id uuid, sku text, name text, price numeric, active boolean)
LANGUAGE plpgsql SET search_path = public, pg_catalog
AS $fn$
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
  IF p_price IS NULL OR round(p_price, 2) <= 0 OR p_price > 100000000 THEN
    RAISE EXCEPTION 'precio_invalido: el precio tiene que ser mayor a 0 (con hasta 2 decimales)';
  END IF;

  PERFORM pg_advisory_xact_lock(public.product_code_lock_key(v_code));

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
$fn$;

-- p_expected_updated_at = el price_updated_at que vio quien edita, AUNQUE sea
-- NULL (producto que nunca tuvo fecha). Se compara siempre: si otro lo cambió
-- mientras tanto → 'conflict'.
CREATE OR REPLACE FUNCTION public.product_price_set(p_product_id uuid, p_price numeric, p_employee_id uuid,
                                                    p_expected_updated_at timestamptz DEFAULT NULL,
                                                    p_source text DEFAULT 'carga_rapida')
RETURNS TABLE(status text, product_id uuid, old_price numeric, price numeric, price_updated_at timestamptz)
LANGUAGE plpgsql SET search_path = public, pg_catalog
AS $fn$
#variable_conflict use_column
DECLARE
  v_p record;
  v_new numeric := round(p_price, 2);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = p_employee_id AND e.role = 'supervisor' AND e.is_active) THEN
    RAISE EXCEPTION 'no_supervisor: solo un supervisor puede cambiar precios';
  END IF;
  IF p_price IS NULL OR v_new <= 0 OR p_price > 100000000 THEN
    RAISE EXCEPTION 'precio_invalido: el precio tiene que ser mayor a 0 (con hasta 2 decimales)';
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
  IF v_p.price_updated_at IS DISTINCT FROM p_expected_updated_at THEN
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
$fn$;

-- -----------------------------------------------------------------------------
-- B) Ventas: columnas nuevas
-- -----------------------------------------------------------------------------
-- created_at              = hora en que el SERVIDOR recibió la venta.
-- declared_sold_at        = hora de cobro que declaró el dispositivo (offline).
-- offline_sold_at (2.2b)  = hora con la que se contabiliza: la declarada solo
--                           si es válida y su turno y su día siguen abiertos.
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS declared_sold_at timestamptz;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS client_total numeric(12,2);
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS offline_review text;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS offline_review_reasons text[];
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS offline_reviewed_by uuid REFERENCES public.employees(id);
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS offline_reviewed_at timestamptz;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS offline_review_note text;

DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sales_offline_review_chk') THEN
    ALTER TABLE public.sales ADD CONSTRAINT sales_offline_review_chk
      CHECK (offline_review IS NULL OR offline_review IN ('pendiente', 'conciliada'));
  END IF;
  -- La hora declarada es solo para auditoría (no decide el turno): se guarda
  -- aunque sea dudosa, dentro de un año para cada lado de la recepción.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sales_declared_sold_at_chk') THEN
    ALTER TABLE public.sales ADD CONSTRAINT sales_declared_sold_at_chk
      CHECK (declared_sold_at IS NULL OR declared_sold_at BETWEEN created_at - interval '366 days' AND created_at + interval '366 days');
  END IF;
END
$c$;
CREATE INDEX IF NOT EXISTS sales_offline_review_idx ON public.sales (created_at) WHERE offline_review = 'pendiente';

-- Stock realmente descontado por línea (menor que la cantidad si faltaba stock).
ALTER TABLE public.sale_items ADD COLUMN IF NOT EXISTS stock_deducted numeric(12,3);
CREATE INDEX IF NOT EXISTS stock_movements_sale_idx ON public.stock_movements (sale_id) WHERE sale_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- B) Confirmación de venta atómica
-- -----------------------------------------------------------------------------
-- Misma matemática de ofertas y de stock que confirm_sale_with_stock. Cambia:
--   * idempotencia dentro de la transacción (la misma clave nunca crea dos ventas)
--   * stock bloqueado en orden fijo por producto antes de calcular faltantes
--   * movimientos ligados a la venta y al ítem; stock descontado por línea
--   * ofertas evaluadas a la hora de cobro (p_priced_at), no a la de sincronizar
--   * datos offline y marca de conciliación en la misma transacción
-- p_review_reasons: motivos que detectó el servidor de la app (ej. el precio
-- cambió mientras la caja estaba sin conexión). Se suman los de la base.
CREATE OR REPLACE FUNCTION public.pos_confirm_sale(
  p_store_id uuid,
  p_register_id uuid,
  p_items jsonb,
  p_total numeric,
  p_payment jsonb,
  p_idempotency_key text,
  p_offline boolean DEFAULT false,
  p_declared_sold_at timestamptz DEFAULT NULL,
  p_client_total numeric DEFAULT NULL,
  p_review_reasons text[] DEFAULT NULL
)
RETURNS TABLE(sale_id uuid, duplicate boolean, total numeric, offline_review text, review_reasons text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
AS $fn$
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
$fn$;

-- -----------------------------------------------------------------------------
-- B) Conciliación de ventas offline (supervisor, con nota obligatoria)
-- -----------------------------------------------------------------------------
-- El dispositivo NUNCA mete una venta en un turno cerrado. Al conciliar, el
-- supervisor puede decidir asignarla al turno en que se cobró
-- (p_assign_to_declared): queda registrado quién, cuándo y por qué.
-- No se puede asignar a un día que ya tiene cierre de caja.
DROP FUNCTION IF EXISTS public.sale_offline_reconcile(uuid, uuid, text);
CREATE OR REPLACE FUNCTION public.sale_offline_reconcile(p_sale_id uuid, p_employee_id uuid, p_note text,
                                                         p_assign_to_declared boolean DEFAULT false)
RETURNS TABLE(status text, sale_id uuid, reviewed_at timestamptz, assigned boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
AS $fn$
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
$fn$;

-- Una conciliación hecha no se deshace ni se edita; la hora declarada no se
-- cambia; y la hora con la que se contabiliza una venta (offline_sold_at) solo
-- la puede fijar la conciliación de un supervisor.
CREATE OR REPLACE FUNCTION public.sales_offline_review_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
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
$fn$;
DROP TRIGGER IF EXISTS sales_offline_review_guard_trg ON public.sales;
CREATE TRIGGER sales_offline_review_guard_trg
  BEFORE UPDATE ON public.sales
  FOR EACH ROW EXECUTE FUNCTION public.sales_offline_review_guard();

-- -----------------------------------------------------------------------------
-- B) Anulación: devuelve exactamente lo descontado (fase 4)
-- -----------------------------------------------------------------------------
-- Ventas registradas con pos_confirm_sale guardan stock_deducted por línea y se
-- devuelve eso. Ventas anteriores (sin el dato) mantienen el criterio de antes:
-- se devuelve la cantidad vendida.
CREATE OR REPLACE FUNCTION public.void_sale_atomic(p_sale_id uuid, p_reason text, p_void_authorized_by uuid, p_void_authorized_code text, p_void_authorized_name text, p_voided_by uuid, p_voided_by_role text, p_voided_from_store_id uuid, p_voided_from_register_id uuid)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- fase 4: devuelve stock_deducted cuando existe; stock bloqueado en orden fijo.
DECLARE
  v_sale    record;
  v_item    record;
  v_now     timestamptz := now();
  v_payment jsonb;
  v_back    numeric;
BEGIN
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

  IF v_sale.store_id IS NOT NULL THEN
    INSERT INTO public.product_stocks (store_id, product_id, stock)
    SELECT DISTINCT v_sale.store_id, si.product_id, 0
      FROM public.sale_items si
     WHERE si.sale_id = p_sale_id AND si.product_id IS NOT NULL
    ON CONFLICT (product_id, store_id) DO NOTHING;
    PERFORM 1 FROM public.product_stocks ps
     WHERE ps.store_id = v_sale.store_id
       AND ps.product_id IN (SELECT si.product_id FROM public.sale_items si WHERE si.sale_id = p_sale_id)
     ORDER BY ps.product_id
     FOR UPDATE;

    FOR v_item IN
      SELECT si.id, si.product_id, si.quantity, si.stock_deducted
      FROM public.sale_items si
      WHERE si.sale_id = p_sale_id
        AND si.product_id IS NOT NULL
        AND si.quantity > 0
      ORDER BY si.product_id, si.id
    LOOP
      v_back := coalesce(v_item.stock_deducted, v_item.quantity);
      IF v_back > 0 THEN
        UPDATE public.product_stocks SET stock = stock + v_back
         WHERE store_id = v_sale.store_id AND product_id = v_item.product_id;
      END IF;
      INSERT INTO public.stock_movements
        (store_id, product_id, qty, qty_delta, delta, reason, note, created_at, sale_id, ref_sale_id, ref_item_id)
      VALUES (
        v_sale.store_id, v_item.product_id, v_back, v_back, v_back, 'void_sale',
        'Anulación de venta ' || p_sale_id ||
          '. Autorizó ' || COALESCE(p_void_authorized_code, '') ||
          '. Motivo: ' || COALESCE(p_reason, '') ||
          CASE WHEN v_item.stock_deducted IS NOT NULL AND v_item.stock_deducted < v_item.quantity
               THEN '. Se devuelve lo descontado (' || v_item.stock_deducted || ' de ' || v_item.quantity || ')'
               ELSE '' END,
        v_now, p_sale_id, p_sale_id, v_item.id
      );
    END LOOP;
  END IF;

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

-- -----------------------------------------------------------------------------
-- B) Control diario de caja (register_cash_diff, fase 2.2b) con ventas offline
-- -----------------------------------------------------------------------------
-- Única diferencia con la 2.2b: las ventas offline que el sistema dejó fuera de
-- su turno ya no se informan como "ventas con la caja cerrada"; se informan
-- como pendientes de conciliar (riesgo medio) o ya conciliadas (sin riesgo).
-- Los importes esperados y las diferencias no cambian.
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

-- -----------------------------------------------------------------------------
-- C) Ajuste de stock atómico (Inventario)
-- -----------------------------------------------------------------------------
-- Fija el stock contado de varios productos de UNA sucursal. La diferencia se
-- calcula con el stock bloqueado en ese instante (si se vendió algo mientras
-- se contaba, el movimiento queda bien) y stock + movimiento van juntos.
-- p_changes: [{"product_id": "...", "stock": 12}, ...]
CREATE OR REPLACE FUNCTION public.stock_adjust_apply(p_store_id uuid, p_changes jsonb, p_reason text, p_note text)
RETURNS TABLE(product_id uuid, changed boolean, before numeric, stored numeric, delta numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
AS $fn$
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
$fn$;

-- -----------------------------------------------------------------------------
-- C) Reporte de inconsistencias (solo lectura)
-- -----------------------------------------------------------------------------
-- kind:
--   'stock_negativo'        existencia menor a 0
--   'venta_sin_movimiento'  línea de venta registrada con pos_confirm_sale sin su movimiento
--   'anulacion_incompleta'  venta anulada con líneas sin devolución registrada
--   'stock_vs_movimientos'  la existencia no coincide con la suma de movimientos.
--                           Informativo: los movimientos anteriores a su
--                           registro sistemático no cuentan el stock inicial.
CREATE OR REPLACE FUNCTION public.stock_consistency_report(p_store_id uuid DEFAULT NULL)
RETURNS TABLE(kind text, store_id uuid, product_id uuid, product_name text, stock numeric,
              movements_sum numeric, difference numeric, sale_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
AS $fn$
  SELECT 'stock_negativo', ps.store_id, ps.product_id, p.name, ps.stock, NULL::numeric, ps.stock, NULL::uuid
    FROM public.product_stocks ps JOIN public.products p ON p.id = ps.product_id
   WHERE ps.stock < 0 AND (p_store_id IS NULL OR ps.store_id = p_store_id)
  UNION ALL
  SELECT 'venta_sin_movimiento', s.store_id, si.product_id, p.name, NULL, NULL, si.quantity, s.id
    FROM public.sale_items si
    JOIN public.sales s ON s.id = si.sale_id
    JOIN public.products p ON p.id = si.product_id
   WHERE si.stock_deducted IS NOT NULL
     AND (p_store_id IS NULL OR s.store_id = p_store_id)
     AND NOT EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.reason = 'sale' AND m.ref_item_id = si.id)
  UNION ALL
  SELECT 'anulacion_incompleta', s.store_id, si.product_id, p.name, NULL, NULL, si.quantity, s.id
    FROM public.sale_items si
    JOIN public.sales s ON s.id = si.sale_id AND s.status = 'anulada'
    JOIN public.products p ON p.id = si.product_id
   WHERE si.stock_deducted IS NOT NULL
     AND (p_store_id IS NULL OR s.store_id = p_store_id)
     AND NOT EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.reason = 'void_sale' AND m.ref_item_id = si.id)
  UNION ALL
  SELECT 'stock_vs_movimientos', ps.store_id, ps.product_id, p.name, ps.stock, mv.total, ps.stock - mv.total, NULL
    FROM public.product_stocks ps
    JOIN public.products p ON p.id = ps.product_id
    JOIN LATERAL (SELECT coalesce(sum(coalesce(m.delta, m.qty_delta, 0)), 0) AS total
                    FROM public.stock_movements m
                   WHERE m.store_id = ps.store_id AND m.product_id = ps.product_id) mv ON true
   WHERE (p_store_id IS NULL OR ps.store_id = p_store_id)
     AND ps.stock <> mv.total
$fn$;

-- -----------------------------------------------------------------------------
-- D) Inventario paginado en el servidor
-- -----------------------------------------------------------------------------
-- Una página de productos ACTIVOS con el stock de UNA sucursal, más el total.
-- Mismo criterio de búsqueda que products_with_stock (nombre o código, sin
-- distinguir mayúsculas) y mismo filtro de proveedor ('none' = sin proveedor).
CREATE OR REPLACE FUNCTION public.products_stock_page(p_store uuid, p_query text DEFAULT NULL,
                                                      p_supplier_id text DEFAULT NULL,
                                                      p_offset integer DEFAULT 0, p_limit integer DEFAULT 200)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_catalog
AS $fn$
  WITH f AS (
    SELECT p.id, p.sku, p.name, p.is_weighted
      FROM public.products p
     WHERE p.active
       AND (nullif(btrim(p_query), '') IS NULL
            OR p.name ILIKE '%' || btrim(p_query) || '%'
            OR p.sku  ILIKE '%' || btrim(p_query) || '%')
       AND (p_supplier_id IS NULL
            OR (p_supplier_id = 'none' AND p.supplier_id IS NULL)
            OR (p_supplier_id <> 'none' AND p.supplier_id = p_supplier_id::uuid))
  ),
  pg AS (
    SELECT f.id, f.sku, f.name, f.is_weighted, coalesce(ps.stock, 0) AS stock
      FROM f
      LEFT JOIN public.product_stocks ps ON ps.store_id = p_store AND ps.product_id = f.id
     ORDER BY f.name, f.id
    OFFSET greatest(coalesce(p_offset, 0), 0)
     LIMIT least(greatest(coalesce(p_limit, 200), 1), 500)
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM f),
    'rows', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'sku', sku, 'name', name,
                                                         'is_weighted', is_weighted, 'stock', stock)
                                       ORDER BY name, id) FROM pg), '[]'::jsonb))
$fn$;
CREATE INDEX IF NOT EXISTS products_active_name_idx ON public.products (name, id) WHERE active;

-- -----------------------------------------------------------------------------
-- Permisos: solo el servidor (service_role)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.pos_confirm_sale(uuid, uuid, jsonb, numeric, jsonb, text, boolean, timestamptz, numeric, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sale_offline_reconcile(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.stock_adjust_apply(uuid, jsonb, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.stock_consistency_report(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.products_stock_page(uuid, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.product_code_lock_key(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.products_code_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sales_offline_review_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.product_code_matches(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.product_quick_create(text, text, numeric, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.product_price_set(uuid, numeric, uuid, timestamptz, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.products_price_audit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_confirm_sale(uuid, uuid, jsonb, numeric, jsonb, text, boolean, timestamptz, numeric, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.sale_offline_reconcile(uuid, uuid, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.stock_adjust_apply(uuid, jsonb, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.stock_consistency_report(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.products_stock_page(uuid, text, text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.product_code_matches(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.product_code_lock_key(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.product_quick_create(text, text, numeric, uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.product_price_set(uuid, numeric, uuid, timestamptz, text) TO service_role;

COMMIT;
