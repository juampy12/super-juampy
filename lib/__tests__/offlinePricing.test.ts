import { describe, expect, it } from "vitest";
import { acceptableListPrices, isPriceVerified } from "@/lib/offlinePricing";

const at = (iso: string) => new Date(iso);

describe("acceptableListPrices (fase 4.1)", () => {
  const logs = [
    { created_at: "2026-12-20T10:00:00Z", old_price: 2000, new_price: 2500 },
    { created_at: "2026-12-26T15:00:00Z", old_price: 2500, new_price: 3000 },
  ];
  it("caso obligatorio: vendido a $2.500 offline, subido después a $3.000 → $2.500 verificado", () => {
    const ok = acceptableListPrices(3000, logs, at("2026-12-26T12:00:00Z"));
    expect(isPriceVerified(2500, ok)).toBe(true);
  });
  it("un precio que el producto nunca tuvo no se verifica", () => {
    const ok = acceptableListPrices(3000, logs, at("2026-12-26T12:00:00Z"));
    expect(isPriceVerified(1000, ok)).toBe(false);
    expect(isPriceVerified(0, ok)).toBe(false);
  });
  it("el precio posterior al cobro no sirve como precio de ese momento", () => {
    const ok = acceptableListPrices(3000, logs, at("2026-12-26T12:00:00Z"));
    expect(isPriceVerified(3000, ok)).toBe(false);
  });
  it("una copia de la caja de días antes (precio viejo dentro de los 7 días) se acepta", () => {
    const ok = acceptableListPrices(3000, logs, at("2026-12-26T12:00:00Z"));
    expect(isPriceVerified(2000, ok)).toBe(true);
  });
  it("fuera de la ventana de 7 días ya no se acepta", () => {
    const ok = acceptableListPrices(3000, logs, at("2026-12-28T12:00:00Z"));
    expect(isPriceVerified(2000, ok)).toBe(false);
    expect(isPriceVerified(3000, ok)).toBe(true);
  });
  it("sin historial: solo el precio actual", () => {
    const ok = acceptableListPrices(1800, [], at("2026-12-26T12:00:00Z"));
    expect(isPriceVerified(1800, ok)).toBe(true);
    expect(isPriceVerified(1700, ok)).toBe(false);
  });
});
