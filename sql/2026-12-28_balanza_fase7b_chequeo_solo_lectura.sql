-- Fase 7B — CHEQUEO SOLO LECTURA. No modifica nada.
SELECT 'PLU repetidos entre productos activos (debe ser 0)' AS chequeo,
       (SELECT count(*)::text FROM (SELECT plu FROM public.products WHERE active AND plu IS NOT NULL GROUP BY plu HAVING count(*) > 1) d) AS resultado
UNION ALL SELECT 'productos activos pesables / con PLU (informativo)',
       (SELECT count(*) FILTER (WHERE is_weighted) || ' / ' || count(*) FILTER (WHERE plu IS NOT NULL) FROM public.products WHERE active)
UNION ALL SELECT 'índice de PLU único (antes: no / después: sí)',
       CASE WHEN to_regclass('public.products_plu_activo_unico') IS NULL THEN 'no' ELSE 'sí' END;
