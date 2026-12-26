-- =============================================================================
-- Fase 3 — Catálogo y carga rápida de mercadería
-- BORRADOR. NO APLICADO EN PRODUCCIÓN. Requiere aprobación explícita.
-- Independiente de las fases de caja (se puede aplicar antes o después).
-- Reversión: sql/2026-12-26_carga_rapida_fase3_rollback.sql
--
-- Qué hace (sin borrar ni modificar datos existentes):
--  1) Búsqueda de códigos equivalentes con índice: un mismo código con o sin
--     ceros adelante (4166 = 000000004166), solo para códigos 100% numéricos.
--     Antes se buscaba con ilike '%…' (recorre toda la tabla).
--  2) Historial de precios: public.product_price_log (append-only). Un trigger
--     registra TODO cambio de precio de products, venga de donde venga (carga
--     rápida, edición, importación masiva). Si la operación informa quién la
--     hizo (carga rápida), queda el empleado.
--  3) Alta rápida atómica: product_quick_create bloquea por código normalizado
--     para que dos personas que escanean el mismo producto a la vez no creen
--     dos registros, y nunca crea un duplicado de un código equivalente
--     (activo o inactivo).
--  4) Cambio de precio con control de concurrencia: product_price_set no pisa
--     un precio que otra persona cambió mientras tanto.
--  No toca stock, costos, ofertas ni sucursales. El precio es global por
--  producto (como hoy).
-- =============================================================================

BEGIN;

DO $pre$
BEGIN
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'products'
         AND column_name IN ('id', 'sku', 'name', 'price', 'active', 'price_updated_at', 'is_weighted', 'created_at')) <> 8 THEN
    RAISE EXCEPTION 'La tabla products no tiene las columnas esperadas. Migración cancelada.';
  END IF;
END
$pre$;

-- -----------------------------------------------------------------------------
-- 1) Códigos equivalentes
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS products_sku_digits_norm_idx
  ON public.products ((ltrim(sku, '0')))
  WHERE sku ~ '^[0-9]+$';

-- Productos cuyo código es igual al buscado, o equivalente por ceros adelante
-- (solo si ambos son numéricos). No mira PLU de balanza ni nombres.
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
  LIMIT 20
$fn$;

-- -----------------------------------------------------------------------------
-- 2) Historial de precios (append-only, registrado por trigger)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.product_price_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  old_price numeric(12,2),
  new_price numeric(12,2) NOT NULL,
  source text NOT NULL,
  employee_id uuid REFERENCES public.employees(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS product_price_log_product_idx ON public.product_price_log (product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS product_price_log_created_idx ON public.product_price_log (created_at DESC);

CREATE OR REPLACE FUNCTION public.product_price_log_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  RAISE EXCEPTION 'El historial de precios no se puede modificar ni borrar';
END
$fn$;

CREATE OR REPLACE TRIGGER product_price_log_no_update
  BEFORE UPDATE OR DELETE ON public.product_price_log
  FOR EACH ROW
  WHEN (pg_trigger_depth() < 1)
  EXECUTE FUNCTION public.product_price_log_immutable();

-- Quién y desde dónde: lo informan las funciones de esta fase con set_config
-- (solo dentro de su transacción). Sin información: source = 'sin_detalle'.
CREATE OR REPLACE FUNCTION public.products_price_audit()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $fn$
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
$fn$;

CREATE OR REPLACE TRIGGER products_price_audit_trg
  AFTER INSERT OR UPDATE OF price ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.products_price_audit();

-- -----------------------------------------------------------------------------
-- 3) Alta rápida atómica
-- -----------------------------------------------------------------------------
-- status: 'created' | 'exists' (hay un equivalente activo) | 'exists_inactive'
--         (solo equivalentes inactivos) | 'conflict' (más de uno activo)
--         | 'already_created' (el mismo alta repetida: doble Enter / reintento)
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
$fn$;

-- -----------------------------------------------------------------------------
-- 4) Cambio de precio con control de concurrencia
-- -----------------------------------------------------------------------------
-- p_expected_updated_at: el price_updated_at que vio quien edita. Si otra
-- persona cambió el precio mientras tanto → 'conflict' (no se pisa).
-- status: 'updated' | 'unchanged' | 'conflict' | 'inactive' | 'not_found'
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
$fn$;

-- -----------------------------------------------------------------------------
-- Seguridad y permisos: solo el servidor (service_role)
-- -----------------------------------------------------------------------------
ALTER TABLE public.product_price_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.product_price_log FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.product_price_log TO service_role;
REVOKE ALL ON SEQUENCE public.product_price_log_id_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.product_price_log_id_seq TO service_role;

REVOKE ALL ON FUNCTION public.product_code_matches(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.product_quick_create(text, text, numeric, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.product_price_set(uuid, numeric, uuid, timestamptz, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.products_price_audit() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.product_price_log_immutable() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.product_code_matches(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.product_quick_create(text, text, numeric, uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.product_price_set(uuid, numeric, uuid, timestamptz, text) TO service_role;

COMMIT;
