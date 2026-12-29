-- =============================================================================
-- Prueba permanente de integridad de stock y ventas (Fase 7A).
-- Correr SIEMPRE contra una COPIA FIEL de producción (mismos disparadores,
-- restricciones y funciones), nunca contra producción:
--   psql -v ON_ERROR_STOP=1 -d <copia> -f tests/db/integridad_stock_ventas.sql
-- Todo ocurre dentro de una transacción que se deshace al final: no deja datos.
-- Si algo falla, termina con ERROR y el nombre del caso. Si pasa, la última
-- línea es "INTEGRIDAD STOCK Y VENTAS: OK".
--
-- Por qué existe: un disparador antiguo de stock_movements (ya retirado)
-- rechazaba casi todas las ventas con los datos reales y la regresión no lo
-- vio porque corría sobre una base sin ese disparador. Estos casos reproducen
-- la forma de los datos de producción (carga inicial con delta y sin qty_delta).
-- =============================================================================
\set ON_ERROR_STOP on
BEGIN;

CREATE TEMP TABLE t_ctx (k text PRIMARY KEY, v uuid) ON COMMIT DROP;

DO $setup$
DECLARE
  v_store uuid := gen_random_uuid();
  v_reg uuid := gen_random_uuid();
  v_reg2 uuid := gen_random_uuid();
  v_prod uuid := gen_random_uuid();
  v_sup uuid;
BEGIN
  INSERT INTO stores (id, name, active) VALUES (v_store, 'PRUEBA integridad', true);
  INSERT INTO registers (id, store_id, name, active) VALUES (v_reg, v_store, 'PRUEBA caja 1', true), (v_reg2, v_store, 'PRUEBA caja 2', true);
  SELECT create_employee_with_pin('PRUEBA supervisor', 'ZZ900', '918273', 'supervisor', NULL, NULL) INTO v_sup;
  IF v_sup IS NULL THEN SELECT id INTO v_sup FROM employees WHERE code = 'ZZ900'; END IF;
  INSERT INTO products (id, sku, name, price, cost_net, vat_rate, markup_rate, is_weighted, active)
  VALUES (v_prod, '7799990000016', 'PRUEBA producto con stock', 1000, 600, 0, 0.4, false, true);
  -- Forma real de la carga inicial de producción: product_stocks = 100 y un
  -- movimiento con delta = 100 y qty_delta VACÍO.
  INSERT INTO product_stocks (product_id, store_id, stock) VALUES (v_prod, v_store, 100);
  INSERT INTO stock_movements (store_id, product_id, qty, delta, reason, created_at)
  VALUES (v_store, v_prod, 100, 100, 'initial_load_100', now() - interval '30 days');
  INSERT INTO t_ctx VALUES ('store', v_store), ('reg', v_reg), ('reg2', v_reg2), ('prod', v_prod), ('sup', v_sup);
END
$setup$;

CREATE TEMP TABLE t_res (n serial, caso text, ok boolean, detalle text) ON COMMIT DROP;

CREATE FUNCTION pg_temp.ctx(k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM t_ctx WHERE t_ctx.k = $1 $$;
CREATE FUNCTION pg_temp.stock(p uuid) RETURNS numeric LANGUAGE sql AS $$ SELECT stock FROM product_stocks WHERE product_id = p AND store_id = pg_temp.ctx('store') $$;
CREATE FUNCTION pg_temp.vender(p uuid, q numeric, precio numeric, clave text, caja text DEFAULT 'reg') RETURNS uuid LANGUAGE sql AS $$
  SELECT sale_id FROM pos_confirm_sale(pg_temp.ctx('store'), pg_temp.ctx(caja),
    jsonb_build_array(jsonb_build_object('product_id', p, 'quantity', q, 'unit_price', precio)),
    round(q * precio, 2), jsonb_build_object('method', 'efectivo', 'amounts', jsonb_build_object('cash', round(q * precio, 2))),
    clave, false, NULL, NULL, NULL, NULL, NULL)
$$;
CREATE FUNCTION pg_temp.check(caso text, ok boolean, detalle text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO t_res (caso, ok, detalle) VALUES (caso, ok, detalle)
$$;

DO $casos$
DECLARE
  p uuid := pg_temp.ctx('prod');
  s1 uuid; s2 uuid; nuevo uuid; v numeric; n int;
BEGIN
  -- 0) Ningún disparador antiguo recalcula el stock desde los movimientos
  SELECT count(*) INTO n FROM pg_trigger t JOIN pg_proc f ON f.oid = t.tgfoid
   WHERE f.proname = 'fn_update_product_stocks_from_movements';
  PERFORM pg_temp.check('sin disparador antiguo de stock conectado', n = 0, n || ' conectado(s)');

  -- 1) Venta normal
  s1 := pg_temp.vender(p, 10, 1000, 'integ-1');
  v := pg_temp.stock(p);
  PERFORM pg_temp.check('venta de 10 sobre 100 deja 90', v = 90, 'stock ' || v);

  -- 2) Venta y anulación
  s2 := pg_temp.vender(p, 1, 1000, 'integ-2');
  PERFORM pg_temp.check('venta de 1 deja 89', pg_temp.stock(p) = 89, 'stock ' || pg_temp.stock(p));
  PERFORM void_sale_atomic(s2, 'prueba', pg_temp.ctx('sup'), 'ZZ900', 'PRUEBA', pg_temp.ctx('sup'), 'supervisor', NULL, NULL);
  PERFORM pg_temp.check('anular la venta de 1 devuelve a 90', pg_temp.stock(p) = 90, 'stock ' || pg_temp.stock(p));

  -- 3) Venta posterior a una anulación (el disparador viejo inflaba el stock acá)
  PERFORM pg_temp.vender(p, 1, 1000, 'integ-3');
  PERFORM pg_temp.check('venta después de anular deja 89', pg_temp.stock(p) = 89, 'stock ' || pg_temp.stock(p));

  -- 4) Venta de más unidades que el stock: se vende igual, stock 0, faltante registrado
  PERFORM pg_temp.vender(p, 200, 1000, 'integ-4');
  PERFORM pg_temp.check('vender 200 con 89 deja 0', pg_temp.stock(p) = 0, 'stock ' || pg_temp.stock(p));
  SELECT coalesce(sum(qty), 0) INTO v FROM stock_movements m JOIN sales s ON s.id = m.sale_id
   WHERE s.payment->>'idempotency_key' = 'integ-4' AND m.reason = 'sale_stock_deficit';
  PERFORM pg_temp.check('faltante registrado = 111', v = 111, 'faltante ' || v);

  -- 5) Ajuste de inventario y venta posterior
  PERFORM stock_adjust_apply(pg_temp.ctx('store'), jsonb_build_array(jsonb_build_object('product_id', p, 'stock', 50)), 'adjust', 'prueba', 'conteo_exacto');
  PERFORM pg_temp.vender(p, 5, 1000, 'integ-5');
  PERFORM pg_temp.check('ajuste a 50 y venta de 5 deja 45', pg_temp.stock(p) = 45, 'stock ' || pg_temp.stock(p));

  -- 6) Producto nuevo de carga rápida, sin stock: la venta se registra
  PERFORM product_quick_create('7799990000023', 'PRUEBA alta rápida', 500, pg_temp.ctx('sup'));
  SELECT id INTO nuevo FROM products WHERE sku = '7799990000023';
  s1 := pg_temp.vender(nuevo, 1, 500, 'integ-6');
  PERFORM pg_temp.check('venta de producto recién creado sin stock se registra', s1 IS NOT NULL, coalesce(s1::text, 'sin venta'));
  PERFORM pg_temp.check('ese producto queda en 0 (no negativo)', pg_temp.stock(nuevo) = 0, 'stock ' || pg_temp.stock(nuevo));

  -- 7) Doble envío de la misma venta: una sola
  PERFORM pg_temp.vender(p, 1, 1000, 'integ-7');
  PERFORM pg_temp.vender(p, 1, 1000, 'integ-7');
  SELECT count(*) INTO n FROM sales WHERE payment->>'idempotency_key' = 'integ-7';
  PERFORM pg_temp.check('doble envío con la misma clave = 1 venta', n = 1, n || ' venta(s)');
  PERFORM pg_temp.check('y descuenta una sola vez (44)', pg_temp.stock(p) = 44, 'stock ' || pg_temp.stock(p));

  -- 8) Coherencia global de las ventas de la prueba
  SELECT count(*) INTO n FROM sales s
   WHERE s.store_id = pg_temp.ctx('store')
     AND abs(s.total - (SELECT coalesce(sum(round(i.quantity * i.unit_price, 2)), 0) FROM sale_items i WHERE i.sale_id = s.id)) > 0.01;
  PERFORM pg_temp.check('total de cada venta = suma de sus líneas', n = 0, n || ' distinta(s)');
  SELECT count(*) INTO n FROM sale_items i JOIN sales s ON s.id = i.sale_id
   WHERE s.store_id = pg_temp.ctx('store')
     AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.reason = 'sale' AND m.ref_item_id = i.id);
  PERFORM pg_temp.check('cada línea vendida tiene su movimiento de stock', n = 0, n || ' sin movimiento');
  SELECT count(*) INTO n FROM product_stocks ps WHERE ps.store_id = pg_temp.ctx('store') AND ps.stock < 0;
  PERFORM pg_temp.check('ningún stock negativo', n = 0, n || ' negativo(s)');
  -- stock final = movimientos (desde la carga inicial, contando delta o qty_delta)
  SELECT coalesce(sum(coalesce(delta, qty_delta)), 0) INTO v FROM stock_movements WHERE product_id = p AND store_id = pg_temp.ctx('store');
  PERFORM pg_temp.check('stock = suma de movimientos del producto', v = pg_temp.stock(p), 'movimientos ' || v || ' / stock ' || pg_temp.stock(p));
END
$casos$;

SELECT n, CASE WHEN ok THEN 'OK   ' ELSE 'FALLA' END AS resultado, caso, detalle FROM t_res ORDER BY n;

DO $fin$
DECLARE f text;
BEGIN
  SELECT string_agg(caso || ' (' || detalle || ')', '; ') INTO f FROM t_res WHERE NOT ok;
  IF f IS NOT NULL THEN RAISE EXCEPTION 'INTEGRIDAD STOCK Y VENTAS: FALLA — %', f; END IF;
  RAISE NOTICE 'INTEGRIDAD STOCK Y VENTAS: OK (% casos)', (SELECT count(*) FROM t_res);
END
$fin$;

ROLLBACK;
