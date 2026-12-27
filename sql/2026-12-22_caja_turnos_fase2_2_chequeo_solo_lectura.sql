-- Fase 2.2 — CHEQUEO SOLO LECTURA (antes de aplicar 2026-12-22_caja_turnos_fase2_2.sql)
-- No modifica nada. Cada fila dice OK o qué revisar.
SELECT 'fase 2.1 aplicada (register_cash_diff de la 2.1 y closure_payment_amounts)' AS chequeo,
       CASE WHEN to_regprocedure('public.closure_payment_amounts(jsonb,numeric)') IS NULL THEN 'FALTA: aplicar primero la 2.1'
            WHEN md5(pg_get_functiondef('public.register_cash_diff(date,date,uuid)'::regprocedure)) = '0d8fd4f9983bf8689458bdee6c32706c' THEN 'OK'
            WHEN md5(pg_get_functiondef('public.register_cash_diff(date,date,uuid)'::regprocedure)) = 'faa3c19afb01c4325abc8bd9be8eb126' THEN 'YA APLICADA: seguir con la 2.2b'
            ELSE 'DISTINTA: la migración se va a negar a seguir' END AS resultado
UNION ALL
SELECT 'tablas nuevas libres (cash_movements, cash_shift_events)',
       CASE WHEN to_regclass('public.cash_movements') IS NULL AND to_regclass('public.cash_shift_events') IS NULL THEN 'OK (se crean)' ELSE 'YA EXISTEN' END
UNION ALL
SELECT 'turnos con fondo negativo (la regla nueva los prohíbe)',
       CASE WHEN (SELECT count(*) FROM public.cash_shifts WHERE coalesce(opening_cash, 0) < 0) = 0 THEN 'OK' ELSE 'REVISAR: ' || (SELECT count(*) FROM public.cash_shifts WHERE coalesce(opening_cash, 0) < 0) || ' turnos' END
UNION ALL
SELECT 'turnos con estado distinto de open/closed',
       CASE WHEN (SELECT count(*) FROM public.cash_shifts WHERE status IS NOT NULL AND status NOT IN ('open','closed')) = 0 THEN 'OK' ELSE 'REVISAR' END
UNION ALL
SELECT 'turnos abiertos ahora (informativo: conviene cerrarlos antes de publicar)', (SELECT count(*)::text FROM public.cash_shifts WHERE status = 'open');
