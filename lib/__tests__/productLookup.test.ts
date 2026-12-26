/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await --
   Dobles mínimos de Supabase y de la sesión. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ matches: [] as any[], catalog: [] as any[], rpcArgs: [] as any[], catalogEans: [] as string[] }));

vi.mock("@/lib/supabaseAdmin", () => {
  const q: any = {
    select: () => q, limit: () => q,
    eq: (_c: string, v: string) => { state.catalogEans.push(v); return q; },
    then: (ok: any) => Promise.resolve({ data: state.catalog, error: null }).then(ok),
  };
  return { supabaseAdmin: { rpc: async (_fn: string, args: any) => { state.rpcArgs.push(args); return { data: state.matches, error: null }; }, from: () => q } };
});

import { catalogEan, lookupProductCode, parseScaleLabel } from "@/lib/productLookup";

const P = (o: Partial<any>) => ({ id: "p", sku: "4166", plu: null, name: "X", price: 100, active: true, price_updated_at: null, is_weighted: false, exact: true, ...o });

beforeEach(() => { state.matches = []; state.catalog = []; state.rpcArgs = []; state.catalogEans = []; });

describe("lookupProductCode", () => {
  it("4166 vs 000000004166: gana el activo aunque la coincidencia exacta sea la inactiva", async () => {
    state.matches = [P({ id: "a", sku: "4166", active: false, exact: true }), P({ id: "b", sku: "000000004166", active: true, exact: false })];
    const r = await lookupProductCode("4166");
    expect(r.status).toBe("exists");
    expect(r.status === "exists" && r.product.id).toBe("b");
  });
  it("dos activos equivalentes: conflicto, no elige", async () => {
    state.matches = [P({ id: "a" }), P({ id: "b", sku: "04166", exact: false })];
    const r = await lookupProductCode("4166");
    expect(r.status).toBe("conflict");
  });
  it("solo inactivos: inactive con la lista", async () => {
    state.matches = [P({ active: false })];
    expect((await lookupProductCode("4166")).status).toBe("inactive");
  });
  it("activo sin precio", async () => {
    state.matches = [P({ price: 0 })];
    expect((await lookupProductCode("4166")).status).toBe("exists_no_price");
  });
  it("etiqueta de balanza (sin producto con ese código exacto)", async () => {
    const r = await lookupProductCode("2000093780001");
    expect(r).toMatchObject({ status: "scale", plu: "9", label_price: 3780 });
  });
  it("SEPA: sugiere nombre con marca y presentación; UPC-12 se completa a 13", async () => {
    state.catalog = [{ ean: "0779999900001", nombre: "Yogur griego con cereal", marca: "Yogurísimo", cantidad: "162", unidad: "gr" }];
    const r = await lookupProductCode("779999900001");
    expect(r).toMatchObject({ status: "catalog", suggested_name: "Yogur griego con cereal Yogurísimo 162 g" });
    expect(state.catalogEans).toContain("0779999900001");
  });
  it("código interno corto desconocido: no se consulta SEPA", async () => {
    expect((await lookupProductCode("123")).status).toBe("none");
    expect(state.catalogEans).toHaveLength(0);
  });
  it("vacío, con espacios o demasiado largo: inválido sin consultar", async () => {
    for (const c of ["", "  ", "77 99", "9".repeat(65)]) expect((await lookupProductCode(c)).status).toBe("invalid");
    expect(state.rpcArgs).toHaveLength(0);
  });
});

describe("helpers", () => {
  it("parseScaleLabel", () => {
    expect(parseScaleLabel("2000093780001")).toEqual({ plu: "9", price: 3780 });
    expect(parseScaleLabel("7790000000011")).toBeNull();
    expect(parseScaleLabel("200009037800")).toBeNull();
  });
  it("catalogEan", () => {
    expect(catalogEan("7799999000017")).toBe("7799999000017");
    expect(catalogEan("12345670")).toBe("0000012345670");
    expect(catalogEan("07799999000017")).toBe("7799999000017");
    expect(catalogEan("4166")).toBeNull();
    expect(catalogEan("ABC123")).toBeNull();
  });
});
