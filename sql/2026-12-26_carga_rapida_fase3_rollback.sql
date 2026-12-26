-- =============================================================================
-- Reversión de la fase 3 (catálogo y carga rápida)
-- BORRADOR. NO APLICADO EN PRODUCCIÓN.
-- Conserva los datos: NO borra product_price_log (historial de precios) ni
-- toca productos. Quita el registro automático de precios, las funciones de
-- carga rápida y el índice de códigos equivalentes.
-- La app de la fase 3 usa estas funciones: revertir también el código.
-- Para borrar el historial: sql/2026-12-26_carga_rapida_fase3_limpieza_opcional.sql
-- =============================================================================
BEGIN;
DO $pre$
BEGIN
  IF to_regprocedure('public.product_code_matches(text)') IS NULL THEN
    RAISE EXCEPTION 'La fase 3 no está aplicada. Reversión cancelada.';
  END IF;
END
$pre$;
DROP TRIGGER IF EXISTS products_price_audit_trg ON public.products;
DROP FUNCTION IF EXISTS public.products_price_audit();
DROP FUNCTION IF EXISTS public.product_quick_create(text, text, numeric, uuid, boolean);
DROP FUNCTION IF EXISTS public.product_price_set(uuid, numeric, uuid, timestamptz, text);
DROP FUNCTION IF EXISTS public.product_code_matches(text);
DROP INDEX IF EXISTS public.products_sku_digits_norm_idx;
COMMIT;
