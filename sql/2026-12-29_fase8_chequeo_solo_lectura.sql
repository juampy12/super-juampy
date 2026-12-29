BEGIN READ ONLY;

SELECT current_setting('server_version') AS postgres,
       to_regprocedure('public.pos_confirm_sale(uuid,uuid,jsonb,numeric,jsonb,text,boolean,timestamptz,numeric,text[],text,numeric)') AS confirmacion,
       to_regprocedure('public.sale_shift(uuid,timestamptz)') AS asignacion_turno,
       to_regclass('public.v_sales_daily') AS resumen;

SELECT trigger_name, event_manipulation, action_statement
FROM information_schema.triggers
WHERE event_object_schema = 'public' AND event_object_table = 'sale_items'
ORDER BY trigger_name, event_manipulation;

SELECT count(*) AS ventas_confirmadas,
       count(*) FILTER (WHERE abs(s.total - coalesce(items.total, 0)) > 0) AS ventas_con_diferencia
FROM public.sales s
LEFT JOIN LATERAL (
  SELECT sum(i.subtotal) AS total FROM public.sale_items i WHERE i.sale_id = s.id
) items ON true
WHERE s.status = 'confirmed';

SELECT conname, pg_get_constraintdef(oid) AS definicion
FROM pg_constraint
WHERE conrelid = 'public.stock_movements'::regclass
  AND confrelid = 'public.products'::regclass
ORDER BY conname;

COMMIT;
