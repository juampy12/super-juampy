-- Fase 8.1 — Prueba permanente de importes exactos en la base (corre en BEGIN … ROLLBACK, no deja nada).
-- Uso: psql -v ON_ERROR_STOP=1 -f tests/db/importes_exactos.sql   (sobre una copia con las migraciones de la fase 8/8.1)
-- Imprime "IMPORTES EXACTOS: OK (n casos)" o corta con "IMPORTES EXACTOS: FALLA — …".
BEGIN;
DO $t$
DECLARE
  v_store uuid := gen_random_uuid(); v_reg uuid := gen_random_uuid();
  v_crk uuid; v_p32 uuid; v_free uuid; v_r record; v_sub numeric; v_n int := 0; v_ok boolean;
  pay jsonb;
BEGIN
  INSERT INTO stores(id,name,active) VALUES (v_store,'ZZ importes',true);
  INSERT INTO registers(id,store_id,name,active) VALUES (v_reg,v_store,'ZZ caja',true);
  INSERT INTO products(sku,name,price,active,is_weighted) VALUES ('ZZ8100000001','ZZ Galletitas 2da 50',1096.35,true,false) RETURNING id INTO v_crk;
  INSERT INTO products(sku,name,price,active,is_weighted) VALUES ('ZZ8100000002','ZZ Promo 3x2',100,true,false) RETURNING id INTO v_p32;
  INSERT INTO products(sku,name,price,active,is_weighted) VALUES ('ZZ8100000003','ZZ Bonificado',500,true,false) RETURNING id INTO v_free;
  INSERT INTO product_offers(product_id,store_id,type,value,qty_buy,qty_pay,is_active,starts_at,ends_at)
    VALUES (v_crk,v_store,'second_unit_pct',50,2,null,true,now()-interval '1 day',now()+interval '1 day'),
           (v_p32,v_store,'nxm',0,3,2,true,now()-interval '1 day',now()+interval '1 day');

  -- 1-2) D1: 7 y 11 galletitas con la 2da al 50% se registran al importe exacto.
  pay := '{"method":"debito","total_paid":6029.93,"change":0,"breakdown":{"debit":6029.93}}';
  SELECT * INTO v_r FROM pos_confirm_sale(v_store,v_reg,jsonb_build_array(jsonb_build_object('product_id',v_crk,'quantity',7,'unit_price',1096.35)),6029.93,pay,gen_random_uuid()::text);
  IF v_r.total <> 6029.93 THEN RAISE EXCEPTION 'IMPORTES EXACTOS: FALLA — 7 galletitas: % (esperado 6029.93)', v_r.total; END IF; v_n := v_n + 1;
  pay := '{"method":"debito","total_paid":9318.98,"change":0,"breakdown":{"debit":9318.98}}';
  SELECT * INTO v_r FROM pos_confirm_sale(v_store,v_reg,jsonb_build_array(jsonb_build_object('product_id',v_crk,'quantity',11,'unit_price',1096.35)),9318.98,pay,gen_random_uuid()::text);
  IF v_r.total <> 9318.98 THEN RAISE EXCEPTION 'IMPORTES EXACTOS: FALLA — 11 galletitas: % (esperado 9318.98)', v_r.total; END IF; v_n := v_n + 1;

  -- 3) Un total que difiere en un centavo (el de la coma flotante) se rechaza: no hay tolerancia.
  v_ok := false;
  BEGIN
    PERFORM pos_confirm_sale(v_store,v_reg,jsonb_build_array(jsonb_build_object('product_id',v_crk,'quantity',7,'unit_price',1096.35)),6029.92,pay,gen_random_uuid()::text);
  EXCEPTION WHEN OTHERS THEN v_ok := SQLERRM LIKE 'precio_cambio:%';
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'IMPORTES EXACTOS: FALLA — un total con un centavo de diferencia no se rechazó'; END IF; v_n := v_n + 1;

  -- 4) 3x2 de $100 = $200,00 (no $200,01), y la línea guarda el importe exacto.
  pay := '{"method":"efectivo","total_paid":200,"change":0,"breakdown":{"cash":200}}';
  SELECT * INTO v_r FROM pos_confirm_sale(v_store,v_reg,jsonb_build_array(jsonb_build_object('product_id',v_p32,'quantity',3,'unit_price',100)),200,pay,gen_random_uuid()::text);
  SELECT subtotal INTO v_sub FROM sale_items WHERE sale_id = v_r.sale_id;
  IF v_r.total <> 200.00 OR v_sub <> 200.00 THEN RAISE EXCEPTION 'IMPORTES EXACTOS: FALLA — 3x2: total % línea %', v_r.total, v_sub; END IF; v_n := v_n + 1;

  -- 5) Un UPDATE que no cambia cantidad ni precio conserva el importe (antes pasaba a $200,01).
  UPDATE sale_items SET source = source WHERE sale_id = v_r.sale_id;
  SELECT subtotal INTO v_sub FROM sale_items WHERE sale_id = v_r.sale_id;
  IF v_sub <> 200.00 THEN RAISE EXCEPTION 'IMPORTES EXACTOS: FALLA — un UPDATE sin cambios reescribió el importe: %', v_sub; END IF; v_n := v_n + 1;

  -- 6) Bonificación completa: venta de $0 con línea de $0.
  pay := '{"method":"efectivo","total_paid":0,"change":0,"breakdown":{"cash":0}}';
  SELECT * INTO v_r FROM pos_confirm_sale(v_store,v_reg,jsonb_build_array(jsonb_build_object('product_id',v_free,'quantity',2,'unit_price',0)),0,pay,gen_random_uuid()::text);
  SELECT subtotal INTO v_sub FROM sale_items WHERE sale_id = v_r.sale_id;
  IF v_r.total <> 0 OR v_sub <> 0 THEN RAISE EXCEPTION 'IMPORTES EXACTOS: FALLA — bonificación completa: total % línea %', v_r.total, v_sub; END IF; v_n := v_n + 1;

  -- 7) Venta offline cobrada por la caja con UN centavo de diferencia: queda para revisión («total_distinto»).
  pay := '{"method":"debito","total_paid":6029.94,"change":0,"breakdown":{"debit":6029.94}}';
  SELECT * INTO v_r FROM pos_confirm_sale(v_store,v_reg,jsonb_build_array(jsonb_build_object('product_id',v_crk,'quantity',7,'unit_price',1096.35,'reference_unit_price',1096.35)),6029.93,pay,gen_random_uuid()::text,true,now()-interval '1 minute',6029.94,null,null,6029.93);
  IF v_r.offline_review IS DISTINCT FROM 'pendiente' OR NOT ('total_distinto' = ANY(v_r.review_reasons)) THEN
    RAISE EXCEPTION 'IMPORTES EXACTOS: FALLA — la diferencia de un centavo offline no quedó para revisión: % %', v_r.offline_review, v_r.review_reasons;
  END IF; v_n := v_n + 1;

  -- 8) Total de cada venta = suma de sus líneas.
  IF EXISTS (SELECT 1 FROM sales s WHERE s.store_id = v_store AND s.total <> (SELECT coalesce(sum(subtotal),0) FROM sale_items i WHERE i.sale_id = s.id)) THEN
    RAISE EXCEPTION 'IMPORTES EXACTOS: FALLA — hay ventas cuyo total no es la suma de sus líneas';
  END IF; v_n := v_n + 1;

  RAISE NOTICE 'IMPORTES EXACTOS: OK (% casos)', v_n;
END
$t$;
ROLLBACK;
