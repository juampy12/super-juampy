// Fase 4.1 — Verificación de precios de ventas offline.
//
// Una caja sin conexión cobra con los precios de su copia local de productos
// (puede tener horas o días). El servidor no acepta cualquier precio que mande
// el navegador: lo compara con los precios que el producto TUVO de verdad en
// la ventana de tiempo de la copia (por defecto, 7 días antes del cobro),
// según el historial de precios (product_price_log, fase 3).

export type PriceLogRow = { created_at: string; old_price: number | null; new_price: number };

export const OFFLINE_PRICE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const cents = (n: number) => Math.round(n * 100);

/**
 * Precios de lista (en centavos) que el producto tuvo entre `soldAt - window`
 * y `soldAt`. `logs` = historial del producto (cualquier orden). `current` =
 * precio actual. Si no hay historial (datos anteriores a la fase 3), solo se
 * puede confirmar el precio actual.
 */
export function acceptableListPrices(current: number, logs: PriceLogRow[], soldAt: Date, windowMs = OFFLINE_PRICE_WINDOW_MS): Set<number> {
  const out = new Set<number>();
  const sold = soldAt.getTime();
  const from = sold - windowMs;
  const sorted = [...logs].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const before = sorted.filter((l) => Date.parse(l.created_at) <= sold);
  const after = sorted.filter((l) => Date.parse(l.created_at) > sold);

  // Precio vigente al cobrar.
  if (before.length > 0) out.add(cents(before[before.length - 1].new_price));
  else if (after.length > 0 && after[0].old_price !== null) out.add(cents(after[0].old_price));
  else out.add(cents(current));
  // Si después del cobro no hubo cambios, el precio actual es el que regía.
  if (after.length === 0) out.add(cents(current));

  // Precios que rigieron dentro de la ventana (la copia de la caja pudo ser de antes).
  for (const l of before) {
    const t = Date.parse(l.created_at);
    if (t >= from) {
      out.add(cents(l.new_price));
      if (l.old_price !== null) out.add(cents(l.old_price));
    }
  }
  return out;
}

export function isPriceVerified(clientListPrice: number, acceptable: Set<number>): boolean {
  return Number.isFinite(clientListPrice) && clientListPrice > 0 && acceptable.has(cents(clientListPrice));
}
