BEGIN;
CREATE OR REPLACE VIEW public.v_sales_daily AS
 SELECT date_trunc('day'::text, timezone('America/Argentina/Buenos_Aires'::text, created_at))::date AS date,
    store_id,
    count(*) AS tickets,
    sum(total) AS total
   FROM sales s
  WHERE status = 'confirmed'::text
  GROUP BY (date_trunc('day'::text, timezone('America/Argentina/Buenos_Aires'::text, created_at))::date), store_id;
COMMIT;
