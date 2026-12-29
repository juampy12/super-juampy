BEGIN;
CREATE VIEW public.pos_sales_business_day AS
SELECT s.id, coalesce(s.offline_sold_at, s.created_at) AS created_at,
       s.total, s.store_id, s.register_id, s.payment, s.status,
       coalesce(sh.business_date, (coalesce(s.offline_sold_at, s.created_at)
         AT TIME ZONE 'America/Argentina/Buenos_Aires')::date) AS business_date
FROM public.sales s
LEFT JOIN LATERAL public.sale_shift(s.register_id, coalesce(s.offline_sold_at, s.created_at)) sh ON true
WHERE s.status IN ('confirmed', 'anulada');
REVOKE ALL ON public.pos_sales_business_day FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.pos_sales_business_day TO service_role;
CREATE OR REPLACE FUNCTION public.fn_top_products_range(p_store uuid, p_from date, p_to date, p_limit integer DEFAULT 20)
 RETURNS TABLE(product_id uuid, name text, sku text, qty_sold numeric, total_amount numeric, stock numeric, last_sold_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH ventas AS (
    SELECT
      si.product_id,
      SUM(COALESCE(si.quantity, 0))        AS qty_sold,
      SUM(COALESCE(si.subtotal, si.unit_price * COALESCE(si.quantity, 0), 0)) AS total_amount,
      MAX(s.created_at)                    AS last_sold_at
    FROM sale_items si
    JOIN public.pos_sales_business_day s ON s.id = si.sale_id
    WHERE s.status = 'confirmed'
      AND s.store_id = p_store
      AND s.business_date
          BETWEEN p_from AND p_to
    GROUP BY si.product_id
  )
  SELECT
    v.product_id,
    p.name,
    p.sku,
    v.qty_sold,
    v.total_amount,
    COALESCE(ps.stock, 0) AS stock,
    v.last_sold_at
  FROM ventas v
  JOIN products p ON p.id = v.product_id
  LEFT JOIN product_stocks ps
    ON ps.product_id = v.product_id
   AND ps.store_id = p_store
  ORDER BY v.qty_sold DESC, v.product_id
  LIMIT p_limit;
$function$;
CREATE OR REPLACE FUNCTION public.fn_top_products_range_all(p_from date, p_to date, p_limit integer DEFAULT 20)
 RETURNS TABLE(product_id uuid, name text, sku text, qty_sold numeric, total_amount numeric, stock numeric, last_sold_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH ventas AS (
    SELECT
      si.product_id,
      SUM(COALESCE(si.quantity, 0)) AS qty_sold,
      SUM(COALESCE(si.subtotal, si.unit_price * COALESCE(si.quantity, 0), 0)) AS total_amount,
      MAX(s.created_at) AS last_sold_at
    FROM public.sale_items si
    JOIN public.pos_sales_business_day s ON s.id = si.sale_id
    WHERE s.status = 'confirmed'
      AND s.business_date
          BETWEEN p_from AND p_to
    GROUP BY si.product_id
  ),
  stock_all AS (
    SELECT product_id, SUM(COALESCE(stock, 0)) AS stock
    FROM public.product_stocks
    GROUP BY product_id
  )
  SELECT
    v.product_id,
    p.name,
    p.sku,
    v.qty_sold,
    v.total_amount,
    COALESCE(sa.stock, 0) AS stock,
    v.last_sold_at
  FROM ventas v
  JOIN public.products p ON p.id = v.product_id
  LEFT JOIN stock_all sa ON sa.product_id = v.product_id
  ORDER BY v.qty_sold DESC, v.product_id
  LIMIT p_limit;
$function$;
CREATE OR REPLACE FUNCTION public.margin_suggestions(p_date_from date, p_date_to date, p_store uuid DEFAULT NULL::uuid)
 RETURNS TABLE(product_id uuid, sku text, name text, price numeric, cost_net numeric, margin_pct numeric, sold_qty numeric, sold_revenue numeric, action text, suggested_pct numeric, reason text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
WITH items AS (
  SELECT si.product_id,
    SUM(COALESCE(si.quantity, 0))::numeric AS sold_qty,
    SUM(COALESCE(si.subtotal, si.unit_price * si.quantity, 0))::numeric AS sold_revenue
  FROM public.pos_sales_business_day s
  JOIN public.sale_items si ON si.sale_id = s.id
  WHERE s.status = 'confirmed'
    AND s.business_date BETWEEN p_date_from AND p_date_to
    AND (p_store IS NULL OR s.store_id = p_store)
  GROUP BY si.product_id
),
base AS (
  SELECT p.id AS product_id, p.sku, p.name,
    p.price::numeric AS price,
    p.cost_net::numeric AS cost_net,
    CASE
      WHEN p.price IS NULL OR p.price <= 0 THEN NULL
      WHEN p.cost_net IS NULL OR p.cost_net <= 0 THEN NULL
      ELSE ROUND((((p.price - p.cost_net) / p.price) * 100)::numeric, 2)
    END AS margin_pct,
    COALESCE(i.sold_qty, 0) AS sold_qty,
    COALESCE(i.sold_revenue, 0) AS sold_revenue
  FROM public.products p
  LEFT JOIN items i ON i.product_id = p.id
  WHERE p.active IS DISTINCT FROM false
),
scored AS (
  SELECT *, (sold_qty >= 10) AS high_rotation, (sold_qty <= 2) AS low_rotation,
    (margin_pct IS NOT NULL AND margin_pct < 18) AS low_margin,
    (margin_pct IS NOT NULL AND margin_pct > 25) AS high_margin
  FROM base
)
SELECT product_id, sku, name, price, cost_net, margin_pct, sold_qty,
  ROUND(sold_revenue::numeric, 2) AS sold_revenue,
  CASE WHEN high_rotation AND low_margin THEN 'SUBIR' WHEN low_rotation AND high_margin THEN 'BAJAR' ELSE 'OK' END AS action,
  CASE WHEN high_rotation AND low_margin THEN 4 WHEN low_rotation AND high_margin THEN -7 ELSE 0 END AS suggested_pct,
  CASE
    WHEN price IS NULL OR price <= 0 THEN 'Sin precio válido: no se recomienda.'
    WHEN cost_net IS NULL OR cost_net <= 0 THEN 'Sin costo válido: no se recomienda.'
    WHEN high_rotation AND low_margin THEN 'Alta rotación + margen bajo: conviene subir un poco sin perder ventas.'
    WHEN low_rotation AND high_margin THEN 'Baja rotación + margen alto: conviene bajar para rotar stock y recuperar capital.'
    ELSE 'Sin sugerencia clara por ahora.'
  END AS reason
FROM scored
WHERE price IS NOT NULL AND price > 0 AND cost_net IS NOT NULL AND cost_net > 0
  AND ((high_rotation AND low_margin) OR (low_rotation AND high_margin))
ORDER BY CASE WHEN high_rotation AND low_margin THEN 1 ELSE 2 END,
  ABS(CASE WHEN high_rotation AND low_margin THEN 4 WHEN low_rotation AND high_margin THEN -7 ELSE 0 END) DESC,
  sold_revenue DESC;
$function$;
CREATE OR REPLACE VIEW public.v_sales_products AS
SELECT (s.business_date::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires') AS date,
       p.id AS product_id, p.name AS product_name, sum(coalesce(si.quantity, 0)) AS units,
       sum(coalesce(si.subtotal, si.quantity * si.unit_price, 0)) AS revenue
FROM public.sale_items si JOIN public.pos_sales_business_day s ON s.id = si.sale_id
JOIN public.products p ON p.id = si.product_id
WHERE s.status = 'confirmed' GROUP BY 1, 2, 3;
COMMIT;
