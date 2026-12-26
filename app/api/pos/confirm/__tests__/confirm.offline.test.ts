/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await --
   Mocks mínimos de Supabase y de la sesión. */
import { beforeEach, describe, expect, it, vi } from "vitest";

// Fase 4: ventas offline ya cobradas. Nunca se rechazan por un cambio de
// precio ni por un producto desactivado: se registran con los precios del
// servidor a la hora de cobro y quedan marcadas para conciliar.

const PIDS = vi.hoisted(() => ({
  ok: "11111111-1111-4111-8111-111111111111",
  off: "22222222-2222-4222-8222-222222222222",
  promo: "33333333-3333-4333-8333-333333333333",
}));
const KEY = "8f9a2c1e-3b4d-4e5f-9a6b-7c8d9e0f1a2b";

const state = vi.hoisted(() => ({
  rpcCalls: [] as Array<{ fn: string; args: any }>,
  offerTimes: [] as string[],
  offers: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/session", async (orig) => {
  const real = await orig<typeof import("@/lib/session")>();
  return { ...real, getSessionFromRequest: async () => ({ employee_id: "e1", role: "cashier", store_id: "s1", register_id: "r1" }) };
});

vi.mock("@/lib/supabaseAdmin", () => {
  const products = [
    { id: PIDS.ok, name: "Gaseosa", price: 3000, active: true, is_weighted: false },
    { id: PIDS.off, name: "Producto desactivado", price: 1000, active: false, is_weighted: false },
    { id: PIDS.promo, name: "Yerba 2x1", price: 4000, active: true, is_weighted: false },
  ];
  const builder = (table: string) => {
    const q: any = {
      _ids: [] as string[],
      select: () => q,
      in: (_c: string, ids: string[]) => { q._ids = ids; return q; },
      eq: () => q,
      lte: (_c: string, v: string) => { state.offerTimes.push(v); return q; },
      gte: () => q,
      limit: () => q,
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      or: () => Promise.resolve({ data: state.offers.filter((o) => q._ids.includes(o.product_id as string)), error: null }),
      then: (res: any) => res({ data: table === "products" ? products.filter((p) => q._ids.includes(p.id)) : [], error: null }),
    };
    return q;
  };
  return {
    supabaseAdmin: {
      from: builder,
      rpc: async (fn: string, args: any) => {
        state.rpcCalls.push({ fn, args });
        return { data: [{ sale_id: "sale-1", duplicate: false, total: 0, offline_review: args.p_review_reasons ? "pendiente" : null, review_reasons: args.p_review_reasons }], error: null };
      },
    },
  };
});

import { POST } from "../route";

function sale(items: unknown[], payment: unknown, extra: Record<string, unknown> = {}) {
  return new Request("http://local/api/pos/confirm", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ store_id: "s1", register_id: "r1", idempotency_key: KEY, items, payment, ...extra }),
  });
}
const offline = (soldAt = new Date(Date.now() - 3600_000).toISOString(), total = 2500) => ({ offline_resync: true, offline_sold_at: soldAt, total });

beforeEach(() => {
  state.rpcCalls = [];
  state.offerTimes = [];
  state.offers = [];
});

describe("Fase 4 — ventas offline", () => {
  it("precio subió 20 % mientras estaba sin conexión: se registra (antes se rechazaba) y queda para conciliar", async () => {
    const res = await POST(sale([{ product_id: PIDS.ok, qty: 1, unit_price: 2500 }], { method: "efectivo", total_paid: 2500, breakdown: { cash: 2500 } }, offline()));
    expect(res.status).toBe(200);
    const call = state.rpcCalls[0];
    expect(call.fn).toBe("pos_confirm_sale");
    expect(call.args.p_offline).toBe(true);
    expect(call.args.p_items[0].unit_price).toBe(3000); // precio del servidor, nunca el del cliente
    expect(call.args.p_client_total).toBe(2500);
    expect(call.args.p_review_reasons).toEqual(expect.arrayContaining(["precio_distinto", "pago_incompleto"]));
    expect((await res.json()).offline_review).toBe("pendiente");
  });

  it("producto desactivado después de cobrar: se registra y queda para conciliar", async () => {
    const res = await POST(sale([{ product_id: PIDS.off, qty: 1, unit_price: 1000 }], { method: "efectivo", total_paid: 1000, breakdown: { cash: 1000 } }, offline(undefined, 1000)));
    expect(res.status).toBe(200);
    expect(state.rpcCalls[0].args.p_review_reasons).toEqual(["producto_inactivo"]);
  });

  it("en vivo, el producto desactivado se sigue rechazando", async () => {
    const res = await POST(sale([{ product_id: PIDS.off, qty: 1, unit_price: 1000 }], { method: "efectivo", total_paid: 1000, breakdown: { cash: 1000 } }));
    expect(res.status).toBe(400);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("en vivo, un faltante sigue siendo rechazado", async () => {
    const res = await POST(sale([{ product_id: PIDS.ok, qty: 1, unit_price: 2500 }], { method: "debito", total_paid: 2500, breakdown: { debit: 2500 } }));
    expect(res.status).toBe(400);
  });

  it("las ofertas se buscan a la hora en que se cobró, no a la de sincronizar", async () => {
    const soldAt = new Date(Date.now() - 2 * 3600_000).toISOString();
    await POST(sale([{ product_id: PIDS.promo, qty: 2, unit_price: 4000 }], { method: "efectivo", total_paid: 8000, breakdown: { cash: 8000 } }, offline(soldAt, 8000)));
    expect(state.offerTimes[0]).toBe(soldAt);
    expect(state.rpcCalls[0].args.p_declared_sold_at).toBe(soldAt);
  });

  it("hora de cobro de hace 10 días: las ofertas se miran a la hora actual y la base decide (queda para conciliar)", async () => {
    const soldAt = new Date(Date.now() - 10 * 86400_000).toISOString();
    await POST(sale([{ product_id: PIDS.ok, qty: 1, unit_price: 3000 }], { method: "efectivo", total_paid: 3000, breakdown: { cash: 3000 } }, offline(soldAt, 3000)));
    expect(state.offerTimes[0]).not.toBe(soldAt);
    expect(state.rpcCalls[0].args.p_declared_sold_at).toBe(soldAt);
  });

  it("venta offline sin diferencias: no se marca", async () => {
    await POST(sale([{ product_id: PIDS.ok, qty: 1, unit_price: 3000 }], { method: "efectivo", total_paid: 3000, breakdown: { cash: 3000 } }, offline(undefined, 3000)));
    expect(state.rpcCalls[0].args.p_review_reasons).toBeNull();
  });
});
