-- =============================================================================
-- Limpieza OPCIONAL después de la reversión de la fase 2.2.
-- BORRADOR. NO APLICADO EN PRODUCCIÓN. Solo si se decide abandonar el circuito.
-- Se NIEGA a correr si quedan datos del circuito nuevo (exportarlos antes).
-- =============================================================================
BEGIN;
DO $pre$
BEGIN
  IF to_regprocedure('public.cash_shift_close(uuid,uuid,numeric,numeric,numeric,numeric,text,boolean)') IS NOT NULL THEN
    RAISE EXCEPTION 'Primero correr la reversión de la fase 2.2. Limpieza cancelada.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.cash_movements) OR EXISTS (SELECT 1 FROM public.cash_shift_events)
     OR EXISTS (SELECT 1 FROM public.cash_shifts WHERE opened_by IS NOT NULL) THEN
    RAISE EXCEPTION 'Hay turnos, movimientos o auditoría del circuito nuevo. Exportarlos antes. Limpieza cancelada.';
  END IF;
END
$pre$;
DROP TABLE public.cash_shift_events;
DROP TABLE public.cash_movements;
DROP FUNCTION public.cash_shift_events_immutable();
DROP INDEX IF EXISTS public.cash_shifts_register_opened_idx;
DROP INDEX IF EXISTS public.cash_shifts_business_date_idx;
DROP INDEX IF EXISTS public.sales_register_created_idx;
ALTER TABLE public.cash_shifts
  DROP CONSTRAINT IF EXISTS cash_shifts_amounts_chk,
  DROP CONSTRAINT IF EXISTS cash_shifts_status_chk,
  DROP CONSTRAINT IF EXISTS cash_shifts_kind_chk,
  DROP CONSTRAINT IF EXISTS cash_shifts_review_chk,
  DROP COLUMN store_id, DROP COLUMN opened_by, DROP COLUMN closed_by, DROP COLUMN previous_shift_id,
  DROP COLUMN business_date, DROP COLUMN handover_expected, DROP COLUMN counted_cash, DROP COLUMN counted_at,
  DROP COLUMN sales_count, DROP COLUMN sales_total, DROP COLUMN cash_sales_net, DROP COLUMN cash_in_total,
  DROP COLUMN cash_out_total, DROP COLUMN expected_cash, DROP COLUMN cash_diff, DROP COLUMN system_debit,
  DROP COLUMN system_credit, DROP COLUMN system_mp, DROP COLUMN system_cuenta_corriente,
  DROP COLUMN declared_debit, DROP COLUMN declared_credit, DROP COLUMN declared_mp,
  DROP COLUMN reconciled_by, DROP COLUMN reconciled_at, DROP COLUMN close_kind, DROP COLUMN close_note,
  DROP COLUMN review_status, DROP COLUMN review_note, DROP COLUMN reviewed_by, DROP COLUMN reviewed_at;
COMMIT;
