BEGIN;
CREATE OR REPLACE VIEW public.v_sales_daily AS
SELECT coalesce(shift.business_date, (coalesce(s.offline_sold_at, s.created_at)
        AT TIME ZONE 'America/Argentina/Buenos_Aires')::date) AS date,
       s.store_id, count(*) AS tickets, sum(s.total) AS total
FROM public.sales s
LEFT JOIN LATERAL public.sale_shift(s.register_id, coalesce(s.offline_sold_at, s.created_at)) shift ON true
WHERE s.status = 'confirmed'
GROUP BY 1, 2;
COMMIT;
