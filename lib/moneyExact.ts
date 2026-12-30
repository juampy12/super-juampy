// Fase 8.1 — Aritmética monetaria exacta.
//
// Todos los importes se calculan en CENTAVOS ENTEROS con BigInt y una única
// regla de redondeo: a 2 decimales, mitad hacia arriba (para importes ≥ 0 es
// exactamente lo que hace `round(numeric, 2)` en PostgreSQL). Así el carrito,
// la API y `pos_confirm_sale` llegan siempre al mismo centavo.
//
// Unidades de entrada (todas se validan y se pasan a enteros):
//   - precio:     pesos con hasta 2 decimales      → centavos
//   - cantidad:   hasta 3 decimales (gramos)       → milésimas
//   - porcentaje: hasta 4 decimales (ej. 12,5 %)   → diezmilésimas
//
// No hay tolerancias: si un valor no entra exacto en esas escalas, se rechaza.

const QTY_SCALE = BigInt(1000); // milésimas
const PCT_SCALE = BigInt(10000); // diezmilésimas de punto porcentual
const HUNDRED_PCT = BigInt(100) * PCT_SCALE; // 100 % en diezmilésimas

export class MoneyInputError extends Error {}

/**
 * Convierte un decimal a entero en la escala dada, con validación ESTRICTA (sin tolerancias):
 * se trabaja sobre los dígitos escritos, nunca sobre la representación binaria.
 *   - Acepta: "1096.35", "10.500" (ceros de más a la derecha), "1096,35" (coma decimal), números JS
 *     cuya representación más corta tiene ≤ `decimals` decimales significativos (1096.35, 0.255).
 *   - Rechaza: texto vacío, espacios, signos raros, notación exponencial (1e-7), NaN/Infinity y
 *     cualquier dígito distinto de cero más allá de la escala (10000.004 con escala 2).
 */
function toScaled(value: number | string, decimals: number, what: string): bigint {
  let text: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new MoneyInputError(`${what} inválido`);
    text = String(value); // representación decimal más corta que identifica al número
  } else if (typeof value === "string") {
    text = value.trim().replace(",", ".");
  } else {
    throw new MoneyInputError(`${what} inválido`);
  }
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) throw new MoneyInputError(`${what} inválido`);
  const [, sign, intPart, fracRaw = ""] = m;
  const frac = fracRaw.replace(/0+$/, ""); // "10.500" → "10.5"
  if (frac.length > decimals) throw new MoneyInputError(`${what} con más de ${decimals} decimales`);
  const digits = BigInt(intPart + frac.padEnd(decimals, "0"));
  return sign === "-" ? -digits : digits;
}

export const toCents = (pesos: number | string): bigint => toScaled(pesos, 2, "Importe");
export const toQtyMilli = (qty: number | string): bigint => toScaled(qty, 3, "Cantidad");
export const toPctScaled = (pct: number | string): bigint => toScaled(pct, 4, "Porcentaje");

/** División entera con redondeo a la mitad hacia arriba (num ≥ 0, den > 0). */
export function divRoundHalfUp(num: bigint, den: bigint): bigint {
  if (den <= BigInt(0)) throw new MoneyInputError("Divisor inválido");
  if (num < BigInt(0)) return -divRoundHalfUp(-num, den);
  return (BigInt(2) * num + den) / (BigInt(2) * den);
}

export const centsToNumber = (cents: bigint): number => Number(cents) / 100;

export type ExactOffer =
  | { type: "nxm"; qtyBuy: number; qtyPay: number }
  | { type: "second_unit_pct"; pct: number }
  | null
  | undefined;

/** Precio unitario con descuento porcentual: round(precio × (1 − pct/100), 2). */
export function percentUnitCents(priceCents: bigint, pct: number | string): bigint {
  const p = toPctScaled(pct);
  if (p < BigInt(0) || p > HUNDRED_PCT) throw new MoneyInputError("Porcentaje fuera de rango");
  return divRoundHalfUp(priceCents * (HUNDRED_PCT - p), HUNDRED_PCT);
}

/**
 * Importe de una línea agrupada por producto, igual que `pos_confirm_sale`:
 *   nxm:             round((grupos × qty_pay + resto) × precio, 2)
 *   second_unit_pct: round((grupos × (2 − pct/100) + resto) × precio, 2)
 *   sin promoción:   round(cantidad × precio, 2)
 */
export function lineSubtotalCents(priceCents: bigint, qty: number | string, offer?: ExactOffer): bigint {
  const q = toQtyMilli(qty);
  if (q <= BigInt(0)) throw new MoneyInputError("Cantidad inválida");
  if (priceCents < BigInt(0)) throw new MoneyInputError("Precio inválido");

  if (offer && offer.type === "nxm" && offer.qtyBuy > 0 && offer.qtyPay > 0) {
    const groupSize = BigInt(offer.qtyBuy) * QTY_SCALE;
    const full = q / groupSize; // división entera = floor (q ≥ 0)
    const rem = q - full * groupSize;
    const billedMilli = full * BigInt(offer.qtyPay) * QTY_SCALE + rem;
    return divRoundHalfUp(billedMilli * priceCents, QTY_SCALE);
  }

  if (offer && offer.type === "second_unit_pct") {
    const p = toPctScaled(offer.pct);
    if (p > BigInt(0)) {
      if (p > HUNDRED_PCT) throw new MoneyInputError("Porcentaje fuera de rango");
      const pair = BigInt(2) * QTY_SCALE;
      const full = q / pair;
      const rem = q - full * pair;
      // facturado = grupos × (2 − pct/100) + resto, expresado sobre QTY_SCALE × 100 % :
      const billedScaled = full * (BigInt(2) * HUNDRED_PCT - p) * QTY_SCALE + rem * HUNDRED_PCT;
      return divRoundHalfUp(billedScaled * priceCents, QTY_SCALE * HUNDRED_PCT);
    }
  }

  return divRoundHalfUp(q * priceCents, QTY_SCALE);
}

/** Suma exacta de importes en centavos. */
export const sumCents = (values: bigint[]): bigint => values.reduce((a, b) => a + b, BigInt(0));

/** Precio medio por unidad para MOSTRAR (no se usa para cobrar): round(importe / cantidad, 2). */
export function displayUnitCents(subtotalCents: bigint, qty: number | string): bigint {
  const q = toQtyMilli(qty);
  if (q <= BigInt(0)) return BigInt(0);
  return divRoundHalfUp(subtotalCents * QTY_SCALE, q);
}

/** Comodidad para código que trabaja en pesos: importe de línea en pesos (exacto a 2 decimales). */
export function lineSubtotal(price: number | string, qty: number | string, offer?: ExactOffer): number {
  return centsToNumber(lineSubtotalCents(toCents(price), qty, offer));
}
