-- =============================================================================
-- Fase 4.1 — CHEQUEO SOLO LECTURA (antes de aplicar la migración)
-- =============================================================================
-- No modifica nada: solo SELECT. Se corre en el editor SQL de Supabase ANTES
-- de 2026-12-26_integridad_fase4_1.sql. Cada fila dice OK o qué falta.
-- =============================================================================

WITH f AS (
  SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args, md5(pg_get_functiondef(p.oid)) AS h
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
)
SELECT 'fase 4 aplicada (pos_confirm_sale de 10 argumentos)' AS chequeo,
       CASE WHEN EXISTS (SELECT 1 FROM f WHERE proname = 'pos_confirm_sale' AND args LIKE '%p_review_reasons text[]' ) THEN 'OK' ELSE 'FALTA: aplicar primero la fase 4' END AS resultado
UNION ALL
SELECT 'fase 4.1 todavía no aplicada',
       CASE WHEN EXISTS (SELECT 1 FROM f WHERE proname = 'pos_confirm_sale' AND args LIKE '%p_reference_total numeric') THEN 'YA APLICADA (la migración se puede reaplicar sin problema)' ELSE 'OK' END
UNION ALL
SELECT 'funciones de la fase 4 sin cambios manuales (' || x.proname || ')',
       CASE WHEN EXISTS (SELECT 1 FROM f WHERE f.proname = x.proname AND f.h = x.h) THEN 'OK'
            ELSE 'DISTINTA: alguien la cambió después de la fase 4 — revisar antes de seguir' END
FROM (VALUES
  ('pos_confirm_sale', '8856a057c045ef2b7dfd0754857b8eff'),
  ('sale_offline_reconcile', '33d2d8a0750a417da9b028615fe9ee06'),
  ('sales_offline_review_guard', 'cb40448aa768a47dcc4f5021482d54a0'),
  ('register_cash_diff', '3b3c308738446adbd1ca9233f1ff68e3'),
  ('stock_adjust_apply', 'd53c28049ed7366fbf199d4bde42fea5')
) AS x(proname, h)
UNION ALL
SELECT 'ventas offline pendientes de conciliar (informativo)',
       (SELECT count(*)::text FROM public.sales WHERE offline_review = 'pendiente')
UNION ALL
SELECT 'ventas de turnos ya cerrados sin conciliar (informativo: siguen como están, la fase 4.1 no las mueve)',
       (SELECT count(*)::text FROM public.sales WHERE offline_review = 'pendiente' AND offline_review_reasons && ARRAY['turno_cerrado','dia_cerrado'])
UNION ALL
SELECT 'columnas nuevas libres (request_hash, reference_total, price_difference)',
       CASE WHEN (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='sales' AND column_name IN ('request_hash','reference_total','price_difference')) = 0 THEN 'OK (se crean)' ELSE 'YA EXISTEN' END;
