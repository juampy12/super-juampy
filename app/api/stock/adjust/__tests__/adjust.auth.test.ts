/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await --
   Mocks mínimos de Supabase y de la sesión para probar la ruta sin red: el
   tipado estricto de estos dobles de prueba no aporta. */
import { beforeEach, describe, expect, it, vi } from "vitest";

// A1: un cajero no puede modificar stock sin autorización de supervisor.
// Se simulan la sesión y Supabase: ninguna red ni base real.

const state = vi.hoisted(() => ({
  session: null as null | { employee_id: string; role: string; store_id: string | null; register_id: string | null },
  verifyResult: [] as Array<Record<string, unknown>>,
  rpcCalls: [] as Array<{ fn: string; args: unknown }>,
  upserts: [] as unknown[],
  movements: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/session", async (orig) => {
  const real = await orig<typeof import("@/lib/session")>();
  return { ...real, getSessionFromRequest: async () => state.session };
});

vi.mock("@/lib/supabaseAdmin", () => {
  const table = (name: string) => {
    const q: any = {
      select: () => q,
      eq: () => q,
      in: () => Promise.resolve({ data: [{ product_id: "p1", stock: 10 }], error: null }),
      upsert: (rows: unknown) => { state.upserts.push(rows); return Promise.resolve({ error: null }); },
      insert: (rows: Array<Record<string, unknown>>) => { if (name === "stock_movements") state.movements.push(...rows); return Promise.resolve({ error: null }); },
    };
    return q;
  };
  return {
    supabaseAdmin: {
      from: table,
      rpc: async (fn: string, args: unknown) => {
        state.rpcCalls.push({ fn, args });
        if (fn === "stock_adjust_apply") {
          // Fase 4: stock + movimiento van juntos en una función de la base.
          const a = args as { p_changes: Array<{ product_id: string; stock: number }>; p_note: string };
          state.upserts.push(a.p_changes);
          state.movements.push({ note: a.p_note });
          return { data: a.p_changes.map((c) => ({ product_id: c.product_id, status: "changed", before: 10, stored: c.stock, delta: c.stock - 10, expected: null })), error: null };
        }
        return { data: state.verifyResult, error: null };
      },
    },
  };
});

import { POST } from "../route";

const STORE = "00000000-0000-4000-8000-0000000000a1";
let ipSeq = 0;
function req(body: Record<string, unknown>) {
  ipSeq += 1;
  return new Request("http://local/api/stock/adjust", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `10.0.0.${ipSeq}` },
    body: JSON.stringify({ store_id: STORE, product_id: "p1", stock: 7, ...body }),
  });
}
const cashier = { employee_id: "e-cajero", role: "cashier", store_id: STORE, register_id: "r1" };
const supervisor = { employee_id: "e-sup", role: "supervisor", store_id: null, register_id: null };

beforeEach(() => {
  state.session = null;
  state.verifyResult = [];
  state.rpcCalls = [];
  state.upserts = [];
  state.movements = [];
});

describe("A1 — /api/stock/adjust exige supervisor", () => {
  it("cajero sin autorización: 403 y no toca stock", async () => {
    state.session = cashier;
    const res = await POST(req({}));
    expect(res.status).toBe(403);
    expect(state.upserts).toHaveLength(0);
    expect(state.movements).toHaveLength(0);
  });

  it("cajero con PIN de supervisor incorrecto: 401 y no toca stock", async () => {
    state.session = cashier;
    state.verifyResult = [];
    const res = await POST(req({ supervisor_code: "900", supervisor_pin: "0000" }));
    expect(res.status).toBe(401);
    expect(state.rpcCalls[0]?.fn).toBe("verify_employee_pin");
    expect(state.upserts).toHaveLength(0);
  });

  it("cajero con credenciales válidas de un cajero (no supervisor): 401", async () => {
    state.session = cashier;
    state.verifyResult = [{ employee_id: "e-otro", role: "cashier", name: "Otro cajero" }];
    const res = await POST(req({ supervisor_code: "202", supervisor_pin: "2222" }));
    expect(res.status).toBe(401);
    expect(state.upserts).toHaveLength(0);
  });

  it("cajero con autorización válida de supervisor: 200 y queda auditado quién autorizó", async () => {
    state.session = cashier;
    state.verifyResult = [{ employee_id: "e-sup", role: "supervisor", name: "Sup Test" }];
    const res = await POST(req({ supervisor_code: "900", supervisor_pin: "9999" }));
    expect(res.status).toBe(200);
    expect(state.upserts).toHaveLength(1);
    expect(String(state.movements[0]?.note)).toContain("Autorizó supervisor 900");
  });

  it("cajero no puede usar la autorización para otra sucursal", async () => {
    state.session = cashier;
    state.verifyResult = [{ employee_id: "e-sup", role: "supervisor", name: "Sup" }];
    const res = await POST(req({ store_id: "00000000-0000-4000-8000-0000000000a2", supervisor_code: "900", supervisor_pin: "9999" }));
    expect(res.status).toBe(403);
    expect(state.upserts).toHaveLength(0);
  });

  it("supervisor logueado: 200 sin pedir PIN", async () => {
    state.session = supervisor;
    const res = await POST(req({}));
    expect(res.status).toBe(200);
    expect(state.rpcCalls.map((c) => c.fn)).toEqual(["stock_adjust_apply"]);
  });

  it("sin sesión: 401", async () => {
    const res = await POST(req({}));
    expect(res.status).toBe(401);
  });
});
