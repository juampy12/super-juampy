-- Fase 2.2b — CHEQUEO SOLO LECTURA (antes de aplicar 2026-12-26_caja_ajustes_fase2_2b.sql)
-- No modifica nada. Cada fila dice OK o qué revisar.
SELECT 'fase 2.2 aplicada tal cual (4 funciones)' AS chequeo,
       CASE WHEN to_regprocedure('public.cash_shift_compute(uuid,timestamptz)') IS NULL THEN 'FALTA: aplicar primero la 2.2'
            WHEN md5(pg_get_functiondef('public.register_cash_diff(date,date,uuid)'::regprocedure)) = 'bc07e8e4946bbafe7eb45b48952f25d9' THEN 'YA APLICADA: seguir con la 3'
            WHEN md5(pg_get_functiondef('public.register_cash_diff(date,date,uuid)'::regprocedure)) = 'faa3c19afb01c4325abc8bd9be8eb126'
             AND md5(pg_get_functiondef('public.cash_movement_add(uuid,text,numeric,text,uuid,uuid)'::regprocedure)) = '7e6e115a50ecd8a6a1133b5c22b773d1'
             AND md5(pg_get_functiondef('public.cash_shift_close(uuid,uuid,numeric,numeric,numeric,numeric,text,boolean)'::regprocedure)) = '8a25da6b69a22cf7a85bd974b14b15c8'
             AND md5(pg_get_functiondef('public.cash_shift_compute(uuid,timestamptz)'::regprocedure)) = '1373ed05e01fc84e5d999a706886ca60' THEN 'OK'
            ELSE 'DISTINTA: la migración se va a negar a seguir' END AS resultado
UNION ALL
SELECT 'columna y tablas nuevas libres (sales.offline_sold_at, cash_risk_settings, cash_settings_log)',
       CASE WHEN NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='sales' AND column_name='offline_sold_at')
             AND to_regclass('public.cash_risk_settings') IS NULL AND to_regclass('public.cash_settings_log') IS NULL THEN 'OK (se crean)' ELSE 'YA EXISTEN' END
UNION ALL
SELECT 'turnos abiertos ahora (informativo)', (SELECT count(*)::text FROM public.cash_shifts WHERE status = 'open');
