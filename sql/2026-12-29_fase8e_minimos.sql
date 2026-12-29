BEGIN;
CREATE FUNCTION public.pos_stock_minimums(p_store uuid, p_query text DEFAULT NULL)
RETURNS TABLE(id uuid, sku text, name text, price numeric, stock numeric, min_stock numeric, missing numeric)
LANGUAGE sql STABLE SET search_path TO 'public', 'pg_catalog'
AS $$
  SELECT p.id, p.sku, p.name, p.price, coalesce(ps.stock, 0), m.min_stock,
         greatest(m.min_stock - coalesce(ps.stock, 0), 0)
  FROM product_min_stock m
  JOIN stores s ON s.id = m.store_id AND s.active
  JOIN products p ON p.id = m.product_id AND p.active
  LEFT JOIN product_stocks ps ON ps.product_id = p.id AND ps.store_id = m.store_id
  WHERE m.store_id = p_store
    AND (p_query IS NULL OR strpos(lower(p.name), lower(p_query)) > 0
         OR strpos(lower(p.sku), lower(p_query)) > 0)
$$;
REVOKE ALL ON FUNCTION public.pos_stock_minimums(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_stock_minimums(uuid, text) TO service_role;
COMMIT;
