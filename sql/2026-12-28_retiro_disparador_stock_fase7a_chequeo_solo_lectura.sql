-- Fase 7A — CHEQUEO SOLO LECTURA (antes y después). No modifica nada.
SELECT 'fase 4.1 aplicada' AS chequeo,
       CASE WHEN to_regprocedure('public.pos_confirm_sale(uuid,uuid,jsonb,numeric,jsonb,text,boolean,timestamptz,numeric,text[],text,numeric)') IS NOT NULL THEN 'OK' ELSE 'FALTA' END AS resultado
UNION ALL
SELECT 'función del disparador es la versión conocida',
       CASE WHEN md5(pg_get_functiondef('public.fn_update_product_stocks_from_movements()'::regprocedure)) = '26aa7b7255573632fb6dd3c2d850a6ff' THEN 'OK' ELSE 'DISTINTA' END
UNION ALL
SELECT 'disparadores antiguos conectados (antes: 2 / después: 0)',
       (SELECT count(*)::text FROM pg_trigger WHERE tgname IN ('trg_sm_sync_product_stocks_iud','trg_sm_sync_product_stocks_del'))
UNION ALL
SELECT 'otros disparadores que tocan stock (informativo)',
       coalesce((SELECT string_agg(c.relname||'.'||t.tgname, ', ') FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
                  WHERE NOT t.tgisinternal AND c.relname IN ('product_stocks','stock_movements','sales','sale_items')
                    AND t.tgname NOT IN ('trg_sm_sync_product_stocks_iud','trg_sm_sync_product_stocks_del')), '(ninguno)')
UNION ALL
SELECT 'filas de stock activas donde la primera venta fallaría con el disparador (informativo)',
       (SELECT count(*)::text FROM public.product_stocks ps JOIN public.stores s ON s.id=ps.store_id AND s.active
         WHERE (SELECT coalesce(sum(qty_delta),0) FROM public.stock_movements m WHERE m.product_id=ps.product_id AND m.store_id=ps.store_id AND m.reason<>'sale') <= 0);
