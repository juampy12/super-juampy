BEGIN;
CREATE FUNCTION public.pos_catalog_page(p_store uuid, p_after uuid DEFAULT NULL)
RETURNS TABLE(id uuid, sku text, name text, price numeric, effective_price numeric,
  has_offer boolean, offer_type text, offer_value numeric, qty_buy integer,
  qty_pay integer, stock numeric, is_weighted boolean, active boolean, plu text)
LANGUAGE sql STABLE SET search_path TO 'public', 'pg_catalog'
AS $$
  SELECT p.id, p.sku, p.name, p.price,
    CASE o.type WHEN 'fixed_price' THEN round(o.value, 2)
      WHEN 'percent' THEN round(p.price * (1 - o.value / 100), 2) ELSE p.price END,
    o.id IS NOT NULL, o.type, o.value, o.qty_buy, o.qty_pay,
    coalesce(ps.stock, 0), p.is_weighted, p.active, p.plu
  FROM products p
  LEFT JOIN product_stocks ps ON ps.product_id = p.id AND ps.store_id = p_store
  LEFT JOIN LATERAL (
    SELECT offer.* FROM product_offers offer
    WHERE offer.product_id = p.id AND offer.is_active
      AND now() BETWEEN offer.starts_at AND offer.ends_at
      AND (offer.store_id IS NULL OR offer.store_id = p_store)
    ORDER BY (offer.store_id IS NOT NULL) DESC, offer.created_at DESC, offer.id
    LIMIT 1
  ) o ON true
  WHERE p.active AND (p_after IS NULL OR p.id > p_after)
  ORDER BY p.id LIMIT 500
$$;
REVOKE ALL ON FUNCTION public.pos_catalog_page(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_catalog_page(uuid, uuid) TO service_role;
COMMIT;
