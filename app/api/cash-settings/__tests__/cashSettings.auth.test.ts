/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument --
   Dobles de prueba mínimos de Supabase y de la sesión. */
import { beforeEach, describe, expect, it, vi } from "vitest";

// Fase 2.2b — umbrales de riesgo: solo supervisor, validados en el servidor.

const state = vi.hoisted(() => ({
  session: null as null | { employee_id: string; role: string; store_id: string | null; register_id: string | null },
  rpcCalls: [] as Array<{ fn: string; args: any }>,
  rpcError: null as null | { message: string },
}));

vi.mock("@/lib/session", async (orig) => {
  const real = await orig<typeof import("@/lib/session")>();
  return { ...real, getSessionFromRequest: async () => state.session };
});

vi.mock("@/lib/supabaseAdmin", () => {
  const q: any = {
    select: () => q, order: () => q, limit: () => q, in: () => q,
    then: (ok: any, ko: any) => Promise.resolve({ data: [], error: null }).then(ok, ko),
  };
  return {
    supabaseAdmin: {
      from: () => q,
      rpc: async (fn: string, args: any) => {
        state.rpcCalls.push({ fn, args });
        return state.rpcError ? { data: null, error: state.rpcError } : { data: [{ store_id: null, medio_threshold: 800, alto_threshold: 3000 }], error: null };
      },
    },
  };
});

import { GET, POST } from "../route";

const post = (body: unknown) => new Request("http://local/api/cash-settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const cashier = { employee_id: "e-caj", role: "cashier", store_id: "s", register_id: "r" };
const supervisor = { employee_id: "e-sup", role: "supervisor", store_id: null, register_id: null };

beforeEach(() => {
  state.session = null;
  state.rpcCalls = [];
  state.rpcError = null;
});

describe("/api/cash-settings", () => {
  it("sin sesión 401; cajero 403 (leer y cambiar)", async () => {
    expect((await GET(new Request("http://local/api/cash-settings"))).status).toBe(401);
    state.session = cashier;
    expect((await GET(new Request("http://local/api/cash-settings"))).status).toBe(403);
    expect((await POST(post({ medio: 800, alto: 3000 }))).status).toBe(403);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("valida importes antes de llamar a la base", async () => {
    state.session = supervisor;
    expect((await POST(post({ medio: 0, alto: 3000 }))).status).toBe(400);
    expect((await POST(post({ medio: 3000, alto: 3000 }))).status).toBe(400);
    expect((await POST(post({ medio: "abc", alto: 3000 }))).status).toBe(400);
    expect((await POST(post({ store_id: "no-uuid", medio: 1, alto: 2 }))).status).toBe(400);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("el supervisor guarda: la base recibe quién lo cambió", async () => {
    state.session = supervisor;
    const res = await POST(post({ medio: "800", alto: "3.000" }));
    expect(res.status).toBe(200);
    expect(state.rpcCalls[0]).toEqual({ fn: "cash_risk_settings_set", args: { p_supervisor_id: "e-sup", p_store_id: null, p_medio: 800, p_alto: 3000, p_clear: false } });
  });

  it("si la base rechaza (no supervisor), 403", async () => {
    state.session = supervisor;
    state.rpcError = { message: "no_supervisor: solo un supervisor puede cambiar los umbrales" };
    expect((await POST(post({ medio: 800, alto: 3000 }))).status).toBe(403);
  });
});
