-- Reversión de la fase 7A: vuelve a conectar los dos disparadores antiguos de stock,
-- con la definición exacta que tenían en producción. No modifica datos.
-- ATENCIÓN: con los disparadores conectados vuelven a fallar las ventas (ver informe de auditoría).
BEGIN;
DROP TRIGGER IF EXISTS trg_sm_sync_product_stocks_iud ON public.stock_movements;
DROP TRIGGER IF EXISTS trg_sm_sync_product_stocks_del ON public.stock_movements;
CREATE TRIGGER trg_sm_sync_product_stocks_del AFTER DELETE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION fn_update_product_stocks_from_movements();
CREATE TRIGGER trg_sm_sync_product_stocks_iud AFTER INSERT OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION fn_update_product_stocks_from_movements();
COMMENT ON FUNCTION public.fn_update_product_stocks_from_movements() IS NULL;
COMMIT;
