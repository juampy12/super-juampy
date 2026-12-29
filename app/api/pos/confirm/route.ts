import { NextResponse } from "next/server";
import { checkRegisterActive } from "@/lib/employeeAccess";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  EmployeeAccessUnavailable,
  forbidCashierRegisterMismatch,
  getSessionFromRequest,
  isSupervisor,
  unauthorized,
} from "@/lib/session";
import { classifyDbError } from "@/lib/posConfirmErrors";
import { isUnpricedLine, unpricedMessage } from "@/lib/unpricedItems";
import { centsToNumber, lineSubtotalCents, MoneyInputError, percentUnitCents, toCents, toQtyMilli, type ExactOffer } from "@/lib/moneyExact";
import { saleRequestHash } from "@/lib/saleHash";
import { acceptableListPrices, isPriceVerified, OFFLINE_PRICE_WINDOW_MS, type PriceLogRow } from "@/lib/offlinePricing";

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
  // Fase 8.1: en ventas offline, el pago tal como lo declaró la caja (lo que
  // efectivamente se cobró y se dio de vuelto). Nunca se reescribe: si difiere
  // del recalculado, la venta queda para revisión autorizada.
  declared?: { method: string; total_paid: number | null; change: number | null; breakdown: Record<string, number> };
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

// Copia fiel (solo números) del pago que mandó la caja, para conservarlo en ventas offline.
function declaredPayment(raw: unknown): NonNullable<PaymentInfo["declared"]> {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown): number | null => {
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
    return null;
  };
  const breakdown: Record<string, number> = {};
  const rawBreakdown = obj.breakdown && typeof obj.breakdown === "object" ? (obj.breakdown as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries(rawBreakdown)) {
    const n = num(v);
    if (n !== null) breakdown[k] = n;
  }
  return { method: typeof obj.method === "string" ? obj.method : "", total_paid: num(obj.total_paid ?? obj.totalPaid), change: num(obj.change), breakdown };
}

function paymentOk(payment: PaymentInfo) {
  return { ok: true as const, payment };
}

// Fase 8.1: toda la validación del pago se hace en CENTAVOS ENTEROS. Las
// reglas son las mismas de antes; solo cambia que no hay coma flotante ni
// umbrales del tipo "> 0.009": un centavo de diferencia es un centavo.
const payCents = (x: number): bigint => BigInt(Math.round(roundMoney(x) * 100));
const fromCents = (c: bigint): number => Number(c) / 100;

function validateAndNormalizePayment(
  p: any,
  totalRaw: number,
  opts?: { allowShortfall?: boolean; unlimitedShortfall?: boolean }
) {
  if (!p) return paymentError("Falta información de pago");

  const method: PaymentMethod = String(p.method ?? "") as PaymentMethod;
  if (!PAYMENT_METHODS.has(method)) {
    return paymentError("Método de pago inválido");
  }

  const totalC = payCents(totalRaw);
  const totalPaidRaw = toNum(p.total_paid ?? p.totalPaid ?? 0, 0);
  const allowShortfall = Boolean(opts?.allowShortfall);
  // Fase 4: en una venta offline ya cobrada el faltante no se rechaza (la
  // venta queda marcada para conciliar); en vivo el tope sigue igual.
  // Tope = 10 % del total, redondeado al centavo (mitad hacia arriba).
  const capC: bigint | null = opts?.unlimitedShortfall
    ? null
    : (totalC * BigInt(Math.round(OFFLINE_SHORTFALL_CAP_PCT * 100)) * BigInt(2) + BigInt(100)) / BigInt(200);
  const overCap = (missingC: bigint) => capC !== null && missingC > capC;

  // Aceptamos breakdown viejo con "account" y lo pasamos a "cuenta_corriente"
  const raw = (p.breakdown ?? {}) as any;

  const rb = {
    cash: payCents(toNum(raw.cash ?? 0, 0)),
    debit: payCents(toNum(raw.debit ?? 0, 0)),
    credit: payCents(toNum(raw.credit ?? 0, 0)),
    mp: payCents(toNum(raw.mp ?? 0, 0)),
    cuenta_corriente: payCents(toNum(raw.cuenta_corriente ?? raw.account ?? 0, 0)),
  };
  const totalPaidC = payCents(totalPaidRaw);

  if (Object.values(rb).some((v) => v < BigInt(0)) || totalPaidC < BigInt(0)) {
    return paymentError("Los montos de pago no pueden ser negativos");
  }

  const notes = p.notes ? String(p.notes) : undefined;

  if (method !== "mixto") {
    const clean: PaymentBreakdown = {};

    if (method === "efectivo") {
      const cashC = rb.cash > BigInt(0) ? rb.cash : totalPaidC;
      const missingC = totalC - cashC;
      if (missingC > BigInt(0)) {
        if (!allowShortfall || overCap(missingC)) {
          return paymentError("El pago no cubre el total de la venta");
        }
        clean.cash = fromCents(cashC);
        return paymentOk({ method, total_paid: fromCents(cashC), change: 0, breakdown: clean, notes, shortfall: fromCents(missingC) });
      }
      clean.cash = fromCents(cashC);
      return paymentOk({ method, total_paid: fromCents(cashC), change: fromCents(cashC - totalC), breakdown: clean, notes });
    }

    const fromBreakdown =
      method === "debito" ? rb.debit
        : method === "credito" ? rb.credit
        : method === "mp" ? rb.mp
        : rb.cuenta_corriente;
    const amountC = fromBreakdown > BigInt(0) ? fromBreakdown : totalPaidC;

    if (p.total_paid != null && totalPaidC !== amountC) {
      return paymentError("El importe declarado y el desglose del medio de pago no coinciden");
    }
    const diffC = totalC - amountC; // >0 falta, <0 sobra

    if (diffC !== BigInt(0)) {
      if (diffC > BigInt(0)) {
        // Falta plata: solo se tolera en resync offline, y hasta el tope.
        if (!allowShortfall || overCap(diffC)) {
          return paymentError("El monto del pago debe coincidir con el total de la venta");
        }
      } else if (!allowShortfall) {
        // Sobra plata: en una venta en vivo esto sigue siendo un dato mal
        // cargado (no hay concepto de "vuelto" en estos métodos). En resync
        // offline puede pasar legítimamente si el precio bajó — se acepta
        // tal como se cobró (la base lo deja para conciliar).
        return paymentError("El monto del pago debe coincidir con el total de la venta");
      }

      const amount = fromCents(amountC);
      if (method === "debito") clean.debit = amount;
      if (method === "credito") clean.credit = amount;
      if (method === "mp") clean.mp = amount;
      if (method === "cuenta_corriente") clean.cuenta_corriente = amount;

      return paymentOk({
        method,
        total_paid: amount,
        change: 0,
        breakdown: clean,
        notes,
        ...(diffC > BigInt(0) ? { shortfall: fromCents(diffC) } : {}),
      });
    }

    const total = fromCents(totalC);
    if (method === "debito") clean.debit = total;
    if (method === "credito") clean.credit = total;
    if (method === "mp") clean.mp = total;
    if (method === "cuenta_corriente") clean.cuenta_corriente = total;

    return paymentOk({ method, total_paid: total, change: 0, breakdown: clean, notes });
  }

  const breakdownC = rb.cash + rb.debit + rb.credit + rb.mp + rb.cuenta_corriente;
  const missingMixtoC = totalC - breakdownC;
  let shortfallMixtoC: bigint | null = null;

  if (missingMixtoC > BigInt(0)) {
    if (!allowShortfall || overCap(missingMixtoC)) {
      return paymentError("El pago mixto no cubre el total de la venta");
    }
    shortfallMixtoC = missingMixtoC;
  }

  const overpayC = shortfallMixtoC !== null ? BigInt(0) : breakdownC - totalC;
  if (overpayC > BigInt(0) && rb.cash <= BigInt(0)) {
    return paymentError("Solo puede haber vuelto cuando una parte del pago es efectivo");
  }
  if (overpayC > rb.cash) {
    return paymentError("El vuelto no puede superar el efectivo recibido");
  }

  const clean: PaymentBreakdown = {};
  if (rb.cash > BigInt(0)) clean.cash = fromCents(rb.cash);
  if (rb.debit > BigInt(0)) clean.debit = fromCents(rb.debit);
  if (rb.credit > BigInt(0)) clean.credit = fromCents(rb.credit);
  if (rb.mp > BigInt(0)) clean.mp = fromCents(rb.mp);
  if (rb.cuenta_corriente > BigInt(0)) clean.cuenta_corriente = fromCents(rb.cuenta_corriente);

  return paymentOk({
    method,
    total_paid: fromCents(breakdownC),
    change: fromCents(overpayC > BigInt(0) ? overpayC : BigInt(0)),
    breakdown: clean,
    notes,
    ...(shortfallMixtoC !== null ? { shortfall: fromCents(shortfallMixtoC) } : {}),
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
type ExistingSale = { id: string; store_id: string | null; register_id: string | null; request_hash: string | null; status: string; total: number | string };

async function findExistingSaleRow(idempotencyKey: string): Promise<ExistingSale | null> {
  const { data, error } = await supabaseAdmin
    .from("sales")
    .select("id, store_id, register_id, request_hash, status, total")
    .eq("payment->>idempotency_key", idempotencyKey)
    .limit(1)
    .maybeSingle();
  if (error) {
    // No es fatal: si la venta ya existía, la RPC chocará con el índice único
    // y ese caso se resuelve abajo como "venta ya registrada".
    console.error("Error buscando venta por idempotency_key:", error);
    return null;
  }
  return (data as ExistingSale | null) ?? null;
}

/** Fase 4.1: la misma clave solo vale para la misma venta (sucursal, caja y contenido). */
function keyReused(existing: ExistingSale, storeId: string, registerId: string, hash: string): boolean {
  return (
    existing.store_id !== storeId ||
    existing.register_id !== registerId ||
    (existing.request_hash !== null && existing.request_hash !== hash)
  );
}
const KEY_REUSED_MSG = "Esa clave de venta ya corresponde a otra venta (otra caja, sucursal o contenido). La venta no se registró.";

/**
 * Fase 4.1: estado de una venta por su clave, para recuperar una confirmación
 * cuyo resultado no se conoce (se recargó la página mientras confirmaba).
 * GET /api/pos/confirm?idempotency_key=<uuid>
 */
export async function GET(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();
  const key = new URL(req.url).searchParams.get("idempotency_key") ?? "";
  if (!UUID_RE.test(key)) return NextResponse.json({ error: "Clave inválida" }, { status: 400 });
  const row = await findExistingSaleRow(key);
  if (!row) return NextResponse.json({ found: false });
  if (!isSupervisor(session) && (row.store_id !== session.store_id || row.register_id !== session.register_id)) {
    return NextResponse.json({ found: false, other_register: true });
  }
  return NextResponse.json({ found: true, saleId: row.id, status: row.status, total: Number(row.total) });
}

const OFFLINE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Hora de cobro de una venta offline (ISO); null si no es una fecha válida. */
function parseOfflineSoldAt(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 40) return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString();
}

export async function POST(req: Request) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return unauthorized();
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
    const idempotencyKey = body.idempotency_key;
    if (typeof idempotencyKey !== "string" || !UUID_RE.test(idempotencyKey)) {
      return NextResponse.json({ error: "La venta requiere una clave válida. Actualizá el POS antes de volver a cobrar." }, { status: 422 });
    }

    if (!storeId) {
      return NextResponse.json({ error: "store_id es obligatorio" }, { status: 400 });
    }
    const registerMismatch = forbidCashierRegisterMismatch(session, bodyRegisterId);
    if (registerMismatch) return registerMismatch;
    if (!register_id) {
      return NextResponse.json({ error: "register_id es obligatorio (falta caja)" }, { status: 400 });
    }

    const rawItems: InItem[] = Array.isArray(body.items) ? body.items : [];
    if (rawItems.some((it) => !it || typeof it !== "object"
      || !UUID_RE.test(resolveProductId(it) ?? "")
      || resolveQty(it) <= 0 || resolveQty(it) > 10_000_000)) {
      return NextResponse.json({ error: "La venta contiene una línea inválida. Revisá los productos y cantidades." }, { status: 422 });
    }
    // Fase 4.1: huella del contenido (sucursal, caja, líneas y pago), calculada acá.
    const requestHash = saleRequestHash({ store_id: storeId, register_id: register_id as string, items: rawItems as Array<Record<string, unknown>>, payment: (body as { payment?: unknown }).payment });

    // Dedup: si la misma clave ya existe, devolver la existente — solo si es la
    // MISMA venta. Cubre reintentos por timeout y la cola offline reenviando.
    if (idempotencyKey) {
      const existing = await findExistingSaleRow(idempotencyKey);
      if (existing) {
        if (keyReused(existing, storeId, register_id as string, requestHash)) {
          return NextResponse.json({ error: KEY_REUSED_MSG, key_reused: true }, { status: 409 });
        }
        return NextResponse.json({ ok: true, saleId: existing.id, duplicate: true, status: existing.status });
      }
    }

    // Fase 7B: no se registran ventas en una caja o sucursal desactivada, ni en
    // una caja de otra sucursal (la base no lo controla). Va después del dedup:
    // una venta que ya se había guardado se sigue reconociendo como tal.
    const regCheck = await checkRegisterActive(storeId, register_id as string);
    if (!regCheck.ok) {
      return NextResponse.json({ error: regCheck.error }, { status: regCheck.transient ? 503 : 403 });
    }

    let items = rawItems
      .map((it) => ({
        product_id: resolveProductId(it),
        quantity: resolveQty(it),
        // unit_price del cliente se ignora — se sobreescribe con el precio de la DB
        unit_price: 0,
        client_unit_price: resolveClientUnitPrice(it),
        // Precio de lista que tenía la caja al cobrar (sin promoción).
        client_base_price: toNum((it as { base_unit_price?: unknown }).base_unit_price ?? resolveClientUnitPrice(it), 0),
        source: isScaleBarcodeItem(it) ? "scale_barcode" : null,
      }))
      .filter((it) => it.product_id && it.quantity > 0) as Array<{
      product_id: string;
      quantity: number;
      unit_price: number;
      client_unit_price: number;
      client_base_price: number;
      source: "scale_barcode" | null;
    }>;

    if (!items.length) {
      return NextResponse.json({ error: "No hay ítems válidos para registrar la venta" }, { status: 400 });
    }

    // Fase 4: venta offline reenviada desde la cola. Las ofertas se evalúan a
    // la hora en que se cobró (si es creíble: últimos 7 días), no a la de
    // sincronizar. La base vuelve a validar esa hora y el turno/día.
    // Fase 4.1: una venta solo se trata como offline si trae su clave; sin clave,
    // offline_resync: true se ignora y rigen las reglas en vivo. Las cajas con
    // la versión anterior de la app mandan la clave pero no la hora de cobro:
    // esas ventas se aceptan (ya se cobraron) pero SIEMPRE quedan para revisar
    // ("sin_hora_de_cobro"), así offline_resync nunca saltea las reglas en silencio.
    const declaredSoldAtRaw = parseOfflineSoldAt((body as { offline_sold_at?: unknown }).offline_sold_at);
    const offlineResync = (body as { offline_resync?: unknown }).offline_resync === true && !!idempotencyKey;
    const declaredSoldAt = offlineResync ? declaredSoldAtRaw : null;
    const declaredMs = declaredSoldAt ? Date.parse(declaredSoldAt) : NaN;
    const pricedAtIso =
      Number.isFinite(declaredMs) && declaredMs <= Date.now() + 5 * 60_000 && declaredMs >= Date.now() - OFFLINE_WINDOW_MS
        ? declaredSoldAt!
        : new Date().toISOString();
    const reviewReasons: string[] = [];
    if (offlineResync && !declaredSoldAtRaw) reviewReasons.push("sin_hora_de_cobro");

    // ✅ Siempre consultar precios y estado de la DB — nunca confiar en el cliente
    const productIds = Array.from(new Set(items.map((x) => x.product_id)));
    const nowIso = pricedAtIso;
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
      // Fase 8.1: exacto, igual que products_with_stock / pos_catalog_page (round(precio × (1 − %/100), 2)).
      if (o.type === "percent") return centsToNumber(percentUnitCents(toCents(basePrice), Math.min(Math.max(o.value, 0), 100)));
      return basePrice;
    };

    const productMap = new Map<string, { price: number; list_price: number; name: string; is_weighted: boolean }>();
    for (const p of prods ?? []) {
      if (!p.active) {
        if (!offlineResync) {
          return NextResponse.json(
            { error: "La venta contiene productos inactivos" },
            { status: 400 }
          );
        }
        // Venta offline ya cobrada: se registra igual y se marca para conciliar.
        if (!reviewReasons.includes("producto_inactivo")) reviewReasons.push("producto_inactivo");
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

    for (const item of items) {
      const { is_weighted } = productMap.get(item.product_id)!;
      const quantity = item.quantity;
      const valid = item.source === "scale_barcode"
        ? quantity === 1
        : is_weighted
          ? (() => { try { toQtyMilli(quantity); return true; } catch { return false; } })()
          : Number.isInteger(quantity);
      if (!valid) {
        return NextResponse.json({ error: "La cantidad no es válida para el tipo de producto." }, { status: 422 });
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
      reference_unit_price?: number;
      source?: "scale_barcode";
    }> = [];

    // Fase 4.1 — ventas offline: el importe de la venta es el que se COBRÓ
    // (precio de lista que tenía la caja), verificado contra los precios que el
    // producto tuvo de verdad en los 7 días previos al cobro. El precio vigente
    // al sincronizar se guarda aparte como referencia, con la diferencia.
    let acceptableByProduct = new Map<string, Set<number>>();
    if (offlineResync) {
      const soldAt = new Date(pricedAtIso);
      const { data: logRows } = (await supabaseAdmin
        .from("product_price_log")
        .select("product_id, created_at, old_price, new_price")
        .in("product_id", productIds)
        .gte("created_at", new Date(soldAt.getTime() - OFFLINE_PRICE_WINDOW_MS).toISOString())
        .order("created_at", { ascending: true })
        .limit(1000)) as { data: Array<PriceLogRow & { product_id: string }> | null };
      const byProduct = new Map<string, PriceLogRow[]>();
      for (const l of logRows ?? []) {
        const arr = byProduct.get(l.product_id) ?? [];
        arr.push({ created_at: l.created_at, old_price: l.old_price === null ? null : Number(l.old_price), new_price: Number(l.new_price) });
        byProduct.set(l.product_id, arr);
      }
      acceptableByProduct = new Map(
        productIds.map((pid) => [pid, acceptableListPrices(productMap.get(pid)?.list_price ?? 0, byProduct.get(pid) ?? [], soldAt)]),
      );
    }
    // Fase 8.1: totales en centavos enteros (sin coma flotante).
    let referenceTotalCents = BigInt(0);

    // Acumulador del total esperado, SOLO para validar el pago acá — no es lo
    // que se manda a la RPC. La RPC es la única que aplica la matemática de
    // nxm/second_unit_pct; acá se replica la misma fórmula únicamente para
    // saber cuánto debería cobrarse y así comparar contra total_paid.
    let expectedTotalCents = BigInt(0);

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
      let scaleCents: bigint | null = null;
      try { scaleCents = toCents(it.client_unit_price); } catch { scaleCents = null; }
      if (scaleCents === null || it.client_unit_price <= 0 || it.client_unit_price > 10_000_000) {
        return NextResponse.json(
          { error: "Precio de balanza inválido" },
          { status: 400 }
        );
      }

      finalItems.push({
        product_id: it.product_id,
        quantity: 1,
        unit_price: it.client_unit_price,
        ...(offlineResync ? { reference_unit_price: it.client_unit_price } : {}),
        source: "scale_barcode",
      });
      expectedTotalCents += scaleCents;
      referenceTotalCents += scaleCents;
    }

    // Resto de los ítems: se agrupan por product_id (mismo hardening que la RPC
    // confirm_sale_with_stock) solo para calcular el total esperado — el
    // unit_price que se manda a la RPC es siempre el de LISTA (o el ya resuelto
    // por percent/fixed_price); la RPC es quien aplica el blended de nxm/second_unit_pct.
    const groupedQty = new Map<string, number>();
    const clientBase = new Map<string, number>();
    for (const it of items) {
      if (it.source === "scale_barcode") continue;
      groupedQty.set(it.product_id, (groupedQty.get(it.product_id) ?? 0) + it.quantity);
      if (!clientBase.has(it.product_id)) clientBase.set(it.product_id, it.client_base_price);
    }

    // Fase 8.1: mismo cálculo que pos_confirm_sale, en centavos enteros
    // (lib/moneyExact.ts). Antes se redondeaba con coma flotante y algunas
    // promociones daban un centavo distinto que la base → la venta se rechazaba.
    const exactOffer = (offer: OfferInfo | undefined): ExactOffer => {
      if (offer && offer.type === "nxm" && offer.qty_buy && offer.qty_pay) {
        return { type: "nxm", qtyBuy: offer.qty_buy, qtyPay: offer.qty_pay };
      }
      if (offer && offer.type === "second_unit_pct" && offer.value > 0) {
        return { type: "second_unit_pct", pct: offer.value };
      }
      return null;
    };
    const lineTotalCents = (unitPrice: number, quantity: number, offer: OfferInfo | undefined): bigint =>
      lineSubtotalCents(toCents(unitPrice), quantity, exactOffer(offer));

    for (const [product_id, quantity] of groupedQty) {
      const product = productMap.get(product_id)!;
      const offer = offerMap.get(product_id);

      // Referencia del servidor: precio vigente (con las ofertas de la hora de cobro).
      const referencePrice = product.price;
      let chargedPrice = referencePrice;
      if (offlineResync) {
        const base = clientBase.get(product_id) ?? 0;
        let baseInCents = true;
        try { toCents(base); } catch { baseInCents = false; }
        if (base > 0 && base <= 10_000_000 && baseInCents) {
          // Lo cobrado: el precio de lista de la caja, con la misma oferta por % o precio fijo.
          chargedPrice = effectivePrice(base, product_id);
          if (!isPriceVerified(base, acceptableByProduct.get(product_id) ?? new Set())) {
            if (!reviewReasons.includes("precio_no_verificado")) reviewReasons.push("precio_no_verificado");
          }
        } else if (!reviewReasons.includes("precio_no_verificado")) {
          // La caja no informó un precio usable: se usa el del servidor y se revisa.
          reviewReasons.push("precio_no_verificado");
        }
      }

      finalItems.push({
        product_id,
        quantity,
        unit_price: chargedPrice,
        ...(offlineResync ? { reference_unit_price: referencePrice } : {}),
      });
      try {
        expectedTotalCents += lineTotalCents(chargedPrice, quantity, offer);
        referenceTotalCents += lineTotalCents(referencePrice, quantity, offer);
      } catch (e) {
        if (e instanceof MoneyInputError) {
          return NextResponse.json({ error: "La venta contiene un importe o cantidad inválidos. Revisá el carrito." }, { status: 422 });
        }
        throw e;
      }
    }

    // Total esperado, solo para validar el pago — la RPC calcula y graba el
    // suyo propio a partir de sus propias líneas (fuente de verdad única).
    const total = centsToNumber(expectedTotalCents);

    if (total < 0) {
      return NextResponse.json(
        { error: "No se puede confirmar una venta sin importe. Revisá que todos los productos tengan precio." },
        { status: 400 }
      );
    }

    // Ventas reencoladas desde lib/offlineQueue.ts: el precio pudo cambiar
    // entre que se cobró en el local y este resync. Se acepta el faltante (la
    // venta ya se cobró) y queda marcada para conciliar — nunca en vivo.
    const paymentResult = validateAndNormalizePayment(body.payment, total, {
      allowShortfall: offlineResync,
      unlimitedShortfall: offlineResync,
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
          ...(offlineResync ? { declared: declaredPayment((body as { payment?: unknown }).payment) } : {}),
          ...(offlineResync && payment.shortfall
            ? {
                sync_note:
                  "Precio recalculado al sincronizar (oferta vencida u otro cambio de precio): falta " +
                  payment.shortfall.toFixed(2),
              }
            : {}),
        }
      : payment;

    if (offlineResync && payment?.shortfall && !reviewReasons.includes("pago_incompleto")) {
      reviewReasons.push("pago_incompleto");
    }
    const clientTotal = Number(body.total ?? NaN);

    // Fase 4: venta, ítems, pago, movimientos de stock, hora offline y marca
    // de conciliación en UNA transacción (pos_confirm_sale). La misma clave de
    // idempotencia nunca crea dos ventas, aunque lleguen a la vez.
    const { data, error } = await supabaseAdmin.rpc("pos_confirm_sale", {
      p_store_id: storeId,
      p_register_id: register_id,
      p_items: finalItems,
      p_total: total,
      p_payment: paymentWithKey,
      p_idempotency_key: idempotencyKey,
      p_offline: offlineResync,
      p_declared_sold_at: declaredSoldAt,
      p_client_total: offlineResync && Number.isFinite(clientTotal) ? roundMoney(clientTotal) : null,
      p_review_reasons: reviewReasons.length ? reviewReasons : null,
      p_request_hash: requestHash,
      p_reference_total: offlineResync ? centsToNumber(referenceTotalCents) : null,
    });

    if (error) {
      console.error("Error en pos_confirm_sale:", error);
      const kind = classifyDbError(error);

      if (String(error.message ?? "").startsWith("precio_cambio:")) {
        return NextResponse.json({ error: "El importe cambió durante el cobro. Revisá el carrito." }, { status: 409 });
      }
      if (String(error.message ?? "").startsWith("clave_reutilizada")) {
        return NextResponse.json({ error: KEY_REUSED_MSG, key_reused: true }, { status: 409 });
      }
      if (kind === "duplicate_sale" && idempotencyKey) {
        const existing = await findExistingSaleRow(idempotencyKey);
        if (existing) {
          if (keyReused(existing, storeId, register_id as string, requestHash)) {
            return NextResponse.json({ error: KEY_REUSED_MSG, key_reused: true }, { status: 409 });
          }
          return NextResponse.json({ ok: true, saleId: existing.id, duplicate: true, status: existing.status });
        }
      } else if (kind === "permanent") {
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
      return NextResponse.json({ error: "Error al registrar la venta" }, { status: 500 });
    }

    const row = (Array.isArray(data) ? data[0] : data) as
      | { sale_id: string; duplicate: boolean; total: number | string; offline_review: string | null; review_reasons: string[] | null }
      | undefined;
    if (!row?.sale_id) {
      return NextResponse.json({ error: "Error al registrar la venta" }, { status: 500 });
    }

    return NextResponse.json({
      ok: true,
      saleId: row.sale_id,
      duplicate: row.duplicate === true,
      offline_review: row.offline_review,
      review_reasons: row.review_reasons ?? [],
    });
  } catch (e: any) {
    if (e instanceof EmployeeAccessUnavailable) {
      return NextResponse.json({ error: e.message }, { status: 503 });
    }
    console.error("Error inesperado en /api/pos/confirm:", e);
    return NextResponse.json({ error: "Error inesperado al registrar la venta" }, { status: 500 });
  }
}
