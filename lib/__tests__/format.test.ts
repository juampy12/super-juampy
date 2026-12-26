import { describe, expect, it } from "vitest";
import { formatARS, formatNumberAR, formatQty, splitARS } from "../format";

describe("formato monetario argentino", () => {
  it("separador de miles con punto y centavos con coma", () => {
    expect(formatARS(15650)).toBe("$ 15.650,00");
    expect(formatARS(37731.15)).toBe("$ 37.731,15");
    expect(formatARS(0)).toBe("$ 0,00");
  });
  it("sin centavos cuando se pide", () => {
    expect(formatARS(487270, { decimals: 0 })).toBe("$ 487.270");
  });
  it("negativos con signo menos delante", () => {
    expect(formatARS(-500)).toBe("− $ 500,00");
  });
  it("acepta texto numérico y valores inválidos sin romper", () => {
    expect(formatARS("2500.5")).toBe("$ 2.500,50");
    expect(formatARS(undefined)).toBe("$ 0,00");
    expect(formatARS(NaN)).toBe("$ 0,00");
  });
  it("no cambia el valor: solo lo muestra", () => {
    const v = 3461.155;
    formatARS(v);
    expect(v).toBe(3461.155);
  });
  it("parte entera y centavos para el total grande", () => {
    expect(splitARS(37731.15)).toEqual(["37.731", "15"]);
    expect(formatNumberAR(1450)).toBe("1.450,00");
  });
  it("cantidades: pesables con 3 decimales", () => {
    expect(formatQty(0.385, true)).toBe("0,385");
    expect(formatQty(6)).toBe("6");
  });
});
