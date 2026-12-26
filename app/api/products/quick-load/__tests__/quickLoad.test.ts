/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/require-await --
   Dobles mínimos de Supabase y de la sesión. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  session: null as null | { employee_id: string; role: string; store_id: string | null; register_id: string | null },
  rpc: [] as Array<{ fn: string; args: any }>,
  reply: [] as any[],
}));
vi.mock("@/lib/session", async (orig) => {
  const real = await orig<typeof import("@/lib/session")>();
  return { ...real, getSessionFromRequest: async () => state.session };
});
vi.mock("@/lib/supabaseAdmin", () => ({
  supabaseAdmin: { rpc: async (fn: string, args: any) => { state.rpc.push({ fn, args }); return { data: state.reply, error: null }; } },
}));

import { GET, POST } from "../route";

const post = (b: unknown) => new Request("http://l/api/products/quick-load", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
const sup = { employee_id: "e-sup", role: "supervisor", store_id: null, register_id: null };
const PID = "00000000-0000-4000-8000-000000000101";

beforeEach(() => { state.session = null; state.rpc = []; state.reply = []; });

describe("/api/products/quick-load", () => {
  it("sin sesión 401; cajero 403", async () => {
    expect((await GET(new Request("http://l/api/products/quick-load?code=1"))).status).toBe(401);
    state.session = { employee_id: "c", role: "cashier", store_id: "s", register_id: "r" };
    expect((await GET(new Request("http://l/api/products/quick-load?code=1"))).status).toBe(403);
    expect((await POST(post({ action: "create", code: "1", name: "xx", price: 1 }))).status).toBe(403);
    expect(state.rpc).toHaveLength(0);
  });
  it("precio inválido, 0 o un código escaneado como precio: 400 sin tocar la base", async () => {
    state.session = sup;
    for (const price of [0, -5, "abc", "7799999000017", 20000000]) {
      expect((await POST(post({ action: "price", product_id: PID, price }))).status).toBe(400);
    }
    expect(state.rpc).toHaveLength(0);
  });
  it("alta: nombre y código obligatorios", async () => {
    state.session = sup;
    expect((await POST(post({ action: "create", code: "", name: "Leche", price: 100 }))).status).toBe(400);
    expect((await POST(post({ action: "create", code: "77 99", name: "Leche", price: 100 }))).status).toBe(400);
    expect((await POST(post({ action: "create", code: "7799", name: "L", price: 100 }))).status).toBe(400);
    expect(state.rpc).toHaveLength(0);
  });
  it("alta creada / repetida (doble Enter) → 200; existente o conflicto → 409", async () => {
    state.session = sup;
    state.reply = [{ status: "created", product_id: PID, sku: "7799", name: "Leche", price: "1200.00", active: true }];
    const ok = await POST(post({ action: "create", code: "7799", name: " Leche   entera ", price: "1.200" }));
    expect(ok.status).toBe(200);
    expect(state.rpc[0]).toEqual({ fn: "product_quick_create", args: { p_code: "7799", p_name: "Leche entera", p_price: 1200, p_employee_id: "e-sup", p_is_weighted: false } });
    state.reply = [{ status: "already_created", product_id: PID, sku: "7799", name: "Leche entera", price: "1200.00", active: true }];
    expect((await POST(post({ action: "create", code: "7799", name: "Leche entera", price: 1200 }))).status).toBe(200);
    for (const status of ["exists", "exists_inactive", "conflict"]) {
      state.reply = [{ status, product_id: status === "conflict" ? null : PID, sku: "7799", name: "Otra", price: "1", active: status === "exists" }];
      expect((await POST(post({ action: "create", code: "7799", name: "Leche", price: 1 }))).status).toBe(409);
    }
  });
  it("precio: actualizado 200, conflicto por cambio simultáneo 409, inactivo 409", async () => {
    state.session = sup;
    state.reply = [{ status: "updated", product_id: PID, old_price: "100", price: "150", price_updated_at: "2026-12-26T10:00:00Z" }];
    const ok = await POST(post({ action: "price", product_id: PID, price: "150", expected_updated_at: "2026-12-01T00:00:00Z" }));
    expect(ok.status).toBe(200);
    expect(state.rpc[0].args).toMatchObject({ p_price: 150, p_expected_updated_at: "2026-12-01T00:00:00Z", p_source: "carga_rapida", p_employee_id: "e-sup" });
    state.reply = [{ status: "conflict", product_id: PID, old_price: "120", price: "120", price_updated_at: "2026-12-26T10:00:00Z" }];
    expect((await POST(post({ action: "price", product_id: PID, price: 150 }))).status).toBe(409);
    state.reply = [{ status: "inactive", product_id: PID, old_price: "1", price: "1", price_updated_at: null }];
    expect((await POST(post({ action: "price", product_id: PID, price: 150 }))).status).toBe(409);
  });
});
