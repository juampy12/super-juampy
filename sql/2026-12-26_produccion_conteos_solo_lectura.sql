-- =============================================================================
-- Fase 6A — CONTEOS DE CONTROL. SOLO LECTURA: no modifica nada.
-- =============================================================================
-- Se corre tres veces y se guardan los resultados:
--   1) en producción, justo antes del respaldo;
--   2) en la copia restaurada del respaldo (tiene que dar IGUAL que 1);
--   3) en producción, después de las migraciones (tiene que dar IGUAL que 1:
--      las migraciones no cambian datos existentes).
-- Si alguna cifra no coincide, no se sigue.
-- =============================================================================
SELECT 'ventas' AS tabla, count(*)::text AS filas, coalesce(sum(total), 0)::text AS control FROM public.sales
UNION ALL SELECT 'ventas confirmadas', count(*)::text, coalesce(sum(total), 0)::text FROM public.sales WHERE status = 'confirmed'
UNION ALL SELECT 'renglones de venta', count(*)::text, coalesce(sum(subtotal), 0)::text FROM public.sale_items
UNION ALL SELECT 'productos', count(*)::text, coalesce(sum(price), 0)::text FROM public.products
UNION ALL SELECT 'stock por sucursal', count(*)::text, coalesce(sum(stock), 0)::text FROM public.product_stocks
UNION ALL SELECT 'movimientos de stock', count(*)::text, coalesce(sum(coalesce(delta, qty_delta, 0)), 0)::text FROM public.stock_movements
UNION ALL SELECT 'ofertas', count(*)::text, '' FROM public.product_offers
UNION ALL SELECT 'turnos de caja', count(*)::text, coalesce(sum(opening_cash), 0)::text FROM public.cash_shifts
UNION ALL SELECT 'cierres', count(*)::text, coalesce(sum(total_sales), 0)::text FROM public.cash_closures
UNION ALL SELECT 'empleados', count(*)::text, count(*) FILTER (WHERE is_active)::text FROM public.employees
UNION ALL SELECT 'sucursales', count(*)::text, count(*) FILTER (WHERE active)::text FROM public.stores
UNION ALL SELECT 'cajas', count(*)::text, '' FROM public.registers
UNION ALL SELECT 'última venta', '', coalesce(max(created_at)::text, '') FROM public.sales;
