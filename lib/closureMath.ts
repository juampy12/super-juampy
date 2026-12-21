// A3: cálculo único del efectivo de una venta para cierres de caja.
//
// El efectivo que entra al cajón es lo RECIBIDO menos el VUELTO entregado.
// Antes, el cierre guardado (cash_closures.total_cash) sumaba lo recibido
// (p. ej. $6.000 por una venta de $5.175 con $825 de vuelto), mientras que la
// pantalla de cierres sí restaba el vuelto. Esta función es la fuente única
// para los dos.

export type SalePayment = {
  method?: string | null;
  total_paid?: number | string | null;
  change?: number | string | null;
  breakdown?: Record<string, unknown> | null;
} | null | undefined;

export type ClosureSaleRow = {
  total: number | string | null;
  payment: SalePayment;
  /** Si viene, solo cuentan las 'confirmed' (las anuladas no suman). */
  status?: string | null;
};

export type ClosureTotals = {
  total_sales: number;
  total_tickets: number;
  total_cash: number;
  total_debit: number;
  total_credit: number;
  total_mp: number;
  total_cuenta_corriente: number;
  total_mixto: number;
};

export function safeNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Efectivo de una venta: recibido, vuelto y neto (recibido − vuelto). */
export function cashOfSale(row: ClosureSaleRow): { cashIn: number; change: number; net: number } {
  const p = row.payment ?? null;
  const method = String(p?.method ?? "");
  const bd = (p?.breakdown ?? {}) as Record<string, unknown>;
  const saleTotal = safeNum(row.total);

  let cashIn = 0;
  let nonCash = 0;
  if (method === "efectivo") {
    cashIn = safeNum(bd.cash ?? p?.total_paid ?? saleTotal);
  } else if (method === "mixto") {
    cashIn = safeNum(bd.cash ?? 0);
    nonCash =
      safeNum(bd.debit) + safeNum(bd.credit) + safeNum(bd.mp) + safeNum(bd.cuenta_corriente ?? bd.account);
  } else {
    return { cashIn: 0, change: 0, net: 0 };
  }

  // Vuelto guardado por /api/pos/confirm; si una venta vieja no lo tiene, se
  // deduce del sobrepago. Nunca puede ser negativo ni mayor que el efectivo.
  const recorded = p?.change;
  const inferred = Math.max(0, cashIn + nonCash - saleTotal);
  const change = Math.min(
    cashIn,
    Math.max(0, recorded !== undefined && recorded !== null && recorded !== "" ? safeNum(recorded) : inferred),
  );

  return { cashIn: round2(cashIn), change: round2(change), net: round2(cashIn - change) };
}

/** Totales de cierre a partir de las ventas del día. */
export function accumulateClosureTotals(rows: ClosureSaleRow[]): ClosureTotals {
  const t: ClosureTotals = {
    total_sales: 0, total_tickets: 0, total_cash: 0, total_debit: 0,
    total_credit: 0, total_mp: 0, total_cuenta_corriente: 0, total_mixto: 0,
  };

  for (const row of rows) {
    if (row.status !== undefined && row.status !== null && row.status !== "confirmed") continue;

    const saleTotal = safeNum(row.total);
    t.total_sales += saleTotal;
    t.total_tickets += 1;

    const p = row.payment ?? null;
    const method = String(p?.method ?? "");
    const bd = (p?.breakdown ?? {}) as Record<string, unknown>;
    const paid = safeNum(p?.total_paid ?? saleTotal);

    if (method === "efectivo") {
      t.total_cash += cashOfSale(row).net;
    } else if (method === "debito") {
      t.total_debit += safeNum(bd.debit ?? paid);
    } else if (method === "credito") {
      t.total_credit += safeNum(bd.credit ?? paid);
    } else if (method === "mp") {
      t.total_mp += safeNum(bd.mp ?? paid);
    } else if (method === "cuenta_corriente") {
      t.total_cuenta_corriente += safeNum(bd.cuenta_corriente ?? bd.account ?? paid);
    } else if (method === "mixto") {
      t.total_cash += cashOfSale(row).net;
      t.total_debit += safeNum(bd.debit ?? 0);
      t.total_credit += safeNum(bd.credit ?? 0);
      t.total_mp += safeNum(bd.mp ?? 0);
      t.total_cuenta_corriente += safeNum(bd.cuenta_corriente ?? bd.account ?? 0);
      t.total_mixto += saleTotal;
    }
  }

  for (const k of Object.keys(t) as Array<keyof ClosureTotals>) {
    if (k !== "total_tickets") t[k] = round2(t[k]);
  }
  return t;
}
