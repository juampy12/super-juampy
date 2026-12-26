-- =============================================================================
-- Limpieza OPCIONAL después de la reversión de la fase 3.
-- BORRADOR. NO APLICADO EN PRODUCCIÓN. Se NIEGA si el historial tiene datos.
-- =============================================================================
BEGIN;
DO $pre$
BEGIN
  IF to_regprocedure('public.product_code_matches(text)') IS NOT NULL THEN
    RAISE EXCEPTION 'Primero correr la reversión de la fase 3. Limpieza cancelada.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.product_price_log) THEN
    RAISE EXCEPTION 'El historial de precios tiene datos. Exportarlo antes. Limpieza cancelada.';
  END IF;
END
$pre$;
DROP TABLE public.product_price_log;
DROP FUNCTION IF EXISTS public.product_price_log_immutable();
COMMIT;
