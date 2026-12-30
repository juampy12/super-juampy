-- Fase 8.1 — Cerrar la ventana de mantenimiento: REACTIVAR exactamente las 4 cajas bloqueadas.
-- Correr SOLO si el chequeo posterior y la prueba de importes dieron OK (o después de una reversión completa).
BEGIN;
DO $r$
DECLARE
  v_ids uuid[] := ARRAY[
    '13ea8738-5817-41a6-8342-1a75cae26021', -- Alberdi · Caja 1
    '88386b5c-7d8d-45c7-914f-09ae5a9a70a3', -- Alberdi · Caja 2
    '9b04da0a-3fc7-43c7-b210-4ddf5b3c7ac9', -- Av. San Martín · Caja 1
    '3db0f3ee-9d7c-4cad-ab03-661b798209be'  -- Av. San Martín · Caja 2
  ]::uuid[];
  v_n int;
BEGIN
  IF EXISTS (SELECT 1 FROM public.registers WHERE active) THEN RAISE EXCEPTION 'REAPERTURA: FALLA — ya hay cajas activas (¿el bloqueo no se hizo?)'; END IF;
  UPDATE public.registers SET active = true WHERE id = ANY(v_ids);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 4 THEN RAISE EXCEPTION 'REAPERTURA: FALLA — se reactivaron % cajas, se esperaban 4', v_n; END IF;
  RAISE NOTICE 'REAPERTURA: OK — 4 cajas activas (Tacuarí sigue inactiva)';
END
$r$;
COMMIT;
SELECT 'cajas activas después de reabrir' AS control, count(*) AS cantidad FROM public.registers WHERE active;
