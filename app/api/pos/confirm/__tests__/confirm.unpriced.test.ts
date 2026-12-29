/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await --
   Mocks mínimos de Supabase y de la sesión para probar la ruta sin red: el
   tipado estricto de estos dobles de prueba no aporta. */
import { beforeEach, describe, expect, it, vi } from "vitest";

// A2: /api/pos/confirm rechaza líneas sin precio de lista (en vivo y en
// resync offline) sin afectar 2x1, segunda unidad, porcentaje ni balanza.
// Sesión y Supabase simulados: sin red ni base real.

const PIDS = vi.hoisted(() => ({
  ok: "11111111-1111-4111-8111-111111111111",
  zero: "22222222-2222-4222-8222-222222222222",
  promo: "33333333-3333-4333-8333-333333333333",
  scale: "44444444-4444-4444-8444-444444444444",
  pct: "55555555-5555-4555-8555-555555555555",
  second: "66666666-6666-4666-8666-666666666666",
}));

const state = vi.hoisted(() => ({
  rpcCalls: [] as Array<{ fn: string; args: any }>,
  offers: [] as Array<Record<string, unknown>>,
}));

// Fase 7B: la caja de la venta se da por activa en estas pruebas.
vi.mock("@/lib/employeeAccess", () => ({ checkRegisterActive: async () => ({ ok: true }), getEmployeeAccess: async () => ({ status: "unknown" }) }));
vi.mock("@/lib/session", async (orig) => {
  const real = await orig<typeof import("@/lib/session")>();
  return {
    ...real,
    getSessionFromRequest: async () => ({ employee_id: "e1", role: "cashier", store_id: "s1", register_id: "r1" }),
  };
});

vi.mock("@/lib/supabaseAdmin", () => {
  const products = [
    { id: PIDS.ok, name: "Gaseosa", price: 2500, active: true, is_weighted: false },
    { id: PIDS.zero, name: "Producto sin precio", price: 0, active: true, is_weighted: false },
    { id: PIDS.promo, name: "Yerba 2x1", price: 4000, active: true, is_weighted: false },
    { id: PIDS.scale, name: "Jamón (kg)", price: 0, active: true, is_weighted: true },
    { id: PIDS.pct, name: "Galletitas -20%", price: 1000, active: true, is_weighted: false },
    { id: PIDS.second, name: "Detergente 2da al 50%", price: 1000, active: true, is_weighted: false },
  ];
  const builder = (table: string) => {
    const q: any = {
      _ids: [] as string[],
      select: () => q,
      in: (_c: string, ids: string[]) => { q._ids = ids; return q; },
      eq: () => q,
      lte: () => q,
      gte: () => q,
      limit: () => q,
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      or: () => Promise.resolve({ data: state.offers.filter((o) => q._ids.includes(o.product_id as string)), error: null }),
      update: () => ({ eq: () => Promise.resolve({ error: null }) }),
      then: (res: any) => res({ data: table === "products" ? products.filter((p) => q._ids.includes(p.id)) : [], error: null }),
    };
    return q;
  };
  return {
    supabaseAdmin: {
      from: builder,
      // Fase 4: la venta se registra con pos_confirm_sale (devuelve una fila).
      rpc: async (fn: string, args: any) => { state.rpcCalls.push({ fn, args }); return { data: [{ sale_id: "sale-id-1", duplicate: false, total: 0, offline_review: null, review_reasons: null }], error: null }; },
    },
  };
});

import { POST } from "../route";

function sale(items: unknown[], payment: unknown, extra: Record<string, unknown> = {}) {
  return new Request("http://local/api/pos/confirm", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ store_id: "s1", register_id: "r1", items, payment, idempotency_key: "8f9a2c1e-3b4d-4e5f-9a6b-7c8d9e0f1a2b", ...extra }),
  });
}

beforeEach(() => {
  state.rpcCalls = [];
  state.offers = [];
});

describe("A2 — /api/pos/confirm bloquea productos sin precio", () => {
  it("carrito mixto con un producto sin precio: 422 y no registra la venta", async () => {
    const res = await POST(sale(
      [{ product_id: PIDS.ok, qty: 1, unit_price: 2500 }, { product_id: PIDS.zero, qty: 1, unit_price: 0 }],
      { method: "efectivo", total_paid: 2500, breakdown: { cash: 2500 } },
    ));
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.unpriced).toEqual(["Producto sin precio"]);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("el cliente no puede 'inventarle' precio: unit_price del cliente se ignora", async () => {
    const res = await POST(sale(
      [{ product_id: PIDS.zero, qty: 1, unit_price: 999 }],
      { method: "efectivo", total_paid: 999, breakdown: { cash: 999 } },
    ));
    expect(res.status).toBe(422);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("venta offline re-sincronizada con producto sin precio: 422 (va a revisión, no se pierde)", async () => {
    const res = await POST(sale(
      [{ product_id: PIDS.ok, qty: 1, unit_price: 2500 }, { product_id: PIDS.zero, qty: 2, unit_price: 0 }],
      { method: "efectivo", total_paid: 2500, breakdown: { cash: 2500 } },
      { offline_resync: true, idempotency_key: "8f9a2c1e-3b4d-4e5f-9a6b-7c8d9e0f1a2b" },
    ));
    expect(res.status).toBe(422);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("2x1 legítimo (lista > 0) se sigue vendiendo", async () => {
    state.offers = [{ product_id: PIDS.promo, store_id: null, type: "nxm", value: 0, qty_buy: 2, qty_pay: 1 }];
    const res = await POST(sale(
      [{ product_id: PIDS.promo, qty: 2, unit_price: 2000 }],
      { method: "debito", total_paid: 4000, breakdown: { debit: 4000 } },
    ));
    expect(res.status).toBe(200);
    expect(state.rpcCalls[0]?.fn).toBe("pos_confirm_sale");
  });

  it("segunda unidad al 50 % se sigue vendiendo", async () => {
    state.offers = [{ product_id: PIDS.second, store_id: null, type: "second_unit_pct", value: 50, qty_buy: null, qty_pay: null }];
    const res = await POST(sale(
      [{ product_id: PIDS.second, qty: 2, unit_price: 750 }],
      { method: "efectivo", total_paid: 1500, breakdown: { cash: 1500 } },
    ));
    expect(res.status).toBe(200);
  });

  it("oferta por porcentaje se sigue vendiendo", async () => {
    state.offers = [{ product_id: PIDS.pct, store_id: null, type: "percent", value: 20, qty_buy: null, qty_pay: null }];
    const res = await POST(sale(
      [{ product_id: PIDS.pct, qty: 1, unit_price: 800 }],
      { method: "efectivo", total_paid: 800, breakdown: { cash: 800 } },
    ));
    expect(res.status).toBe(200);
  });

  it("línea de balanza (precio en el código) no se bloquea aunque el producto tenga lista 0", async () => {
    const res = await POST(sale(
      [{ product_id: PIDS.scale, qty: 1, unit_price: 3456.5, source: "scale_barcode" }],
      { method: "efectivo", total_paid: 3456.5, breakdown: { cash: 3456.5 } },
    ));
    expect(res.status).toBe(200);
  });

  it("venta normal sin productos sin precio: 200", async () => {
    const res = await POST(sale(
      [{ product_id: PIDS.ok, qty: 2, unit_price: 2500 }],
      { method: "efectivo", total_paid: 6000, breakdown: { cash: 6000 } },
    ));
    expect(res.status).toBe(200);
  });
});
