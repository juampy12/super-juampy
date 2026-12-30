BEGIN;
CREATE OR REPLACE FUNCTION public.fill_sale_item_prices()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  -- Solo garantizo unit_price si viene vacío (sin tocar qty/quantity)
  if (NEW.unit_price is null or (NEW.unit_price = 0 and current_setting('sj.exact_sale_subtotal', true) IS DISTINCT FROM 'on')) then
    if exists (
      select 1 from information_schema.columns
      where table_schema='public' and table_name='products' and column_name='price'
    ) then
      select price into NEW.unit_price
      from public.products
      where id = NEW.product_id;
      NEW.unit_price := coalesce(NEW.unit_price, 0);
    else
      NEW.unit_price := coalesce(NEW.unit_price, 0);
    end if;
  end if;
  return NEW;
end;
$function$;
CREATE OR REPLACE FUNCTION public.compute_sale_item_subtotal()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
declare
  v_qty numeric;
begin
  v_qty := coalesce(
    nullif( (to_jsonb(NEW)->>'quantity'), '' )::numeric,
    nullif( (to_jsonb(NEW)->>'qty'), '' )::numeric,
    1::numeric
  );
  IF TG_OP = 'INSERT' AND current_setting('sj.exact_sale_subtotal', true) = 'on' THEN
    RETURN NEW;
  END IF;
  -- Fase 8.1: un UPDATE que no cambia cantidad ni precio conserva el importe
  -- registrado (antes lo recalculaba y una línea 3x2 de $200,00 pasaba a $200,01).
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW)->>'quantity') IS NOT DISTINCT FROM (to_jsonb(OLD)->>'quantity')
     AND (to_jsonb(NEW)->>'qty') IS NOT DISTINCT FROM (to_jsonb(OLD)->>'qty')
     AND NEW.unit_price IS NOT DISTINCT FROM OLD.unit_price THEN
    RETURN NEW;
  END IF;
  NEW.unit_price := coalesce(NEW.unit_price, 0);

  if exists(
    select 1 from information_schema.columns
    where table_schema='public' and table_name='sale_items' and column_name='subtotal'
  ) then
    NEW.subtotal := round(v_qty * NEW.unit_price, 2);
  end if;

  return NEW;
end;
$function$;
CREATE OR REPLACE FUNCTION public.pos_confirm_sale(p_store_id uuid, p_register_id uuid, p_items jsonb, p_total numeric, p_payment jsonb, p_idempotency_key text, p_offline boolean DEFAULT false, p_declared_sold_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_client_total numeric DEFAULT NULL::numeric, p_review_reasons text[] DEFAULT NULL::text[], p_request_hash text DEFAULT NULL::text, p_reference_total numeric DEFAULT NULL::numeric)
 RETURNS TABLE(sale_id uuid, duplicate boolean, total numeric, offline_review text, review_reasons text[])
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
#variable_conflict use_variable
-- fase 4.1: clave atada a sucursal/caja/contenido, importe cobrado + referencia, pendientes de asignación
DECLARE
  v_sale_id      uuid;
  v_existing     uuid;
  v_key          text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_raw          jsonb;
  v_line         record;
  v_group        record;
  v_offer        record;
  v_cur          numeric;
  v_deduct       numeric;
  v_deficit      numeric;
  v_item_id      uuid;
  v_full         numeric;
  v_rem          numeric;
  v_billed       numeric;
  v_final        numeric;
  v_subtotal     numeric;
  v_qb           integer;
  v_qp           integer;
  v_pct          numeric;
  v_total        numeric := 0;
  v_now          timestamptz := now();
  v_priced_at    timestamptz := now();
  v_sold_at      timestamptz;
  v_reasons      text[] := coalesce(p_review_reasons, ARRAY[]::text[]);
  v_shift        record;
  v_bday         date;
  v_payment      jsonb;
  v_pending      boolean := false;
  v_ref_line     numeric;
  v_exact_prev   text;
BEGIN
  -- Fase 8.1 (corrección para Supabase): un usuario sin superusuario no puede fijar un
  -- parámetro propio en la definición de la función (SET ...), así que se activa acá y
  -- solo mientras dura esta llamada: se restaura el valor anterior antes de cada salida
  -- normal y, si la venta falla, el bloque se revierte entero junto con este valor.
  v_exact_prev := current_setting('sj.exact_sale_subtotal', true);
  PERFORM set_config('sj.exact_sale_subtotal', 'on', true);
  IF p_store_id IS NULL OR p_register_id IS NULL THEN
    RAISE EXCEPTION 'venta_invalida: falta sucursal o caja';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'venta_invalida: la venta no tiene ítems';
  END IF;
  FOR v_raw IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    IF (v_raw->>'product_id') IS NULL OR (v_raw->>'quantity') IS NULL
       OR (v_raw->>'quantity')::numeric <= 0 OR (v_raw->>'unit_price') IS NULL
       OR (v_raw->>'unit_price')::numeric < 0 THEN
      RAISE EXCEPTION 'venta_invalida: ítem inválido %', v_raw;
    END IF;
  END LOOP;

  -- Idempotencia: la misma clave devuelve la venta ya registrada.
  IF v_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('sale_key:' || v_key));
    SELECT s.id INTO v_existing FROM public.sales s WHERE s.payment->>'idempotency_key' = v_key LIMIT 1;
    IF FOUND THEN
      -- Fase 4.1: la misma clave solo vale para la MISMA venta (sucursal, caja y contenido).
      IF EXISTS (SELECT 1 FROM public.sales s WHERE s.id = v_existing
                  AND (s.store_id IS DISTINCT FROM p_store_id OR s.register_id IS DISTINCT FROM p_register_id
                       OR (s.request_hash IS NOT NULL AND p_request_hash IS NOT NULL AND s.request_hash <> p_request_hash))) THEN
        RAISE EXCEPTION 'clave_reutilizada: esa clave ya corresponde a otra venta (otra sucursal, caja o contenido)';
      END IF;
      RETURN QUERY SELECT s.id, true, s.total, s.offline_review, s.offline_review_reasons
                     FROM public.sales s WHERE s.id = v_existing;
      PERFORM set_config('sj.exact_sale_subtotal', coalesce(v_exact_prev, ''), true);
      RETURN;
    END IF;
  END IF;

  -- Hora de cobro declarada (solo ventas offline).
  IF p_offline AND p_declared_sold_at IS NOT NULL THEN
    IF p_declared_sold_at > v_now + interval '5 minutes' OR p_declared_sold_at < v_now - interval '7 days' THEN
      v_reasons := array_append(v_reasons, 'hora_fuera_de_rango');
    ELSE
      SELECT * INTO v_shift FROM public.sale_shift(p_register_id, p_declared_sold_at);
      v_bday := coalesce(v_shift.business_date, (p_declared_sold_at AT TIME ZONE 'America/Argentina/Cordoba')::date);
      IF v_shift.shift_id IS NOT NULL AND v_shift.closed_at IS NOT NULL THEN
        v_reasons := array_append(v_reasons, 'turno_cerrado');
      ELSIF EXISTS (SELECT 1 FROM public.cash_closures c
                     WHERE c.store_id = p_store_id AND c.register_id = p_register_id AND c.date = v_bday) THEN
        v_reasons := array_append(v_reasons, 'dia_cerrado');
      ELSE
        v_sold_at := p_declared_sold_at;
        v_priced_at := p_declared_sold_at;
      END IF;
    END IF;
  END IF;
  -- Ofertas a la hora en que se cobró (si la hora declarada es válida).
  IF p_offline AND p_declared_sold_at IS NOT NULL AND v_sold_at IS NULL
     AND p_declared_sold_at BETWEEN v_now - interval '7 days' AND v_now + interval '5 minutes' THEN
    v_priced_at := p_declared_sold_at;
  END IF;

  -- Bloquear el stock de todos los productos de la venta, siempre en el mismo
  -- orden: dos cajas que venden lo mismo se ordenan sin bloquearse entre sí.
  INSERT INTO public.product_stocks (store_id, product_id, stock)
  SELECT p_store_id, x.pid, 0
    FROM (SELECT DISTINCT (e->>'product_id')::uuid AS pid FROM jsonb_array_elements(p_items) e) x
   ORDER BY x.pid
  ON CONFLICT (product_id, store_id) DO NOTHING;
  PERFORM 1 FROM public.product_stocks ps
   WHERE ps.store_id = p_store_id
     AND ps.product_id IN (SELECT DISTINCT (e->>'product_id')::uuid FROM jsonb_array_elements(p_items) e)
   ORDER BY ps.product_id
   FOR UPDATE;

  v_payment := coalesce(p_payment, '{}'::jsonb)
               || CASE WHEN v_key IS NOT NULL THEN jsonb_build_object('idempotency_key', v_key) ELSE '{}'::jsonb END;

  -- Fase 4.1: cobrada en un turno o día ya cerrado → "pendiente de asignación":
  -- descuenta stock pero no cuenta en ningún turno ni día hasta que un
  -- supervisor decida dónde va (así no genera diferencias en el turno siguiente).
  v_pending := ('turno_cerrado' = ANY (v_reasons)) OR ('dia_cerrado' = ANY (v_reasons));

  INSERT INTO public.sales (store_id, total, payment, register_id, status, offline_sold_at, declared_sold_at, client_total, request_hash)
  VALUES (p_store_id, 0, v_payment, p_register_id, CASE WHEN v_pending THEN 'pendiente_asignacion' ELSE 'confirmed' END, v_sold_at,
          CASE WHEN p_offline AND p_declared_sold_at BETWEEN v_now - interval '365 days' AND v_now + interval '365 days'
               THEN p_declared_sold_at END,
          CASE WHEN p_offline THEN round(p_client_total, 2) END,
          nullif(btrim(coalesce(p_request_hash, '')), ''))
  RETURNING id INTO v_sale_id;

  -- Ítems de balanza: una línea por etiqueta, sin ofertas.
  FOR v_line IN
    SELECT (e->>'product_id')::uuid AS product_id, (e->>'quantity')::numeric AS quantity,
           (e->>'unit_price')::numeric AS unit_price, (e->>'reference_unit_price')::numeric AS reference_unit_price, ord
      FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(e, ord)
     WHERE e->>'source' = 'scale_barcode'
     ORDER BY ord
  LOOP
    SELECT coalesce(ps.stock, 0) INTO v_cur FROM public.product_stocks ps
     WHERE ps.store_id = p_store_id AND ps.product_id = v_line.product_id;
    v_cur := greatest(coalesce(v_cur, 0), 0);
    v_deduct := least(v_line.quantity, v_cur);
    v_deficit := v_line.quantity - v_deduct;

    INSERT INTO public.sale_items (sale_id, product_id, quantity, unit_price, qty_buy, qty_pay, promo_pct, source, stock_deducted, reference_unit_price, subtotal)
    VALUES (v_sale_id, v_line.product_id, v_line.quantity, v_line.unit_price, NULL, NULL, NULL, 'scale_barcode', v_deduct,
            CASE WHEN p_offline THEN round(v_line.reference_unit_price, 2) END, round(v_line.quantity * v_line.unit_price, 2))
    RETURNING id INTO v_item_id;
    v_total := v_total + round(v_line.quantity * v_line.unit_price, 2);

    UPDATE public.product_stocks SET stock = v_cur - v_deduct
     WHERE store_id = p_store_id AND product_id = v_line.product_id;
    INSERT INTO public.stock_movements (store_id, product_id, qty, qty_delta, delta, reason, note, created_at, sale_id, ref_sale_id, ref_item_id)
    VALUES (p_store_id, v_line.product_id, v_line.quantity, -v_line.quantity, -v_line.quantity, 'sale', NULL, v_now, v_sale_id, v_sale_id, v_item_id);
    IF v_deficit > 0 THEN
      INSERT INTO public.stock_movements (store_id, product_id, qty, qty_delta, delta, reason, note, created_at, sale_id, ref_sale_id, ref_item_id)
      VALUES (p_store_id, v_line.product_id, v_deficit, v_deficit, v_deficit, 'sale_stock_deficit',
              'Faltante: se vendieron ' || v_line.quantity || ' unidades con solo ' || v_cur || ' en stock',
              v_now, v_sale_id, v_sale_id, v_item_id);
    END IF;
  END LOOP;

  -- Resto: agrupado por producto, con ofertas (misma fórmula que confirm_sale_with_stock).
  FOR v_group IN
    WITH items AS (
      SELECT (e->>'product_id')::uuid AS product_id, (e->>'quantity')::numeric AS quantity,
             (e->>'unit_price')::numeric AS unit_price, (e->>'reference_unit_price')::numeric AS reference_unit_price, ord
        FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(e, ord)
       WHERE coalesce(e->>'source', '') <> 'scale_barcode'
    )
    SELECT product_id, sum(quantity) AS quantity, (array_agg(unit_price ORDER BY ord))[1] AS unit_price,
           (array_agg(reference_unit_price ORDER BY ord))[1] AS reference_unit_price
      FROM items GROUP BY product_id ORDER BY product_id
  LOOP
    SELECT po.type, po.value, po.qty_buy, po.qty_pay INTO v_offer
      FROM public.product_offers po
     WHERE po.product_id = v_group.product_id AND po.is_active = true
       AND po.starts_at <= v_priced_at AND po.ends_at >= v_priced_at
       AND (po.store_id = p_store_id OR po.store_id IS NULL)
     ORDER BY (po.store_id = p_store_id) DESC, po.created_at DESC
     LIMIT 1;
    IF FOUND AND v_offer.type = 'nxm' THEN
      v_qb := v_offer.qty_buy; v_qp := v_offer.qty_pay; v_pct := NULL;
      v_full := floor(v_group.quantity / v_qb);
      v_rem := v_group.quantity - (v_full * v_qb);
      v_billed := (v_full * v_qp) + v_rem;
      v_subtotal := round(v_billed * v_group.unit_price, 2);
      v_final := round(v_subtotal / v_group.quantity, 2);
    ELSIF FOUND AND v_offer.type = 'second_unit_pct' THEN
      v_qb := 2; v_qp := NULL; v_pct := v_offer.value;
      v_full := floor(v_group.quantity / 2);
      v_rem := v_group.quantity - (v_full * 2);
      v_billed := (v_full * (2 - v_pct / 100.0)) + v_rem;
      v_subtotal := round(v_billed * v_group.unit_price, 2);
      v_final := round(v_subtotal / v_group.quantity, 2);
    ELSE
      v_qb := NULL; v_qp := NULL; v_pct := NULL;
      v_final := v_group.unit_price;
      v_subtotal := round(v_final * v_group.quantity, 2);
    END IF;

    SELECT coalesce(ps.stock, 0) INTO v_cur FROM public.product_stocks ps
     WHERE ps.store_id = p_store_id AND ps.product_id = v_group.product_id;
    v_cur := greatest(coalesce(v_cur, 0), 0);
    v_deduct := least(v_group.quantity, v_cur);
    v_deficit := v_group.quantity - v_deduct;

    INSERT INTO public.sale_items (sale_id, product_id, quantity, unit_price, qty_buy, qty_pay, promo_pct, source, stock_deducted, reference_unit_price, subtotal)
    VALUES (v_sale_id, v_group.product_id, v_group.quantity, v_final, v_qb, v_qp, v_pct, NULL, v_deduct,
            CASE WHEN p_offline THEN round(v_group.reference_unit_price, 2) END, v_subtotal)
    RETURNING id INTO v_item_id;
    v_total := v_total + v_subtotal;

    UPDATE public.product_stocks SET stock = v_cur - v_deduct
     WHERE store_id = p_store_id AND product_id = v_group.product_id;
    INSERT INTO public.stock_movements (store_id, product_id, qty, qty_delta, delta, reason, note, created_at, sale_id, ref_sale_id, ref_item_id)
    VALUES (p_store_id, v_group.product_id, v_group.quantity, -v_group.quantity, -v_group.quantity, 'sale', NULL, v_now, v_sale_id, v_sale_id, v_item_id);
    IF v_deficit > 0 THEN
      INSERT INTO public.stock_movements (store_id, product_id, qty, qty_delta, delta, reason, note, created_at, sale_id, ref_sale_id, ref_item_id)
      VALUES (p_store_id, v_group.product_id, v_deficit, v_deficit, v_deficit, 'sale_stock_deficit',
              'Faltante: se vendieron ' || v_group.quantity || ' unidades con solo ' || v_cur || ' en stock',
              v_now, v_sale_id, v_sale_id, v_item_id);
    END IF;
  END LOOP;

  -- Fase 8.1: sin tolerancia. Cualquier diferencia entre lo cobrado en la caja y el
  -- importe exacto queda para revisión autorizada (antes se ignoraba hasta un centavo).
  IF p_offline AND p_client_total IS NOT NULL AND round(p_client_total, 2) <> v_total THEN
    v_reasons := array_append(v_reasons, 'total_distinto');
  END IF;

  SELECT coalesce(array_agg(DISTINCT r ORDER BY r), ARRAY[]::text[]) INTO v_reasons FROM unnest(v_reasons) r;

  IF p_total IS NOT NULL AND round(p_total, 2) <> v_total THEN
    RAISE EXCEPTION 'precio_cambio: El importe cambió mientras se confirmaba la venta';
  END IF;

  UPDATE public.sales s
     SET total = v_total,
         reference_total = CASE WHEN p_offline THEN round(p_reference_total, 2) END,
         price_difference = CASE WHEN p_offline AND p_reference_total IS NOT NULL THEN round(p_reference_total, 2) - v_total END,
         offline_review = CASE WHEN cardinality(v_reasons) > 0 THEN 'pendiente' END,
         offline_review_reasons = CASE WHEN cardinality(v_reasons) > 0 THEN v_reasons END
   WHERE s.id = v_sale_id;

  RETURN QUERY SELECT v_sale_id, false, v_total,
                      CASE WHEN cardinality(v_reasons) > 0 THEN 'pendiente' END,
                      CASE WHEN cardinality(v_reasons) > 0 THEN v_reasons END;
  PERFORM set_config('sj.exact_sale_subtotal', coalesce(v_exact_prev, ''), true);
EXCEPTION WHEN unique_violation THEN
  -- Otra transacción registró la misma clave en paralelo: devolver esa venta.
  IF v_key IS NOT NULL THEN
    SELECT s.id INTO v_existing FROM public.sales s WHERE s.payment->>'idempotency_key' = v_key LIMIT 1;
    IF FOUND THEN
      RETURN QUERY SELECT s.id, true, s.total, s.offline_review, s.offline_review_reasons
                     FROM public.sales s WHERE s.id = v_existing;
      RETURN;
    END IF;
  END IF;
  RAISE;
END
$function$;
COMMIT;
