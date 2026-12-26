-- =============================================================================
-- Fase 4.1 — LIMPIEZA OPCIONAL (después de la reversión)
-- =============================================================================
-- Borra las columnas y la tabla de la fase 4.1 SOLO si ya se revirtió y no
-- tienen datos. Si alguna tiene datos, no borra nada.
-- =============================================================================

BEGIN;

DO $chk$
BEGIN
  IF to_regprocedure('public.pos_confirm_sale(uuid,uuid,jsonb,numeric,jsonb,text,boolean,timestamptz,numeric,text[],text,numeric)') IS NOT NULL THEN
    RAISE EXCEPTION 'Limpieza cancelada: primero hay que revertir la fase 4.1';
  END IF;
  IF EXISTS (SELECT 1 FROM public.sales WHERE request_hash IS NOT NULL OR reference_total IS NOT NULL OR price_difference IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.sale_items WHERE reference_unit_price IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.cash_closure_adjustments) THEN
    RAISE EXCEPTION 'Limpieza cancelada: hay datos de la fase 4.1 (huellas, referencias de precio o ajustes posteriores al cierre)';
  END IF;
END
$chk$;

DROP TABLE IF EXISTS public.cash_closure_adjustments;
DROP FUNCTION IF EXISTS public.cash_closure_adjustments_immutable();
ALTER TABLE public.sales DROP COLUMN IF EXISTS request_hash;
ALTER TABLE public.sales DROP COLUMN IF EXISTS reference_total;
ALTER TABLE public.sales DROP COLUMN IF EXISTS price_difference;
ALTER TABLE public.sale_items DROP COLUMN IF EXISTS reference_unit_price;

COMMIT;
