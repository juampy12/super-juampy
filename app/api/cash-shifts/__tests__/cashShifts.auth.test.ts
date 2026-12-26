/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument --
   Dobles de prueba mínimos de Supabase y de la sesión: el tipado estricto no aporta. */
import { beforeEach, describe, expect, it, vi } from "vitest";

// Fase 2.2 — permisos y conteo ciego de /api/cash-shifts, sin red ni base real.

const REG1 = "00000000-0000-4000-8000-0000000000b1";
const REG2 = "00000000-0000-4000-8000-0000000000b2";
const SHIFT = "00000000-0000-4000-8000-00000000c001";

const state = vi.hoisted(() => ({
  session: null as null | { employee_id: string; role: string; store_id: string | null; register_id: string | null },
  shift: null as null | Record<string, unknown>,
  verifyResult: [] as Array<Record<string, unknown>>,
  rpcCalls: [] as Array<{ fn: string; args: any }>,
  rpcError: null as null | { message: string },
  selects: [] as Array<{ table: string; columns: string }>,
}));

vi.mock("@/lib/session", async (orig) => {
  const real = await orig<typeof import("@/lib/session")>();
  return { ...real, getSessionFromRequest: async () => state.session };
});

vi.mock("@/lib/supabaseAdmin", () => {
  const from = (table: string) => {
    const result = () => {
      if (table === "cash_shifts") return { data: state.shift ? [state.shift] : [], error: null };
      return { data: [], error: null };
    };
    const q: any = {
      select: (columns: string) => { state.selects.push({ table, columns }); return q; },
      eq: () => q, is: () => q, not: () => q, gt: () => q, gte: () => q, lte: () => q, in: () => q,
      order: () => q, limit: () => q,
      maybeSingle: () => Promise.resolve({ data: table === "cash_shifts" ? state.shift : null, error: null }),
      then: (ok: any, ko: any) => Promise.resolve(result()).then(ok, ko),
    };
    return q;
  };
  return {
    supabaseAdmin: {
      from,
      rpc: async (fn: string, args: any) => {
        state.rpcCalls.push({ fn, args });
        if (fn === "verify_employee_pin") return { data: state.verifyResult, error: null };
        if (state.rpcError) return { data: null, error: state.rpcError };
        return { data: { id: SHIFT, register_id: REG1, opening_cash: 0, kind: args?.p_kind, amount: args?.p_amount }, error: null };
      },
    },
  };
});

import { GET, POST } from "../route";

let ip = 0;
function post(body: Record<string, unknown>) {
  ip += 1;
  return new Request("http://local/api/cash-shifts", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `10.9.0.${ip}` },
    body: JSON.stringify(body),
  });
}
const cashier = { employee_id: "e-caj", role: "cashier", store_id: "st1", register_id: REG1 };
const supervisor = { employee_id: "e-sup", role: "supervisor", store_id: null, register_id: null };
const openShift = { id: SHIFT, register_id: REG1, status: "open", closed_at: null, opened_by: "e-caj", opening_cash: 5000 };

beforeEach(() => {
  state.session = null;
  state.shift = null;
  state.verifyResult = [];
  state.rpcCalls = [];
  state.rpcError = null;
  state.selects = [];
});

describe("/api/cash-shifts — sesión y caja", () => {
  it("sin sesión: 401", async () => {
    expect((await POST(post({ action: "open", opening_cash: 0 }))).status).toBe(401);
    expect((await GET(new Request("http://local/api/cash-shifts"))).status).toBe(401);
  });

  it("un cajero no abre otra caja", async () => {
    state.session = cashier;
    const res = await POST(post({ action: "open", register_id: REG2, opening_cash: 1000 }));
    expect(res.status).toBe(403);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("un cajero abre su caja: la API usa la caja y el empleado de la sesión", async () => {
    state.session = cashier;
    const res = await POST(post({ action: "open", opening_cash: "5.000" }));
    expect(res.status).toBe(200);
    expect(state.rpcCalls[0]).toMatchObject({ fn: "cash_shift_open", args: { p_register_id: REG1, p_employee_id: "e-caj", p_opening_cash: 5000, p_relevo: false } });
  });

  it("fondo inválido: 400 sin llamar a la base", async () => {
    state.session = cashier;
    expect((await POST(post({ action: "open", opening_cash: "abc" }))).status).toBe(400);
    expect((await POST(post({ action: "open", opening_cash: -5 }))).status).toBe(400);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("un cajero no opera el turno de otra caja", async () => {
    state.session = cashier;
    state.shift = { ...openShift, register_id: REG2 };
    const res = await POST(post({ action: "close", shift_id: SHIFT, counted_cash: 100 }));
    expect(res.status).toBe(403);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("turno abierto en la caja: el error de la base se traduce a 409", async () => {
    state.session = cashier;
    state.rpcError = { message: "turno_abierto: esta caja ya tiene un turno abierto" };
    const res = await POST(post({ action: "open", opening_cash: 0 }));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("esta caja ya tiene un turno abierto");
  });
});

describe("/api/cash-shifts — retiros", () => {
  it("retiro de un cajero sin supervisor: 403", async () => {
    state.session = cashier;
    state.shift = openShift;
    const res = await POST(post({ action: "movement", shift_id: SHIFT, kind: "retiro", amount: 1000, reason: "a caja fuerte" }));
    expect(res.status).toBe(403);
    expect(state.rpcCalls.find((c) => c.fn === "cash_movement_add")).toBeUndefined();
  });

  it("retiro con PIN de supervisor incorrecto: 401", async () => {
    state.session = cashier;
    state.shift = openShift;
    const res = await POST(post({ action: "movement", shift_id: SHIFT, kind: "retiro", amount: 1000, reason: "a caja fuerte", supervisor_code: "900", supervisor_pin: "1" }));
    expect(res.status).toBe(401);
    expect(state.rpcCalls.find((c) => c.fn === "cash_movement_add")).toBeUndefined();
  });

  it("retiro con supervisor válido: queda registrado quién autorizó", async () => {
    state.session = cashier;
    state.shift = openShift;
    state.verifyResult = [{ employee_id: "e-sup", role: "supervisor", name: "Sup" }];
    const res = await POST(post({ action: "movement", shift_id: SHIFT, kind: "retiro", amount: "1.500", reason: "a caja fuerte", supervisor_code: "900", supervisor_pin: "1234" }));
    expect(res.status).toBe(200);
    expect(state.rpcCalls.find((c) => c.fn === "cash_movement_add")?.args).toMatchObject({ p_amount: 1500, p_authorized_by: "e-sup", p_employee_id: "e-caj" });
  });

  it("fase 2.2b: un ingreso extraordinario de un cajero también requiere supervisor", async () => {
    state.session = cashier;
    state.shift = openShift;
    const res = await POST(post({ action: "movement", shift_id: SHIFT, kind: "ingreso", amount: 2000, reason: "cambio" }));
    expect(res.status).toBe(403);
    expect(state.rpcCalls.find((c) => c.fn === "cash_movement_add")).toBeUndefined();
  });

  it("ingreso con supervisor válido: queda registrado quién autorizó", async () => {
    state.session = cashier;
    state.shift = openShift;
    state.verifyResult = [{ employee_id: "e-sup", role: "supervisor", name: "Sup" }];
    const res = await POST(post({ action: "movement", shift_id: SHIFT, kind: "ingreso", amount: 2000, reason: "cambio", supervisor_code: "900", supervisor_pin: "1234" }));
    expect(res.status).toBe(200);
    expect(state.rpcCalls.find((c) => c.fn === "cash_movement_add")?.args).toMatchObject({ p_kind: "ingreso", p_authorized_by: "e-sup" });
  });

  it("si la base rechaza el movimiento sin supervisor, la API responde 403", async () => {
    state.session = supervisor;
    state.shift = openShift;
    state.rpcError = { message: "falta_supervisor: los retiros e ingresos de efectivo requieren autorización de un supervisor" };
    const res = await POST(post({ action: "movement", shift_id: SHIFT, kind: "ingreso", amount: 10, reason: "cambio" }));
    expect(res.status).toBe(403);
  });

  it("estado liviano para el aviso del POS: cajero solo su caja", async () => {
    state.session = cashier;
    expect((await GET(new Request(`http://local/api/cash-shifts?view=status&register_id=${REG2}`))).status).toBe(403);
    state.shift = openShift;
    const ok = await GET(new Request(`http://local/api/cash-shifts?view=status&register_id=${REG1}`));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ register_id: REG1, open: true });
  });

  it("turno cerrado: 409 antes de pedir el PIN (no gasta intentos)", async () => {
    state.session = cashier;
    state.shift = { ...openShift, status: "closed", closed_at: "2026-12-26T10:00:00Z" };
    const res = await POST(post({ action: "movement", shift_id: SHIFT, kind: "retiro", amount: 100, reason: "tarde", supervisor_code: "900", supervisor_pin: "1" }));
    expect(res.status).toBe(409);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("motivo y tipo obligatorios", async () => {
    state.session = supervisor;
    state.shift = openShift;
    expect((await POST(post({ action: "movement", shift_id: SHIFT, kind: "retiro", amount: 10, reason: "x" }))).status).toBe(400);
    expect((await POST(post({ action: "movement", shift_id: SHIFT, kind: "otro", amount: 10, reason: "xxxx" }))).status).toBe(400);
    expect((await POST(post({ action: "movement", shift_id: SHIFT, kind: "retiro", amount: 0, reason: "xxxx" }))).status).toBe(400);
  });
});

describe("/api/cash-shifts — cierre", () => {
  it("cerrar sin ingresar el conteo: 400", async () => {
    state.session = cashier;
    state.shift = openShift;
    const res = await POST(post({ action: "close", shift_id: SHIFT }));
    expect(res.status).toBe(400);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("cierre con conteo y lotes opcionales", async () => {
    state.session = cashier;
    state.shift = openShift;
    const res = await POST(post({ action: "close", shift_id: SHIFT, counted_cash: "14.200", declared_debit: "", declared_mp: "3000" }));
    expect(res.status).toBe(200);
    expect(state.rpcCalls[0]).toMatchObject({ fn: "cash_shift_close", args: { p_counted_cash: 14200, p_declared_debit: null, p_declared_mp: 3000, p_admin: false } });
  });

  it("lote inválido: 400", async () => {
    state.session = cashier;
    state.shift = openShift;
    expect((await POST(post({ action: "close", shift_id: SHIFT, counted_cash: 10, declared_debit: "xx" }))).status).toBe(400);
  });

  it("un cajero no puede cerrar sin conteo ni revisar", async () => {
    state.session = cashier;
    state.shift = openShift;
    expect((await POST(post({ action: "force_close", shift_id: SHIFT, reason: "se fue" }))).status).toBe(403);
    expect((await POST(post({ action: "review", shift_id: SHIFT, note: "ok ok" }))).status).toBe(403);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("el supervisor cierra sin conteo solo con motivo", async () => {
    state.session = supervisor;
    state.shift = openShift;
    expect((await POST(post({ action: "force_close", shift_id: SHIFT, reason: "" }))).status).toBe(400);
    const res = await POST(post({ action: "force_close", shift_id: SHIFT, reason: "el cajero se olvidó" }));
    expect(res.status).toBe(200);
    expect(state.rpcCalls[0]).toMatchObject({ fn: "cash_shift_close", args: { p_counted_cash: null, p_admin: true } });
  });
});

describe("/api/cash-shifts — conteo ciego", () => {
  it("el cajero consulta su turno: no se piden columnas de esperado ni se calcula en vivo", async () => {
    state.session = cashier;
    state.shift = openShift;
    const res = await GET(new Request(`http://local/api/cash-shifts?register_id=${REG1}`));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { live: unknown; shift: Record<string, unknown> };
    expect(body.live).toBeNull();
    expect(state.rpcCalls.find((c) => c.fn === "cash_shift_compute")).toBeUndefined();
    const shiftSelect = state.selects.find((s) => s.table === "cash_shifts")?.columns ?? "";
    for (const col of ["expected_cash", "cash_diff", "counted_cash", "handover_expected", "system_debit", "cash_sales_net"]) {
      expect(shiftSelect).not.toContain(col);
    }
    expect(body.shift).not.toHaveProperty("expected_cash");
  });

  it("el cajero no consulta otra caja", async () => {
    state.session = cashier;
    expect((await GET(new Request(`http://local/api/cash-shifts?register_id=${REG2}`))).status).toBe(403);
  });

  it("listado y auditoría: solo supervisor", async () => {
    state.session = cashier;
    expect((await GET(new Request("http://local/api/cash-shifts?view=list&date_from=2026-12-01&date_to=2026-12-22"))).status).toBe(403);
    expect((await GET(new Request(`http://local/api/cash-shifts?view=events&shift_id=${SHIFT}`))).status).toBe(403);
  });
});
