-- =============================================================================
-- Limpieza OPCIONAL después de la reversión de la fase 2.2b.
-- BORRADOR. NO APLICADO EN PRODUCCIÓN. Se NIEGA a correr si hay datos propios
-- de la 2.2b (umbrales cambiados, historial o ventas offline con hora real).
-- =============================================================================
BEGIN;
DO $pre$
BEGIN
  IF to_regprocedure('public.sale_shift(uuid,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'Primero correr la reversión de la fase 2.2b. Limpieza cancelada.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.cash_settings_log)
     OR EXISTS (SELECT 1 FROM public.cash_risk_settings WHERE store_id IS NOT NULL OR updated_by IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.sales WHERE offline_sold_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Hay umbrales configurados, historial o ventas offline con hora real. Exportarlos antes. Limpieza cancelada.';
  END IF;
END
$pre$;
DROP TABLE public.cash_settings_log;
DROP TABLE public.cash_risk_settings;
ALTER TABLE public.sales DROP CONSTRAINT IF EXISTS sales_offline_sold_at_chk, DROP COLUMN offline_sold_at;
COMMIT;
