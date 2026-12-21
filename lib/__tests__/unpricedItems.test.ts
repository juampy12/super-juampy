import { describe, expect, it } from "vitest";
import { isUnpricedLine, unpricedMessage, unpricedNames } from "../unpricedItems";

// A2: regla compartida caja/servidor para "producto sin precio".
describe("A2 — isUnpricedLine", () => {
  it("precio de lista 0 → sin precio", () => {
    expect(isUnpricedLine({ base_unit_price: 0 })).toBe(true);
  });
  it("precio negativo, NaN, null o vacío → sin precio", () => {
    expect(isUnpricedLine({ base_unit_price: -1 })).toBe(true);
    expect(isUnpricedLine({ base_unit_price: Number.NaN })).toBe(true);
    expect(isUnpricedLine({ base_unit_price: null, unit_price: null })).toBe(true);
    expect(isUnpricedLine({ base_unit_price: "" as unknown as number })).toBe(true);
  });
  it("precio de lista > 0 → válido", () => {
    expect(isUnpricedLine({ base_unit_price: 2500 })).toBe(false);
    expect(isUnpricedLine({ base_unit_price: "0.01" })).toBe(false);
  });
  it("2x1: el precio de la línea baja por la promo, pero la lista es > 0 → válido", () => {
    expect(isUnpricedLine({ base_unit_price: 4000, unit_price: 2000 })).toBe(false);
  });
  it("oferta que deja la línea en $0 con lista > 0 (regalo) → no la bloquea esta regla", () => {
    expect(isUnpricedLine({ base_unit_price: 4000, unit_price: 0 })).toBe(false);
  });
  it("sin base_unit_price usa unit_price (carritos viejos de 'en espera')", () => {
    expect(isUnpricedLine({ unit_price: 0 })).toBe(true);
    expect(isUnpricedLine({ unit_price: 100 })).toBe(false);
  });
  it("líneas de balanza quedan afuera (el importe viene en el código)", () => {
    expect(isUnpricedLine({ base_unit_price: 0, source: "scale_barcode" })).toBe(false);
    expect(isUnpricedLine({ base_unit_price: 0, is_balanza: true })).toBe(false);
  });
});

describe("A2 — unpricedNames / unpricedMessage", () => {
  it("devuelve solo los sin precio, sin repetir", () => {
    const names = unpricedNames([
      { name: "Gaseosa", base_unit_price: 2500 },
      { name: "Sin precio", base_unit_price: 0 },
      { name: "Sin precio", base_unit_price: 0 },
      { name: "Jamón", base_unit_price: 0, source: "scale_barcode" },
    ]);
    expect(names).toEqual(["Sin precio"]);
  });
  it("mensaje claro para uno y para varios", () => {
    expect(unpricedMessage(["A"])).toContain('"A"');
    expect(unpricedMessage(["A", "B"])).toContain("A, B");
    expect(unpricedMessage(["1", "2", "3", "4", "5", "6", "7"])).toContain("y 2 más");
  });
});
