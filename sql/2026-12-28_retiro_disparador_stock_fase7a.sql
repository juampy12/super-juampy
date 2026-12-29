-- =============================================================================
-- Fase 7A — Retiro del disparador antiguo de stock
-- Requiere: fases 2.1 a 4.1 aplicadas. Reversión: 2026-12-28_retiro_disparador_stock_fase7a_rollback.sql
--
-- Qué hace: elimina los dos disparadores de stock_movements que recalculaban
-- product_stocks en cada movimiento 'sale' (trg_sm_sync_product_stocks_iud y
-- trg_sm_sync_product_stocks_del). Su fórmula usa solo qty_delta, vacío en la
-- carga inicial de stock, y "olvida" las ventas anteriores al último movimiento
-- que no sea venta: rechazaba casi todas las ventas (stock < 0) e inflaba el
-- stock después de anulaciones, faltantes o ajustes.
--
-- Todas las operaciones de la app actualizan product_stocks por sí mismas, en la
-- misma transacción que su movimiento: pos_confirm_sale (ventas y ventas
-- offline), void_sale_atomic (anulaciones), stock_adjust_apply (Inventario) y
-- /api/products/create (stock inicial). La función del disparador NO se borra
-- (queda para la reversión). No modifica ningún dato.
-- =============================================================================

BEGIN;

DO $pre$
BEGIN
  IF to_regprocedure('public.pos_confirm_sale(uuid,uuid,jsonb,numeric,jsonb,text,boolean,timestamptz,numeric,text[],text,numeric)') IS NULL THEN
    RAISE EXCEPTION 'Falta la fase 4.1 (pos_confirm_sale de 12 argumentos). Migración cancelada.';
  END IF;
  IF to_regprocedure('public.fn_update_product_stocks_from_movements()') IS NOT NULL
     AND md5(pg_get_functiondef('public.fn_update_product_stocks_from_movements()'::regprocedure)) <> '26aa7b7255573632fb6dd3c2d850a6ff' THEN
    RAISE EXCEPTION 'fn_update_product_stocks_from_movements no es la versión conocida. Revisar antes de seguir.';
  END IF;
END
$pre$;

DROP TRIGGER IF EXISTS trg_sm_sync_product_stocks_iud ON public.stock_movements;
DROP TRIGGER IF EXISTS trg_sm_sync_product_stocks_del ON public.stock_movements;

COMMENT ON FUNCTION public.fn_update_product_stocks_from_movements() IS
  'RETIRADA en la fase 7A (2026-12-28): ya no está conectada a stock_movements. Se conserva solo para la reversión.';

COMMIT;
