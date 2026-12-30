-- Fase 8.1 (corrección para Supabase) — alcance de sj.exact_sale_subtotal.
-- pos_confirm_sale activa el parámetro con set_config(..., true) al empezar y lo restaura al salir.
-- Esta prueba comprueba que el valor NO se filtra fuera de la llamada: ni al resto de la transacción,
-- ni a la siguiente transacción de la misma conexión, ni después de un error; y que las llamadas
-- corren con el rol real de la aplicación (service_role). Corre en transacciones que se revierten.
-- Uso: psql -U postgres -v ON_ERROR_STOP=1 -f tests/db/alcance_importes_exactos.sql (base con 8.1 aplicada)
\set QUIET on
\pset tuples_only on
\pset format unaligned

-- 0) Conexión recién abierta: el parámetro no está activo.
SELECT CASE WHEN coalesce(current_setting('sj.exact_sale_subtotal', true), '') = 'on'
            THEN 'ALCANCE: FALLA — el parámetro ya estaba activo al abrir la conexión' ELSE 'caso 0 OK' END;

BEGIN;
-- Datos de prueba (como postgres, que es el dueño de las tablas en Supabase).
SELECT set_config('zz.store', gen_random_uuid()::text, true), set_config('zz.reg', gen_random_uuid()::text, true) \gset
INSERT INTO stores(id,name,active) VALUES (current_setting('zz.store')::uuid,'ZZ alcance',true);
INSERT INTO registers(id,store_id,name,active) VALUES (current_setting('zz.reg')::uuid,current_setting('zz.store')::uuid,'ZZ caja',true);
INSERT INTO products(sku,name,price,active,is_weighted) VALUES ('ZZ8199000001','ZZ Promo 3x2',100,true,false),('ZZ8199000002','ZZ Común',123.45,true,false);
INSERT INTO product_offers(product_id,store_id,type,value,qty_buy,qty_pay,is_active,starts_at,ends_at)
  SELECT id, current_setting('zz.store')::uuid, 'nxm', 0, 3, 2, true, now()-interval '1 day', now()+interval '1 day' FROM products WHERE sku='ZZ8199000001';
INSERT INTO product_stocks(store_id,product_id,stock) SELECT current_setting('zz.store')::uuid, id, 100 FROM products WHERE sku LIKE 'ZZ81990000%';

-- A partir de acá, todo con el rol que usa la aplicación.
SET LOCAL ROLE service_role;
DO $t$
DECLARE
  v_store uuid := current_setting('zz.store')::uuid; v_reg uuid := current_setting('zz.reg')::uuid;
  v_p32 uuid; v_com uuid; v_r record; v_sub numeric; v_ok boolean; v_key text := gen_random_uuid()::text;
  v_sale uuid; v_n int := 0;
  pay jsonb := '{"method":"efectivo","total_paid":200,"change":0,"breakdown":{"cash":200}}';
BEGIN
  IF current_user <> 'service_role' THEN RAISE EXCEPTION 'ALCANCE: FALLA — la prueba no corre como service_role (%)', current_user; END IF;
  SELECT id INTO v_p32 FROM products WHERE sku='ZZ8199000001';
  SELECT id INTO v_com FROM products WHERE sku='ZZ8199000002';

  -- 1) Venta correcta: el 3x2 queda en $200,00 exactos (el parámetro estuvo activo DURANTE la llamada)...
  SELECT * INTO v_r FROM pos_confirm_sale(v_store,v_reg,jsonb_build_array(jsonb_build_object('product_id',v_p32,'quantity',3,'unit_price',100)),200,pay,v_key);
  SELECT subtotal INTO v_sub FROM sale_items WHERE sale_id = v_r.sale_id;
  IF v_r.total <> 200.00 OR v_sub <> 200.00 THEN RAISE EXCEPTION 'ALCANCE: FALLA — 3x2 con service_role: total % línea %', v_r.total, v_sub; END IF;
  v_sale := v_r.sale_id; v_n := v_n + 1;
  -- 2) ...y al volver ya no está activo en la misma transacción.
  IF coalesce(current_setting('sj.exact_sale_subtotal', true), '') = 'on' THEN RAISE EXCEPTION 'ALCANCE: FALLA — quedó activo después de una venta correcta'; END IF; v_n := v_n + 1;

  -- 3) Una línea cargada por otro camino en la misma transacción se recalcula como siempre
  --    (el disparador no la deja pasar con un importe inventado).
  INSERT INTO sale_items(sale_id,product_id,quantity,unit_price,subtotal) VALUES (v_sale,v_com,3,123.45,1.00);
  SELECT subtotal INTO v_sub FROM sale_items WHERE sale_id = v_sale AND product_id = v_com;
  IF v_sub <> 370.35 THEN RAISE EXCEPTION 'ALCANCE: FALLA — una línea fuera de pos_confirm_sale no se recalculó: %', v_sub; END IF;
  DELETE FROM sale_items WHERE sale_id = v_sale AND product_id = v_com; v_n := v_n + 1;

  -- 4) Repetición de la misma venta (misma clave): devuelve la venta y tampoco deja el parámetro activo.
  SELECT * INTO v_r FROM pos_confirm_sale(v_store,v_reg,jsonb_build_array(jsonb_build_object('product_id',v_p32,'quantity',3,'unit_price',100)),200,pay,v_key);
  IF NOT v_r.duplicate OR v_r.sale_id <> v_sale THEN RAISE EXCEPTION 'ALCANCE: FALLA — la repetición no devolvió la misma venta'; END IF;
  IF coalesce(current_setting('sj.exact_sale_subtotal', true), '') = 'on' THEN RAISE EXCEPTION 'ALCANCE: FALLA — quedó activo después de una repetición'; END IF; v_n := v_n + 1;

  -- 5) Venta rechazada (importe con un centavo de diferencia): se rechaza y no deja el parámetro activo.
  v_ok := false;
  BEGIN
    PERFORM pos_confirm_sale(v_store,v_reg,jsonb_build_array(jsonb_build_object('product_id',v_p32,'quantity',3,'unit_price',100)),200.01,pay,gen_random_uuid()::text);
  EXCEPTION WHEN OTHERS THEN v_ok := SQLERRM LIKE 'precio_cambio:%';
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'ALCANCE: FALLA — el centavo de diferencia no se rechazó'; END IF;
  IF coalesce(current_setting('sj.exact_sale_subtotal', true), '') = 'on' THEN RAISE EXCEPTION 'ALCANCE: FALLA — quedó activo después de un rechazo'; END IF; v_n := v_n + 1;

  -- 6) Venta inválida (sin ítems): error de validación, parámetro no activo.
  v_ok := false;
  BEGIN
    PERFORM pos_confirm_sale(v_store,v_reg,'[]'::jsonb,0,pay,gen_random_uuid()::text);
  EXCEPTION WHEN OTHERS THEN v_ok := SQLERRM LIKE 'venta_invalida:%';
  END;
  IF NOT v_ok OR coalesce(current_setting('sj.exact_sale_subtotal', true), '') = 'on' THEN RAISE EXCEPTION 'ALCANCE: FALLA — venta inválida (rechazada=%)', v_ok; END IF; v_n := v_n + 1;

  -- 7) Error a mitad de la venta (después de activar el parámetro y de insertar la cabecera):
  --    producto inexistente → falla la línea; no queda nada de la venta ni el parámetro activo.
  v_ok := false;
  BEGIN
    PERFORM pos_confirm_sale(v_store,v_reg,jsonb_build_array(jsonb_build_object('product_id',gen_random_uuid(),'quantity',1,'unit_price',10)),10,pay,'zz-alcance-falla-media');
  EXCEPTION WHEN OTHERS THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'ALCANCE: FALLA — la venta con producto inexistente no falló'; END IF;
  IF EXISTS (SELECT 1 FROM sales WHERE payment->>'idempotency_key' = 'zz-alcance-falla-media') THEN RAISE EXCEPTION 'ALCANCE: FALLA — quedó una venta a medias'; END IF;
  IF coalesce(current_setting('sj.exact_sale_subtotal', true), '') = 'on' THEN RAISE EXCEPTION 'ALCANCE: FALLA — quedó activo después de un error a mitad de la venta'; END IF; v_n := v_n + 1;

  -- 8) Si quien llama ya tenía otro valor, se le devuelve el suyo (no se pisa).
  PERFORM set_config('sj.exact_sale_subtotal', 'valor-previo', true);
  SELECT * INTO v_r FROM pos_confirm_sale(v_store,v_reg,jsonb_build_array(jsonb_build_object('product_id',v_com,'quantity',1,'unit_price',123.45)),123.45,
         '{"method":"efectivo","total_paid":123.45,"change":0,"breakdown":{"cash":123.45}}',gen_random_uuid()::text);
  IF current_setting('sj.exact_sale_subtotal', true) <> 'valor-previo' THEN RAISE EXCEPTION 'ALCANCE: FALLA — no se restauró el valor previo: %', current_setting('sj.exact_sale_subtotal', true); END IF;
  PERFORM set_config('sj.exact_sale_subtotal', '', true); v_n := v_n + 1;

  -- 9) Tres ventas seguidas en la misma transacción: todas exactas y el parámetro nunca queda activo entre ellas.
  FOR i IN 1..3 LOOP
    SELECT * INTO v_r FROM pos_confirm_sale(v_store,v_reg,jsonb_build_array(jsonb_build_object('product_id',v_p32,'quantity',3,'unit_price',100)),200,pay,gen_random_uuid()::text);
    SELECT subtotal INTO v_sub FROM sale_items WHERE sale_id = v_r.sale_id;
    IF v_sub <> 200.00 OR coalesce(current_setting('sj.exact_sale_subtotal', true), '') = 'on' THEN RAISE EXCEPTION 'ALCANCE: FALLA — venta % de la serie: línea %', i, v_sub; END IF;
  END LOOP; v_n := v_n + 1;

  -- 10) Total de cada venta de la prueba = suma de sus líneas.
  IF EXISTS (SELECT 1 FROM sales s WHERE s.store_id = v_store AND s.status = 'confirmed'
              AND s.total <> (SELECT coalesce(sum(i.subtotal),0) FROM sale_items i WHERE i.sale_id = s.id)) THEN
    RAISE EXCEPTION 'ALCANCE: FALLA — hay ventas con total distinto de la suma de sus líneas';
  END IF; v_n := v_n + 1;
  RAISE NOTICE 'ALCANCE (dentro de la transacción, como service_role): OK (% casos)', v_n;
END
$t$;
ROLLBACK;

-- 11) Siguiente transacción en la MISMA conexión (lo que pasa con el pool de la API): nada quedó activo.
SELECT CASE WHEN coalesce(current_setting('sj.exact_sale_subtotal', true), '') = 'on'
            THEN 'ALCANCE: FALLA — se filtró a la transacción siguiente' ELSE 'caso 11 OK' END;

-- 12) Otra transacción con una venta: tampoco deja el parámetro activo, ni antes ni después de terminar.
BEGIN;
SELECT set_config('zz.store', gen_random_uuid()::text, true) \gset
INSERT INTO stores(id,name,active) VALUES (current_setting('zz.store')::uuid,'ZZ alcance 2',true);
INSERT INTO registers(id,store_id,name,active) VALUES (current_setting('zz.store')::uuid,current_setting('zz.store')::uuid,'ZZ caja 2',true);
INSERT INTO products(sku,name,price,active,is_weighted) VALUES ('ZZ8199000003','ZZ Común 2',10,true,false);
SET LOCAL ROLE service_role;
SELECT 'venta: ' || total FROM pos_confirm_sale(current_setting('zz.store')::uuid,current_setting('zz.store')::uuid,
  (SELECT jsonb_build_array(jsonb_build_object('product_id',id,'quantity',1,'unit_price',10)) FROM products WHERE sku='ZZ8199000003'),10,
  '{"method":"efectivo","total_paid":10,"change":0,"breakdown":{"cash":10}}',gen_random_uuid()::text);
SAVEPOINT s1;
SELECT CASE WHEN coalesce(current_setting('sj.exact_sale_subtotal', true), '') = 'on' THEN 'ALCANCE: FALLA — activo tras la venta (antes de confirmar)' ELSE 'caso 12a OK' END;
ROLLBACK;
SELECT CASE WHEN coalesce(current_setting('sj.exact_sale_subtotal', true), '') = 'on' THEN 'ALCANCE: FALLA — activo en la conexión' ELSE 'caso 12b OK' END;

-- 13) Camino de error atrapado (como el EXCEPTION WHEN unique_violation de pos_confirm_sale): al revertirse
--     el bloque, el parámetro vuelve solo al valor que tenía al entrar. Comprueba el mecanismo en PostgreSQL.
DO $m$
BEGIN
  BEGIN
    PERFORM set_config('sj.exact_sale_subtotal', 'on', true);
    RAISE unique_violation USING MESSAGE = 'simulado';
  EXCEPTION WHEN unique_violation THEN
    IF coalesce(current_setting('sj.exact_sale_subtotal', true), '') = 'on' THEN
      RAISE EXCEPTION 'ALCANCE: FALLA — el bloque revertido no devolvió el parámetro a su valor de entrada';
    END IF;
  END;
  RAISE NOTICE 'caso 13 OK';
END
$m$;
