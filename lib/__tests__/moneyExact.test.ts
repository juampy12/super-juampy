import { describe, expect, it } from "vitest";
import {
  centsToNumber,
  displayUnitCents,
  divRoundHalfUp,
  lineSubtotalCents,
  MoneyInputError,
  percentUnitCents,
  toCents,
  toQtyMilli,
} from "../moneyExact";

// Valores esperados calculados por PostgreSQL con las mismas fórmulas de
// pos_confirm_sale / products_with_stock (ver tests/money/barrido_catalogo.mjs).
const pesos = (c: bigint) => centsToNumber(c);
const second = (pct: number) => ({ type: "second_unit_pct" as const, pct });
const nxm = (qtyBuy: number, qtyPay: number) => ({ type: "nxm" as const, qtyBuy, qtyPay });

describe("moneyExact — mismo centavo que PostgreSQL", () => {
  it("D1: 7 galletitas a $1.096,35 con la 2da al 50% = $6.029,93 (antes la API daba $6.029,92 y se rechazaba)", () => {
    expect(pesos(lineSubtotalCents(toCents(1096.35), 7, second(50)))).toBe(6029.93);
  });
  it("D1: el mismo producto con 11 unidades = $9.318,98", () => {
    expect(pesos(lineSubtotalCents(toCents(1096.35), 11, second(50)))).toBe(9318.98);
  });
  it("2da al 25% con centavos impares: 3 × $834,14 = $2.293,89", () => {
    expect(pesos(lineSubtotalCents(toCents(834.14), 3, second(25)))).toBe(2293.89);
  });
  it("2da al 10%: 6 × $566,25 = $3.227,63", () => {
    expect(pesos(lineSubtotalCents(toCents(566.25), 6, second(10)))).toBe(3227.63);
  });
  it("2da al 33% sobre $0,05: 4 unidades = $0,17", () => {
    expect(pesos(lineSubtotalCents(toCents(0.05), 4, second(33)))).toBe(0.17);
  });
  it("3x2: 3 × $100 = $200,00 (no $200,01)", () => {
    expect(pesos(lineSubtotalCents(toCents(100), 3, nxm(3, 2)))).toBe(200);
  });
  it("3x2 con resto: 5 × $99,99 = $399,96", () => {
    expect(pesos(lineSubtotalCents(toCents(99.99), 5, nxm(3, 2)))).toBe(399.96);
  });
  it("2x1 con cantidad impar: 3 × $1.000 = $2.000", () => {
    expect(pesos(lineSubtotalCents(toCents(1000), 3, nxm(2, 1)))).toBe(2000);
  });
  it("porcentaje: $1.234,50 al 15% = $1.049,33 y al 12,5% = $1.080,19", () => {
    expect(pesos(percentUnitCents(toCents(1234.5), 15))).toBe(1049.33);
    expect(pesos(percentUnitCents(toCents(1234.5), 12.5))).toBe(1080.19);
  });
  it("bonificación completa: 100% = $0", () => {
    expect(pesos(percentUnitCents(toCents(1916.38), 100))).toBe(0);
  });
  it("pesable: 0,255 kg × $9.999,99 = $2.550,00", () => {
    expect(pesos(lineSubtotalCents(toCents(9999.99), 0.255))).toBe(2550);
  });
  it("redondeo: mitad hacia arriba, igual que round(numeric, 2)", () => {
    expect(divRoundHalfUp(BigInt(5), BigInt(10))).toBe(BigInt(1));
    expect(divRoundHalfUp(BigInt(4), BigInt(10))).toBe(BigInt(0));
    expect(divRoundHalfUp(BigInt(15), BigInt(10))).toBe(BigInt(2));
  });
  it("precio medio solo para mostrar: $200 / 3 = $66,67", () => {
    expect(pesos(displayUnitCents(BigInt(20000), 3))).toBe(66.67);
  });
});

describe("moneyExact — no acepta datos fuera de escala (sin tolerancias)", () => {
  it("precio con 3 decimales: rechazado", () => {
    expect(() => toCents(10.005)).toThrow(MoneyInputError);
  });
  it("cantidad con fracción de gramo: rechazada", () => {
    expect(() => toQtyMilli(0.2555)).toThrow(MoneyInputError);
  });
  it("cantidad cero o negativa: rechazada", () => {
    expect(() => lineSubtotalCents(toCents(100), 0)).toThrow(MoneyInputError);
    expect(() => lineSubtotalCents(toCents(100), -1)).toThrow(MoneyInputError);
  });
  it("porcentaje mayor a 100: rechazado", () => {
    expect(() => percentUnitCents(toCents(100), 101)).toThrow(MoneyInputError);
  });
  it("valores de coma flotante habituales se convierten exacto", () => {
    expect(toCents(1096.35)).toBe(BigInt(109635));
    expect(toCents("0.1")).toBe(BigInt(10));
    expect(toQtyMilli(0.255)).toBe(BigInt(255));
  });
});

describe("moneyExact — validación decimal estricta (revisión de ChatGPT, fase 8.1)", () => {
  it("rechaza los valores fuera de escala que antes pasaban por la tolerancia relativa", () => {
    expect(() => toCents(10000.004)).toThrow(MoneyInputError);
    expect(() => toCents("10000.004")).toThrow(MoneyInputError);
    expect(() => toQtyMilli(10.000005)).toThrow(MoneyInputError);
    expect(() => percentUnitCents(toCents(100), 50.000049)).toThrow(MoneyInputError);
  });
  it("rechaza texto vacío, espacios, basura, exponencial y no finitos", () => {
    for (const v of ["", "   ", "abc", "1.2.3", "1e3", "1e-7", "--1", "+5", ".5", "5."]) {
      expect(() => toCents(v), JSON.stringify(v)).toThrow(MoneyInputError);
    }
    for (const v of [NaN, Infinity, -Infinity, 1e-7, 1e21]) {
      expect(() => toCents(v), String(v)).toThrow(MoneyInputError);
    }
  });
  it("acepta valores válidos, ceros a la derecha y coma decimal", () => {
    expect(toCents("10.500")).toBe(BigInt(1050));
    expect(toCents("1096,35")).toBe(BigInt(109635));
    expect(toCents(" 1096.35 ")).toBe(BigInt(109635));
    expect(toCents(10000)).toBe(BigInt(1000000));
    expect(toCents(0.01)).toBe(BigInt(1));
    expect(toQtyMilli(2071 / 1000)).toBe(BigInt(2071));
    expect(toQtyMilli("0.2550")).toBe(BigInt(255));
    expect(percentUnitCents(toCents(1234.5), "12.5000")).toBe(BigInt(108019));
  });
  it("los importes válidos se calculan igual que antes", () => {
    expect(centsToNumber(lineSubtotalCents(toCents(1096.35), 7, { type: "second_unit_pct", pct: 50 }))).toBe(6029.93);
    expect(centsToNumber(lineSubtotalCents(toCents("9999.99"), "0.255"))).toBe(2550);
  });
});

