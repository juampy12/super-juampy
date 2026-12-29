/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await --
   Mocks mínimos de Supabase y de la sesión. */
import { beforeEach, describe, expect, it, vi } from "vitest";

// Fase 4.1: ventas offline ya cobradas. El importe de la venta es lo cobrado
// (verificado contra el historial de precios); el precio vigente al
// sincronizar queda como referencia. Nunca se pierden por un cambio de precio.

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
  logs: [] as Array<Record<string, unknown>>,
  existing: null as null | Record<string, unknown>,
}));

// Fase 7B: la caja de la venta se da por activa en estas pruebas.
vi.mock("@/lib/employeeAccess", () => ({ checkRegisterActive: async () => ({ ok: true }), getEmployeeAccess: async () => ({ status: "unknown" }) }));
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
      order: () => q,
      limit: () => q,
      maybeSingle: () => Promise.resolve({ data: table === "sales" ? state.existing : null, error: null }),
      or: () => Promise.resolve({ data: state.offers.filter((o) => q._ids.includes(o.product_id as string)), error: null }),
      then: (res: any) =>
        res({
          data: table === "products" ? products.filter((p) => q._ids.includes(p.id))
            : table === "product_price_log" ? state.logs.filter((l) => q._ids.includes(l.product_id as string))
            : [],
          error: null,
        }),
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
const soldAt = () => new Date(Date.now() - 3600_000).toISOString();
const offline = (at = soldAt(), total = 2500) => ({ offline_resync: true, offline_sold_at: at, total });

beforeEach(() => {
  state.rpcCalls = [];
  state.offerTimes = [];
  state.offers = [];
  state.existing = null;
  // Historial: la gaseosa costaba $2.500 y subió a $3.000 hace 30 minutos.
  state.logs = [
    { product_id: PIDS.ok, created_at: new Date(Date.now() - 5 * 86400_000).toISOString(), old_price: 2000, new_price: 2500 },
    { product_id: PIDS.ok, created_at: new Date(Date.now() - 30 * 60_000).toISOString(), old_price: 2500, new_price: 3000 },
  ];
});

describe("Fase 4.1 — importes de ventas offline", () => {
  it("caso obligatorio: vendida offline a $2.500, hoy $3.000 → venta de $2.500, referencia $3.000, sin faltante ni marca", async () => {
    const res = await POST(sale([{ product_id: PIDS.ok, qty: 1, unit_price: 2500, base_unit_price: 2500 }], { method: "efectivo", total_paid: 2500, breakdown: { cash: 2500 } }, offline()));
    expect(res.status).toBe(200);
    const a = state.rpcCalls[0].args;
    expect(state.rpcCalls[0].fn).toBe("pos_confirm_sale");
    expect(a.p_items[0].unit_price).toBe(2500);
    expect(a.p_items[0].reference_unit_price).toBe(3000);
    expect(a.p_total).toBe(2500);
    expect(a.p_reference_total).toBe(3000);
    expect(a.p_review_reasons).toBeNull();
    expect(typeof a.p_request_hash).toBe("string");
  });

  it("un precio que el producto nunca tuvo: se registra lo cobrado y queda para revisar", async () => {
    await POST(sale([{ product_id: PIDS.ok, qty: 1, unit_price: 1000, base_unit_price: 1000 }], { method: "efectivo", total_paid: 1000, breakdown: { cash: 1000 } }, offline(undefined, 1000)));
    const a = state.rpcCalls[0].args;
    expect(a.p_items[0].unit_price).toBe(1000);
    expect(a.p_review_reasons).toEqual(["precio_no_verificado"]);
  });

  it("faltante real de dinero (pagó menos que lo cobrado): pago_incompleto", async () => {
    await POST(sale([{ product_id: PIDS.ok, qty: 1, unit_price: 2500, base_unit_price: 2500 }], { method: "efectivo", total_paid: 2000, breakdown: { cash: 2000 } }, offline()));
    expect(state.rpcCalls[0].args.p_review_reasons).toEqual(["pago_incompleto"]);
  });

  it("producto desactivado después de cobrar: se registra y queda para conciliar", async () => {
    const res = await POST(sale([{ product_id: PIDS.off, qty: 1, unit_price: 1000, base_unit_price: 1000 }], { method: "efectivo", total_paid: 1000, breakdown: { cash: 1000 } }, offline(undefined, 1000)));
    expect(res.status).toBe(200);
    expect(state.rpcCalls[0].args.p_review_reasons).toEqual(["producto_inactivo"]);
  });

  it("en vivo, el producto desactivado y el faltante se siguen rechazando", async () => {
    expect((await POST(sale([{ product_id: PIDS.off, qty: 1, unit_price: 1000 }], { method: "efectivo", total_paid: 1000, breakdown: { cash: 1000 } }))).status).toBe(400);
    expect((await POST(sale([{ product_id: PIDS.ok, qty: 1, unit_price: 2500 }], { method: "debito", total_paid: 2500, breakdown: { debit: 2500 } }))).status).toBe(400);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("versión anterior de la app (offline_resync sin hora de cobro): se acepta pero SIEMPRE queda para revisar", async () => {
    const res = await POST(sale([{ product_id: PIDS.ok, qty: 1, unit_price: 2500 }], { method: "efectivo", total_paid: 2500, breakdown: { cash: 2500 } }, { offline_resync: true }));
    expect(res.status).toBe(200);
    expect(state.rpcCalls[0].args.p_review_reasons).toEqual(["sin_hora_de_cobro"]);
    expect(state.rpcCalls[0].args.p_items[0].unit_price).toBe(2500);
  });

  it("offline_resync: true sin clave no saltea las reglas en vivo", async () => {
    const req = new Request("http://local/api/pos/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ store_id: "s1", register_id: "r1", offline_resync: true, offline_sold_at: soldAt(), items: [{ product_id: PIDS.ok, qty: 1, unit_price: 2500 }], payment: { method: "efectivo", total_paid: 2500, breakdown: { cash: 2500 } } }),
    });
    expect((await POST(req)).status).toBe(400);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("las ofertas se buscan a la hora en que se cobró", async () => {
    const at = new Date(Date.now() - 2 * 3600_000).toISOString();
    await POST(sale([{ product_id: PIDS.promo, qty: 2, unit_price: 4000, base_unit_price: 4000 }], { method: "efectivo", total_paid: 8000, breakdown: { cash: 8000 } }, offline(at, 8000)));
    expect(state.offerTimes[0]).toBe(at);
    expect(state.rpcCalls[0].args.p_declared_sold_at).toBe(at);
  });

  it("la misma clave desde otra caja: 409 y no se registra nada", async () => {
    state.existing = { id: "otra", store_id: "s1", register_id: "r9", request_hash: null, status: "confirmed", total: 100 };
    const res = await POST(sale([{ product_id: PIDS.ok, qty: 1, unit_price: 3000 }], { method: "efectivo", total_paid: 3000, breakdown: { cash: 3000 } }));
    expect(res.status).toBe(409);
    expect((await res.json()).key_reused).toBe(true);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("la misma clave con otro contenido: 409", async () => {
    state.existing = { id: "otra", store_id: "s1", register_id: "r1", request_hash: "huella-de-otra-venta", status: "confirmed", total: 100 };
    const res = await POST(sale([{ product_id: PIDS.ok, qty: 1, unit_price: 3000 }], { method: "efectivo", total_paid: 3000, breakdown: { cash: 3000 } }));
    expect(res.status).toBe(409);
  });
});
