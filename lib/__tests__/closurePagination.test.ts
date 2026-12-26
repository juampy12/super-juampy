/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-explicit-any --
   Doble mínimo del query builder de Supabase para probar la paginación sin red. */
import { beforeEach, describe, expect, it, vi } from "vitest";

// M6: el cierre no puede truncarse en 1.000 ventas.

const state = vi.hoisted(() => ({
  rows: [] as Array<{ id: string; total: number; payment: unknown; status: string }>,
  ranges: [] as Array<[number, number]>,
  orders: [] as string[],
  maxRows: 1000, // igual que el tope por defecto de PostgREST en Supabase
  rpcCalls: [] as Array<{ fn: string; args: any }>,
}));

vi.mock("@/lib/supabaseAdmin", () => {
  const builder = () => {
    const q: any = {
      select: () => q, eq: () => q, gte: () => q, lt: () => q, in: () => q,
      order: (col: string) => { state.orders.push(col); return q; },
      range: (from: number, to: number) => {
        state.ranges.push([from, to]);
        const end = Math.min(to, from + state.maxRows - 1);
        return Promise.resolve({ data: state.rows.slice(from, end + 1), error: null });
      },
      // Sin range(): PostgREST devuelve como máximo maxRows filas.
      then: (res: any) => res({ data: state.rows.slice(0, state.maxRows), error: null }),
    };
    return q;
  };
  return {
    supabaseAdmin: {
      from: builder,
      rpc: (fn: string, args: any) => { state.rpcCalls.push({ fn, args }); return builder(); },
    },
  };
});

import { fetchAllPages } from "../fetchAllRows";
import { computeClosureTotals } from "../computeClosureTotals";

function makeSales(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: String(i).padStart(6, "0"),
    total: 100,
    status: "confirmed",
    // Efectivo: paga 150, vuelto 50 → neto 100
    payment: { method: "efectivo", total_paid: 150, change: 50, breakdown: { cash: 150 } },
  }));
}

beforeEach(() => {
  state.rows = [];
  state.ranges = [];
  state.orders = [];
});

describe("M6 — fetchAllPages", () => {
  it("trae todas las filas en páginas de 1.000 (2.500 filas → 3 pedidos)", async () => {
    state.rows = makeSales(2500);
    const { supabaseAdmin } = await import("@/lib/supabaseAdmin");
    const all = await fetchAllPages<any>(() => (supabaseAdmin as any).from("sales").select("*"));
    expect(all).toHaveLength(2500);
    expect(state.ranges).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
    expect(new Set(all.map((r) => r.id)).size).toBe(2500);
  });

  it("múltiplo exacto (2.000) hace un pedido extra vacío y no se corta antes", async () => {
    state.rows = makeSales(2000);
    const { supabaseAdmin } = await import("@/lib/supabaseAdmin");
    const all = await fetchAllPages<any>(() => (supabaseAdmin as any).from("sales").select("*"));
    expect(all).toHaveLength(2000);
    expect(state.ranges).toHaveLength(3);
  });

  it("propaga errores de la base", async () => {
    await expect(
      fetchAllPages(() => ({ range: () => Promise.resolve({ data: null, error: new Error("boom") }) })),
    ).rejects.toThrow("boom");
  });
});

describe("M6 — computeClosureTotals con más de 1.000 ventas", () => {
  it("2.500 ventas: suma las 2.500 (antes se cortaba en 1.000)", async () => {
    state.rows = makeSales(2500);
    const t = await computeClosureTotals("store", "2026-12-21", "reg");
    expect(t.total_tickets).toBe(2500);
    expect(t.total_sales).toBe(250000);
    expect(t.total_cash).toBe(250000); // neto de vuelto
  });

  it("fase 2.2b: el cierre usa el día operativo (sales_for_business_day) de la sucursal y la caja", async () => {
    state.rows = makeSales(3);
    state.rpcCalls = [];
    await computeClosureTotals("store", "2026-12-21", "reg");
    expect(state.rpcCalls.length).toBeGreaterThan(0);
    expect(state.rpcCalls[0]).toEqual({ fn: "sales_for_business_day", args: { p_date: "2026-12-21", p_store_id: "store", p_register_id: "reg" } });
  });

  it("ordena de forma estable (created_at + id) para no pisar páginas", async () => {
    state.rows = makeSales(10);
    await computeClosureTotals("store", "2026-12-21", "reg");
    expect(state.orders).toEqual(["created_at", "id"]);
  });
});
