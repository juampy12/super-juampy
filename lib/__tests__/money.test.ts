import { describe, expect, it } from "vitest";
import { priceRoundsToZero, roundMoney } from "@/lib/money";

describe("priceRoundsToZero (fase 4)", () => {
  it("un precio positivo que con 2 decimales queda en 0 se detecta", () => {
    expect(priceRoundsToZero(0.004)).toBe(true);
    expect(priceRoundsToZero(0.0049)).toBe(true);
  });
  it("precios válidos y el 0 a propósito no se marcan", () => {
    expect(priceRoundsToZero(0.005)).toBe(false);
    expect(priceRoundsToZero(0.01)).toBe(false);
    expect(priceRoundsToZero(1234.5678)).toBe(false);
    expect(priceRoundsToZero(0)).toBe(false);
    expect(priceRoundsToZero(-1)).toBe(false);
    expect(priceRoundsToZero(Number.NaN)).toBe(false);
  });
  it("roundMoney redondea a centavos", () => {
    expect(roundMoney(1.005)).toBe(1.01);
    expect(roundMoney(2.344)).toBe(2.34);
  });
});
