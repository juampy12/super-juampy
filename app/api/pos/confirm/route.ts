import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  forbidCashierRegisterMismatch,
  getSessionFromRequest,
  isSupervisor,
  unauthorized,
} from "@/lib/session";
import { classifyDbError } from "@/lib/posConfirmErrors";
import { isUnpricedLine, unpricedMessage } from "@/lib/unpricedItems";

type InItem = {
  product_id?: string;
  productId?: string;
  id?: string;
  product?: { id?: string };

  qty?: number | string;
  quantity?: number | string;
  cantidad?: number | string;
  count?: number | string;
  amount?: number | string;
  q?: number | string;

  unit_price?: number | string;
  price?: number | string;
  unitPrice?: number | string;
  importe?: number | string;

  source?: string;
  line_type?: string;
  is_balanza?: boolean;
  isScaleBarcode?: boolean;
};

type PaymentMethod =
  | "efectivo"
  | "debito"
  | "credito"
  | "mp"
  | "cuenta_corriente"
  | "mixto";

type PaymentBreakdown = {
  cash?: number;
  debit?: number;
  credit?: number;
  mp?: number;
  cuenta_corriente?: number;
};

type PaymentInfo = {
  method: PaymentMethod;
  total_paid: number;
  change: number;
  breakdown: PaymentBreakdown;
  notes?: string;
  idempotency_key?: string;
  // Faltante tolerado en resync offline (oferta vencida u otro cambio de
  // precio entre la venta y la sincronización). Ausente en ventas normales.
  shortfall?: number;
  sync_note?: string;
};

// Tope de faltante tolerado al re-sincronizar una venta offline: si el precio
// vigente subió más de esto respecto de lo que el cliente cobró en el local,
// se rechaza igual (no se acepta cualquier diferencia sin límite).
const OFFLINE_SHORTFALL_CAP_PCT = 0.10;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const toNum = (v: any, def = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
};

const resolveProductId = (item: InItem): string | null =>
  item.product_id || item.productId || item.id || item.product?.id || null;

const resolveQty = (item: InItem): number =>
  toNum(item.qty ?? item.quantity ?? item.cantidad ?? item.count ?? item.amount ?? item.q ?? 0);

const resolveClientUnitPrice = (item: InItem): number =>
  toNum(item.unit_price ?? item.unitPrice ?? item.price ?? item.importe ?? 0, 0);

const isScaleBarcodeItem = (item: InItem): boolean =>
  item.source === "scale_barcode" || item.line_type === "scale_barcode" || item.is_balanza === true || item.isScaleBarcode === true;

const resolveStoreId = (body: any): string | null =>
  body.store_id ?? body.storeId ?? body.branch_id ?? body.sucursal_id ?? null;

const PAYMENT_METHODS = new Set<PaymentMethod>([
  "efectivo",
  "debito",
  "credito",
  "mp",
  "cuenta_corriente",
  "mixto",
]);

function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function paymentError(message: string) {
  return { ok: false as const, message };
}

function paymentOk(payment: PaymentInfo) {
  return { ok: true as const, payment };
}

function validateAndNormalizePayment(
  p: any,
  totalRaw: number,
  opts?: { allowShortfall?: boolean }
) {
  if (!p) return paymentError("Falta información de pago");

  const method: PaymentMethod = String(p.method ?? "") as PaymentMethod;
  if (!PAYMENT_METHODS.has(method)) {
    return paymentError("Método de pago inválido");
  }

  const total = roundMoney(totalRaw);
  const total_paid = toNum(p.total_paid ?? p.totalPaid ?? 0, 0);
  const allowShortfall = Boolean(opts?.allowShortfall);
  const shortfallCap = roundMoney(total * OFFLINE_SHORTFALL_CAP_PCT);

  // Aceptamos breakdown viejo con "account" y lo pasamos a "cuenta_corriente"
  const raw = (p.breakdown ?? {}) as any;

  const rawBreakdown: Required<PaymentBreakdown> = {
    cash: roundMoney(toNum(raw.cash ?? 0, 0)),
    debit: roundMoney(toNum(raw.debit ?? 0, 0)),
    credit: roundMoney(toNum(raw.credit ?? 0, 0)),
    mp: roundMoney(toNum(raw.mp ?? 0, 0)),
    cuenta_corriente: roundMoney(toNum(raw.cuenta_corriente ?? raw.account ?? 0, 0)),
  };

  if (Object.values(rawBreakdown).some((v) => v < 0) || total_paid < 0) {
    return paymentError("Los montos de pago no pueden ser negativos");
  }

  const notes = p.notes ? String(p.notes) : undefined;

  if (method !== "mixto") {
    const clean: PaymentBreakdown = {};

    if (method === "efectivo") {
      const cash = roundMoney(rawBreakdown.cash || total_paid);
      const missing = roundMoney(total - cash);
      if (missing > 0.009) {
        if (!allowShortfall || missing > shortfallCap + 0.005) {
          return paymentError("El pago no cubre el total de la venta");
        }
        clean.cash = cash;
        return paymentOk({ method, total_paid: cash, change: 0, breakdown: clean, notes, shortfall: missing });
      }
      const change = roundMoney(cash - total);
      clean.cash = cash;
      return paymentOk({ method, total_paid: cash, change, breakdown: clean, notes });
    }

    const amount =
      method === "debito"
        ? rawBreakdown.debit || total_paid
        : method === "credito"
        ? rawBreakdown.credit || total_paid
        : method === "mp"
        ? rawBreakdown.mp || total_paid
        : rawBreakdown.cuenta_corriente || total_paid;

    const normalizedAmount = roundMoney(amount);
    const diff = roundMoney(total - normalizedAmount); // >0 falta, <0 sobra

    if (Math.abs(diff) > 0.01) {
      if (diff > 0) {
        // Falta plata: solo se tolera en resync offline, y hasta el tope.
        if (!allowShortfall || diff > shortfallCap + 0.005) {
          return paymentError("El monto del pago debe coincidir con el total de la venta");
        }
      } else if (!allowShortfall) {
        // Sobra plata: en una venta en vivo esto sigue siendo un dato mal
        // cargado (no hay concepto de "vuelto" en estos métodos). En resync
        // offline puede pasar legítimamente si el precio bajó — se acepta.
        return paymentError("El monto del pago debe coincidir con el total de la venta");
      }

      if (method === "debito") clean.debit = normalizedAmount;
      if (method === "credito") clean.credit = normalizedAmount;
      if (method === "mp") clean.mp = normalizedAmount;
      if (method === "cuenta_corriente") clean.cuenta_corriente = normalizedAmount;

      return paymentOk({
        method,
        total_paid: normalizedAmount,
        change: 0,
        breakdown: clean,
        notes,
        ...(diff > 0 ? { shortfall: diff } : {}),
      });
    }

    if (method === "debito") clean.debit = total;
    if (method === "credito") clean.credit = total;
    if (method === "mp") clean.mp = total;
    if (method === "cuenta_corriente") clean.cuenta_corriente = total;

    return paymentOk({
      method,
      total_paid: total,
      change: 0,
      breakdown: clean,
      notes,
    });
  }

  const breakdownTotal = roundMoney(
    rawBreakdown.cash +
      rawBreakdown.debit +
      rawBreakdown.credit +
      rawBreakdown.mp +
      rawBreakdown.cuenta_corriente
  );

  const missingMixto = roundMoney(total - breakdownTotal);
  let shortfallMixto: number | undefined;

  if (missingMixto > 0.009) {
    if (!allowShortfall || missingMixto > shortfallCap + 0.005) {
      return paymentError("El pago mixto no cubre el total de la venta");
    }
    shortfallMixto = missingMixto;
  }

  const overpay = shortfallMixto ? 0 : roundMoney(breakdownTotal - total);
  if (overpay > 0.01 && rawBreakdown.cash <= 0) {
    return paymentError("Solo puede haber vuelto cuando una parte del pago es efectivo");
  }
  if (overpay - rawBreakdown.cash > 0.01) {
    return paymentError("El vuelto no puede superar el efectivo recibido");
  }

  const clean: PaymentBreakdown = {};
  if (rawBreakdown.cash > 0) clean.cash = rawBreakdown.cash;
  if (rawBreakdown.debit > 0) clean.debit = rawBreakdown.debit;
  if (rawBreakdown.credit > 0) clean.credit = rawBreakdown.credit;
  if (rawBreakdown.mp > 0) clean.mp = rawBreakdown.mp;
  if (rawBreakdown.cuenta_corriente > 0) clean.cuenta_corriente = rawBreakdown.cuenta_corriente;

  return paymentOk({
    method,
    total_paid: breakdownTotal,
    change: overpay,
    breakdown: clean,
    notes,
    ...(shortfallMixto ? { shortfall: shortfallMixto } : {}),
  });
}

/**
 * Devuelve null si idempotencyKey no existe en sales; el sale_id si ya fue procesada.
 *
 * Sin ventana de tiempo: el filtro `payment->>idempotency_key = …` coincide
 * exactamente con la expresión del índice único `uq_sales_idempotency_key`,
 * así que es una búsqueda por índice sin importar la antigüedad de la venta.
 * (Antes se buscaba con `@>` —que no usa ese índice— limitado a la última
 * hora: un reintento tardío no encontraba la venta ya guardada.)
 */
async function findExistingSale(idempotencyKey: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from("sales")
    .select("id")
    .eq("payment->>idempotency_key", idempotencyKey)
    .limit(1)
    .maybeSingle();
  if (error) {
    // No es fatal: si la venta ya existía, la RPC chocará con el índice único
    // y ese caso se resuelve abajo como "venta ya registrada".
    console.error("Error buscando venta por idempotency_key:", error);
    return null;
  }
  return (data as { id?: string } | null)?.id ?? null;
}

/** Hora de cobro de una venta offline (ISO); null si no es una fecha válida. */
function parseOfflineSoldAt(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 40) return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString();
}

export async function POST(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();

  try {
    // Body ilegible = request mal formado (permanente) → 400, no 500: un 500
    // haría que el cliente lo reintente para siempre como "servidor caído".
    const body: any = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Cuerpo de la venta inválido" }, { status: 400 });
    }

    const bodyStoreId = resolveStoreId(body);
    const bodyRegisterId = body.register_id ?? body.registerId ?? null;
    const register_id = isSupervisor(session) ? bodyRegisterId : (session.register_id ?? null);
    // Cajeros no pueden especificar una sucursal distinta a la de su sesión
    const storeId = isSupervisor(session) ? bodyStoreId : (session.store_id ?? null);

    // Validar y extraer la clave de idempotencia enviada por el cliente.
    // Debe ser un UUID válido; se ignora si no cumple el formato.
    const rawKey = body.idempotency_key;
    const idempotencyKey: string | null =
      typeof rawKey === "string" && UUID_RE.test(rawKey) ? rawKey : null;

    if (!storeId) {
      return NextResponse.json({ error: "store_id es obligatorio" }, { status: 400 });
    }
    const registerMismatch = forbidCashierRegisterMismatch(session, bodyRegisterId);
    if (registerMismatch) return registerMismatch;
    if (!register_id) {
      return NextResponse.json({ error: "register_id es obligatorio (falta caja)" }, { status: 400 });
    }

    // Dedup: si la misma clave ya existe en una venta reciente, devolver la existente.
    // Cubre tanto reintentos por timeout como la cola offline reenviando la misma venta.
    if (idempotencyKey) {
      const existingSaleId = await findExistingSale(idempotencyKey);
      if (existingSaleId) {
        return NextResponse.json({ ok: true, saleId: existingSaleId });
      }
    }

    const rawItems: InItem[] = Array.isArray(body.items) ? body.items : [];
    let items = rawItems
      .map((it) => ({
        product_id: resolveProductId(it),
        quantity: resolveQty(it),
        // unit_price del cliente se ignora — se sobreescribe con el precio de la DB
        unit_price: 0,
        client_unit_price: resolveClientUnitPrice(it),
        source: isScaleBarcodeItem(it) ? "scale_barcode" : null,
      }))
      .filter((it) => it.product_id && it.quantity > 0) as Array<{
      product_id: string;
      quantity: number;
      unit_price: number;
      client_unit_price: number;
      source: "scale_barcode" | null;
    }>;

    if (!items.length) {
      return NextResponse.json({ error: "No hay ítems válidos para registrar la venta" }, { status: 400 });
    }

    // ✅ Siempre consultar precios y estado de la DB — nunca confiar en el cliente
    const productIds = Array.from(new Set(items.map((x) => x.product_id)));
    const nowIso = new Date().toISOString();
    const [{ data: prods, error: prodErr }, { data: offerRows }] = await Promise.all([
      supabaseAdmin
        .from("products")
        .select("id, name, price, active, is_weighted")
        .in("id", productIds),
      supabaseAdmin
        .from("product_offers")
        .select("product_id, store_id, type, value, qty_buy, qty_pay")
        .in("product_id", productIds)
        .eq("is_active", true)
        .lte("starts_at", nowIso)
        .gte("ends_at", nowIso)
        .or(`store_id.eq.${storeId},store_id.is.null`),
    ]);

    if (prodErr) {
      console.error("Error leyendo productos en confirm:", prodErr);
      if (classifyDbError(prodErr) === "permanent") {
        // p. ej. un product_id con formato inválido (22P02): reintentar no sirve.
        return NextResponse.json(
          { error: "La venta contiene productos con datos inválidos" },
          { status: 422 }
        );
      }
      return NextResponse.json({ error: "Error al procesar la venta" }, { status: 500 });
    }

    // Ofertas: store-specific gana sobre global (store_id = null)
    type OfferInfo = {
      type: string;
      value: number;
      qty_buy: number | null;
      qty_pay: number | null;
      storeSpecific: boolean;
    };
    const offerMap = new Map<string, OfferInfo>();
    for (const o of offerRows ?? []) {
      const pid = String(o.product_id);
      const storeSpecific = o.store_id === storeId;
      const prev = offerMap.get(pid);
      if (!prev || storeSpecific) {
        offerMap.set(pid, {
          type: String(o.type),
          value: toNum(o.value),
          qty_buy: o.qty_buy != null ? toNum(o.qty_buy) : null,
          qty_pay: o.qty_pay != null ? toNum(o.qty_pay) : null,
          storeSpecific,
        });
      }
    }

    const effectivePrice = (basePrice: number, pid: string): number => {
      const o = offerMap.get(pid);
      if (!o) return basePrice;
      if (o.type === "fixed_price") return toNum(o.value);
      if (o.type === "percent") return Math.max(0, basePrice * (1 - o.value / 100));
      return basePrice;
    };

    const productMap = new Map<string, { price: number; list_price: number; name: string; is_weighted: boolean }>();
    for (const p of prods ?? []) {
      if (!p.active) {
        return NextResponse.json(
          { error: "La venta contiene productos inactivos" },
          { status: 400 }
        );
      }
      productMap.set(String(p.id), {
        price: effectivePrice(toNum(p.price, 0), String(p.id)),
        list_price: toNum(p.price, 0),
        name: String(p.name ?? ""),
        is_weighted: Boolean(p.is_weighted),
      });
    }

    for (const item of items) {
      if (!productMap.has(item.product_id)) {
        return NextResponse.json(
          { error: "La venta contiene productos no encontrados" },
          { status: 400 }
        );
      }
    }

    // A2: ninguna línea (que no sea de balanza) puede venderse si el producto
    // no tiene precio de lista. Vale igual para ventas en vivo y para ventas
    // offline que se re-sincronizan: 422 = rechazo permanente, la cola offline
    // la manda a "Ventas con error" para revisión, nunca se descarta sola.
    const unpriced: string[] = [];
    for (const it of items) {
      const product = productMap.get(it.product_id)!;
      if (isUnpricedLine({ base_unit_price: product.list_price, source: it.source })) {
        const name = product.name || "Producto sin nombre";
        if (!unpriced.includes(name)) unpriced.push(name);
      }
    }
    if (unpriced.length > 0) {
      return NextResponse.json({ error: unpricedMessage(unpriced), unpriced }, { status: 422 });
    }

    const finalItems: Array<{
      product_id: string;
      quantity: number;
      unit_price: number;
      source?: "scale_barcode";
    }> = [];

    // Acumulador del total esperado, SOLO para validar el pago acá — no es lo
    // que se manda a la RPC. La RPC es la única que aplica la matemática de
    // nxm/second_unit_pct; acá se replica la misma fórmula únicamente para
    // saber cuánto debería cobrarse y así comparar contra total_paid.
    let expectedTotal = 0;

    // Ítems de balanza: precio individual por escaneo, nunca se agrupan ni llevan nxm.
    for (const it of items) {
      if (it.source !== "scale_barcode") continue;
      const product = productMap.get(it.product_id)!;

      if (!product.is_weighted) {
        return NextResponse.json(
          { error: "El precio de balanza solo se acepta para productos pesables" },
          { status: 400 }
        );
      }
      if (it.client_unit_price <= 0 || it.client_unit_price > 10_000_000) {
        return NextResponse.json(
          { error: "Precio de balanza inválido" },
          { status: 400 }
        );
      }

      finalItems.push({
        product_id: it.product_id,
        quantity: 1,
        unit_price: it.client_unit_price,
        source: "scale_barcode",
      });
      expectedTotal += roundMoney(it.client_unit_price);
    }

    // Resto de los ítems: se agrupan por product_id (mismo hardening que la RPC
    // confirm_sale_with_stock) solo para calcular el total esperado — el
    // unit_price que se manda a la RPC es siempre el de LISTA (o el ya resuelto
    // por percent/fixed_price); la RPC es quien aplica el blended de nxm/second_unit_pct.
    const groupedQty = new Map<string, number>();
    for (const it of items) {
      if (it.source === "scale_barcode") continue;
      groupedQty.set(it.product_id, (groupedQty.get(it.product_id) ?? 0) + it.quantity);
    }

    for (const [product_id, quantity] of groupedQty) {
      const product = productMap.get(product_id)!;
      const offer = offerMap.get(product_id);

      const listPrice = product.price;
      let blendedPrice = listPrice;

      // Misma fórmula que confirm_sale_with_stock: unidades facturadas → blended
      // redondeado a 2 decimales. Se usa SOLO para expectedTotal (validación de
      // pago), nunca para el unit_price que viaja en finalItems.
      if (offer && offer.type === "nxm" && offer.qty_buy && offer.qty_pay) {
        const fullGroups = Math.floor(quantity / offer.qty_buy);
        const remainder = quantity - fullGroups * offer.qty_buy;
        const billedUnits = fullGroups * offer.qty_pay + remainder;
        blendedPrice = roundMoney((billedUnits * listPrice) / quantity);
      } else if (offer && offer.type === "second_unit_pct" && offer.value > 0) {
        const fullGroups = Math.floor(quantity / 2);
        const remainder = quantity - fullGroups * 2;
        const billedUnits = fullGroups * (2 - offer.value / 100) + remainder;
        blendedPrice = roundMoney((billedUnits * listPrice) / quantity);
      }

      finalItems.push({ product_id, quantity, unit_price: listPrice });
      expectedTotal += roundMoney(quantity * blendedPrice);
    }

    // Total esperado, solo para validar el pago — la RPC calcula y graba el
    // suyo propio a partir de sus propias líneas (fuente de verdad única).
    const total = roundMoney(expectedTotal);

    if (total <= 0) {
      return NextResponse.json(
        { error: "No se puede confirmar una venta sin importe. Revisá que todos los productos tengan precio." },
        { status: 400 }
      );
    }

    // Ventas reencoladas desde lib/offlineQueue.ts: el precio pudo cambiar
    // (oferta vencida, etc.) entre que se cobró en el local y este resync.
    // Se tolera un faltante hasta el tope — nunca en una confirmación en vivo.
    const offlineResync = body.offline_resync === true;

    const paymentResult = validateAndNormalizePayment(body.payment, total, {
      allowShortfall: offlineResync,
    });
    if (!paymentResult.ok) {
      return NextResponse.json({ error: paymentResult.message }, { status: 400 });
    }
    const payment = paymentResult.payment;

    // Embeber idempotency_key en el JSONB de payment para que quede persistido en sales.
    // La próxima llamada con el mismo key encontrará la venta ya creada sin crear duplicado.
    const paymentWithKey: PaymentInfo | null = payment
      ? {
          ...payment,
          ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
          ...(offlineResync && payment.shortfall
            ? {
                sync_note:
                  "Precio recalculado al sincronizar (oferta vencida u otro cambio de precio): falta " +
                  payment.shortfall.toFixed(2),
              }
            : {}),
        }
      : payment;

    // RPC: confirm_sale_with_stock mete register_id dentro de payment para confirm_sale
    const { data, error } = await supabaseAdmin.rpc("confirm_sale_with_stock", {
      p_store_id: storeId,
      p_items: finalItems,
      p_total: total,
      p_payment: paymentWithKey,
      p_register_id: register_id,
    });

    if (error) {
      console.error("Error en confirm_sale_with_stock:", error);
      const kind = classifyDbError(error);

      if (kind === "duplicate_sale" && idempotencyKey) {
        // La misma venta llegó dos veces a la vez (p. ej. la caja cortó por
        // timeout y el sync la reenvió) y la otra ganó: la RPC chocó contra
        // el índice único y se revirtió entera (no descontó stock). Para el
        // cliente es un éxito: devolver la venta que ya quedó registrada.
        const existingSaleId = await findExistingSale(idempotencyKey);
        if (existingSaleId) {
          return NextResponse.json({ ok: true, saleId: existingSaleId });
        }
      } else if (kind === "permanent") {
        // Dato inválido / validación de la RPC: reintentar la misma venta no
        // lo arregla. 422 → la caja lo muestra al cajero sin vaciar el
        // carrito; el sync lo manda a "Ventas con error" tras 3 intentos.
        return NextResponse.json(
          {
            error:
              "El servidor rechazó la venta por datos inválidos" +
              (error.code ? ` (código ${error.code})` : "") +
              ". Revisá los productos o avisá al supervisor.",
          },
          { status: 422 }
        );
      }

      // Pasajero (o duplicado que no se pudo releer): 500 → el cliente reintenta.
      return NextResponse.json({ error: "Error al registrar la venta" }, { status: 500 });
    }

    const saleId = data as string | null;

    // seguridad extra: si por algún motivo no se guardó register_id en sales, lo aseguramos
    if (saleId && register_id) {
      await supabaseAdmin.from("sales").update({ register_id }).eq("id", saleId);
    }

    // Fase 2.2b: venta offline sincronizada → se guarda la hora real de cobro
    // para asignarla al turno de caja correcto. La base la acota (no más de 7
    // días antes de sincronizar ni en el futuro); fuera de rango se ignora y la
    // venta queda con la hora de sincronización. No afecta la venta ya guardada.
    const offlineSoldAt = offlineResync ? parseOfflineSoldAt((body as { offline_sold_at?: unknown }).offline_sold_at) : null;
    if (saleId && offlineSoldAt) {
      const { error: soldAtError } = await supabaseAdmin
        .from("sales")
        .update({ offline_sold_at: offlineSoldAt })
        .eq("id", saleId)
        .is("offline_sold_at", null);
      if (soldAtError) console.warn("offline_sold_at ignorado:", soldAtError.message);
    }

    return NextResponse.json({ ok: true, saleId });
  } catch (e: any) {
    console.error("Error inesperado en /api/pos/confirm:", e);
    return NextResponse.json({ error: "Error inesperado al registrar la venta" }, { status: 500 });
  }
}
