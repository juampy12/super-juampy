import { describe, expect, it } from "vitest";
import { accumulateClosureTotals, cashOfSale } from "../closureMath";

// A3: el efectivo del cierre es lo recibido MENOS el vuelto, también en
// pagos mixtos, y las ventas anuladas no suman.

describe("A3 — cashOfSale", () => {
  it("caso real de producción (1/11): total 5175, pagó 6000, vuelto 825 → neto 5175", () => {
    const c = cashOfSale({ total: 5175, payment: { method: "efectivo", total_paid: 6000, change: 825, breakdown: { cash: 6000 } } });
    expect(c).toEqual({ cashIn: 6000, change: 825, net: 5175 });
  });
  it("efectivo justo, sin vuelto", () => {
    expect(cashOfSale({ total: 5175, payment: { method: "efectivo", total_paid: 5175, change: 0, breakdown: { cash: 5175 } } }).net).toBe(5175);
  });
  it("venta vieja sin campo change: el vuelto se deduce del sobrepago", () => {
    expect(cashOfSale({ total: 1694, payment: { method: "efectivo", total_paid: 2000, breakdown: { cash: 2000 } } })).toEqual({ cashIn: 2000, change: 306, net: 1694 });
  });
  it("resync offline con faltante tolerado (pagó menos): neto = lo recibido", () => {
    expect(cashOfSale({ total: 2500, payment: { method: "efectivo", total_paid: 2300, change: 0, breakdown: { cash: 2300 } } }).net).toBe(2300);
  });
  it("mixto con vuelto: solo cuenta el efectivo neto", () => {
    // total 2500 = 2000 débito + 1000 efectivo → 500 de vuelto
    const c = cashOfSale({ total: 2500, payment: { method: "mixto", total_paid: 3000, change: 500, breakdown: { cash: 1000, debit: 2000 } } });
    expect(c).toEqual({ cashIn: 1000, change: 500, net: 500 });
  });
  it("mixto sin change guardado: se deduce, y nunca supera el efectivo", () => {
    expect(cashOfSale({ total: 2500, payment: { method: "mixto", breakdown: { cash: 1000, debit: 2000 } } }).net).toBe(500);
    expect(cashOfSale({ total: 100, payment: { method: "mixto", breakdown: { cash: 50, mp: 500 } } })).toEqual({ cashIn: 50, change: 50, net: 0 });
  });
  it("mixto con 'account' (formato viejo de cuenta corriente)", () => {
    expect(cashOfSale({ total: 1000, payment: { method: "mixto", change: 0, breakdown: { cash: 400, account: 600 } } }).net).toBe(400);
  });
  it("métodos sin efectivo → 0", () => {
    for (const method of ["debito", "credito", "mp", "cuenta_corriente"]) {
      expect(cashOfSale({ total: 1000, payment: { method, total_paid: 1000, breakdown: {} } }).net).toBe(0);
    }
  });
  it("vuelto negativo o basura en el registro no infla el efectivo", () => {
    expect(cashOfSale({ total: 1000, payment: { method: "efectivo", change: -500, breakdown: { cash: 1000 } } }).net).toBe(1000);
    expect(cashOfSale({ total: 1000, payment: { method: "efectivo", change: "abc", breakdown: { cash: 1000 } } }).net).toBe(1000);
  });
});

describe("A3 — accumulateClosureTotals", () => {
  const rows = [
    { total: 5175, status: "confirmed", payment: { method: "efectivo", total_paid: 6000, change: 825, breakdown: { cash: 6000 } } },
    { total: 2500, status: "confirmed", payment: { method: "mixto", total_paid: 3000, change: 500, breakdown: { cash: 1000, debit: 2000 } } },
    { total: 4000, status: "confirmed", payment: { method: "debito", total_paid: 4000, breakdown: { debit: 4000 } } },
    { total: 9999, status: "anulada", payment: { method: "efectivo", total_paid: 10000, change: 1, breakdown: { cash: 10000 } } },
  ];

  it("efectivo = suma de netos; anuladas no suman ni cuentan tickets", () => {
    const t = accumulateClosureTotals(rows);
    expect(t.total_cash).toBe(5175 + 500);
    expect(t.total_debit).toBe(2000 + 4000);
    expect(t.total_sales).toBe(5175 + 2500 + 4000);
    expect(t.total_tickets).toBe(3);
    expect(t.total_mixto).toBe(2500);
  });

  it("cuadra: efectivo + débito + crédito + MP + cta. cte. = ventas (sin faltantes)", () => {
    const t = accumulateClosureTotals(rows);
    expect(t.total_cash + t.total_debit + t.total_credit + t.total_mp + t.total_cuenta_corriente).toBe(t.total_sales);
  });

  it("sin status (filtrado por la consulta) también suma", () => {
    expect(accumulateClosureTotals([{ total: 100, payment: { method: "efectivo", change: 0, breakdown: { cash: 100 } } }]).total_cash).toBe(100);
  });

  it("redondea a centavos sin errores de coma flotante", () => {
    const t = accumulateClosureTotals([
      { total: 0.1, payment: { method: "efectivo", change: 0, breakdown: { cash: 0.1 } } },
      { total: 0.2, payment: { method: "efectivo", change: 0, breakdown: { cash: 0.2 } } },
    ]);
    expect(t.total_cash).toBe(0.3);
  });
});
