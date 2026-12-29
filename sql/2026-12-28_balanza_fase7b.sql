-- =============================================================================
-- Fase 7B — PLU de balanza único entre productos activos
-- Reversión: 2026-12-28_balanza_fase7b_rollback.sql
-- Qué hace: impide que dos productos ACTIVOS tengan el mismo PLU (la caja no
-- sabría cuál cobrar). La app ya lo valida; el índice cubre dos altas
-- simultáneas. No modifica datos. Se cancela sola si ya hay PLU repetidos.
-- =============================================================================
BEGIN;
DO $pre$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM (
    SELECT plu FROM public.products WHERE active AND plu IS NOT NULL GROUP BY plu HAVING count(*) > 1
  ) d;
  IF n > 0 THEN
    RAISE EXCEPTION 'Hay % PLU repetidos entre productos activos: corregirlos en Catálogo antes de aplicar.', n;
  END IF;
END
$pre$;
CREATE UNIQUE INDEX IF NOT EXISTS products_plu_activo_unico ON public.products (plu) WHERE active AND plu IS NOT NULL;
COMMIT;
