import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/supabaseAdmin", () => ({ supabaseAdmin: {} }));
vi.mock("../supabaseAdmin", () => ({ supabaseAdmin: {} }));
import { decideScaleConfig, normalizePlu } from "../scaleConfig";

describe("normalizePlu (Fase 7B)", () => {
  it("acepta 1 a 5 dígitos y quita ceros adelante", () => {
    expect(normalizePlu("101")).toEqual({ ok: true, plu: "101" });
    expect(normalizePlu("00101")).toEqual({ ok: true, plu: "101" });
    expect(normalizePlu(9)).toEqual({ ok: true, plu: "9" });
    expect(normalizePlu(" 42 ")).toEqual({ ok: true, plu: "42" });
  });
  it("vacío = sin PLU", () => {
    expect(normalizePlu("")).toEqual({ ok: true, plu: null });
    expect(normalizePlu(null)).toEqual({ ok: true, plu: null });
    expect(normalizePlu(undefined)).toEqual({ ok: true, plu: null });
  });
  it("rechaza formatos inválidos", () => {
    for (const v of ["0", "00000", "123456", "12a", "-5", "1.5", "2000101"]) {
      expect(normalizePlu(v).ok, v).toBe(false);
    }
    expect(normalizePlu({}).ok).toBe(false);
  });
});

describe("decideScaleConfig (Fase 7B)", () => {
  it("con PLU queda pesable", () => {
    expect(decideScaleConfig({ is_weighted: false }, { plu: "7" })).toEqual({ ok: true, is_weighted: true, plu: "7" });
  });
  it("PLU con 'no pesable' explícito es un error", () => {
    expect(decideScaleConfig({ is_weighted: true }, { plu: "7", is_weighted: false }).ok).toBe(false);
  });
  it("'no pesable' quita el PLU", () => {
    expect(decideScaleConfig({ is_weighted: true }, { plu: "", is_weighted: false })).toEqual({ ok: true, is_weighted: false, plu: null });
  });
  it("sin indicar pesable y sin PLU, queda como estaba", () => {
    expect(decideScaleConfig({ is_weighted: true }, { plu: null })).toEqual({ ok: true, is_weighted: true, plu: null });
    expect(decideScaleConfig({ is_weighted: false }, { plu: null })).toEqual({ ok: true, is_weighted: false, plu: null });
  });
});
