-- Fase 2.1 — CHEQUEO SOLO LECTURA (antes de aplicar 2026-12-21_register_cash_diff_fase2_1.sql)
-- No modifica nada. Cada fila dice OK o qué revisar.
SELECT 'register_cash_diff es la versión de producción revisada' AS chequeo,
       CASE WHEN to_regprocedure('public.register_cash_diff(date,date,uuid)') IS NULL THEN 'FALTA: la función no existe'
            WHEN md5(pg_get_functiondef('public.register_cash_diff(date,date,uuid)'::regprocedure)) = 'e573b3399f81df8b9030cd4f52b66819' THEN 'OK'
            WHEN md5(pg_get_functiondef('public.register_cash_diff(date,date,uuid)'::regprocedure)) = '0d8fd4f9983bf8689458bdee6c32706c' THEN 'YA APLICADA: seguir con la 2.2'
            ELSE 'DISTINTA: la migración se va a negar a seguir' END AS resultado
UNION ALL
SELECT 'funciones nuevas libres (closure_num, closure_payment_amounts)',
       CASE WHEN to_regprocedure('public.closure_num(jsonb)') IS NULL AND to_regprocedure('public.closure_payment_amounts(jsonb,numeric)') IS NULL THEN 'OK (se crean)' ELSE 'YA EXISTEN' END
UNION ALL
SELECT 'cierres guardados (informativo)', (SELECT count(*)::text FROM public.cash_closures);
