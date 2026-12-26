-- =============================================================================
-- Fase 4 — LIMPIEZA OPCIONAL (después de la reversión)
-- =============================================================================
-- Borra las columnas que agregó la fase 4, SOLO si la fase 4 ya se revirtió y
-- no tienen datos. Si alguna tiene datos, no borra nada.
-- =============================================================================

BEGIN;

DO $chk$
BEGIN
  IF to_regprocedure('public.pos_confirm_sale(uuid,uuid,jsonb,numeric,jsonb,text,boolean,timestamptz,numeric,text[])') IS NOT NULL THEN
    RAISE EXCEPTION 'Limpieza cancelada: primero hay que revertir la fase 4';
  END IF;
  IF EXISTS (SELECT 1 FROM public.sales WHERE declared_sold_at IS NOT NULL OR offline_review IS NOT NULL OR client_total IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.sale_items WHERE stock_deducted IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.product_price_log WHERE product_id IS NULL) THEN
    RAISE EXCEPTION 'Limpieza cancelada: las columnas de la fase 4 tienen datos (ventas offline, stock descontado o historial de productos borrados)';
  END IF;
END
$chk$;

ALTER TABLE public.sales DROP CONSTRAINT IF EXISTS sales_offline_review_chk;
ALTER TABLE public.sales DROP CONSTRAINT IF EXISTS sales_declared_sold_at_chk;
ALTER TABLE public.sales DROP COLUMN IF EXISTS declared_sold_at;
ALTER TABLE public.sales DROP COLUMN IF EXISTS client_total;
ALTER TABLE public.sales DROP COLUMN IF EXISTS offline_review;
ALTER TABLE public.sales DROP COLUMN IF EXISTS offline_review_reasons;
ALTER TABLE public.sales DROP COLUMN IF EXISTS offline_reviewed_by;
ALTER TABLE public.sales DROP COLUMN IF EXISTS offline_reviewed_at;
ALTER TABLE public.sales DROP COLUMN IF EXISTS offline_review_note;
ALTER TABLE public.sale_items DROP COLUMN IF EXISTS stock_deducted;
ALTER TABLE public.product_price_log DROP COLUMN IF EXISTS product_sku;
ALTER TABLE public.product_price_log DROP COLUMN IF EXISTS product_name;

COMMIT;
