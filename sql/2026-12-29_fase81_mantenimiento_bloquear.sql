-- Fase 8.1 — Abrir la ventana de mantenimiento: BLOQUEAR las 4 cajas activas.
-- Usa el control que ya existe (fase 7B): una caja inactiva no puede ingresar ni vender, y la API
-- rechaza en el acto cualquier venta de esa caja. Tacuarí (ya inactiva) no se toca.
-- Correr DESPUÉS de comprobar que el panel «Ventas pendientes» de cada caja está en 0.
-- Si algo no coincide, la transacción se cancela entera y no cambia nada.
BEGIN;
DO $b$
DECLARE
  v_ids uuid[] := ARRAY[
    '13ea8738-5817-41a6-8342-1a75cae26021', -- Alberdi · Caja 1
    '88386b5c-7d8d-45c7-914f-09ae5a9a70a3', -- Alberdi · Caja 2
    '9b04da0a-3fc7-43c7-b210-4ddf5b3c7ac9', -- Av. San Martín · Caja 1
    '3db0f3ee-9d7c-4cad-ab03-661b798209be'  -- Av. San Martín · Caja 2
  ]::uuid[];
  v_activas int; v_otras int; v_bloqueadas int;
BEGIN
  SELECT count(*) INTO v_activas FROM public.registers WHERE id = ANY(v_ids) AND active;
  SELECT count(*) INTO v_otras FROM public.registers WHERE NOT (id = ANY(v_ids)) AND active;
  IF v_activas <> 4 THEN RAISE EXCEPTION 'BLOQUEO: FALLA — se esperaban 4 cajas activas de la lista y hay %', v_activas; END IF;
  IF v_otras <> 0 THEN RAISE EXCEPTION 'BLOQUEO: FALLA — hay % cajas activas fuera de la lista', v_otras; END IF;
  UPDATE public.registers SET active = false WHERE id = ANY(v_ids);
  GET DIAGNOSTICS v_bloqueadas = ROW_COUNT;
  IF v_bloqueadas <> 4 OR EXISTS (SELECT 1 FROM public.registers WHERE active) THEN
    RAISE EXCEPTION 'BLOQUEO: FALLA — quedaron cajas activas';
  END IF;
  RAISE NOTICE 'BLOQUEO: OK — 4 cajas bloqueadas; ninguna caja activa';
END
$b$;
COMMIT;
SELECT 'cajas activas después del bloqueo' AS control, count(*) AS cantidad FROM public.registers WHERE active;
