import { beforeEach, describe, expect, it, vi } from "vitest";

// Tabla falsa: employees / registers / stores
const db: Record<string, Record<string, Record<string, unknown>>> = { employees: {}, registers: {}, stores: {} };
let fail = false;
vi.mock("../supabaseAdmin", () => ({
  supabaseAdmin: {
    from(table: string) {
      let id = "";
      const q = {
        select() { return q; },
        eq(_c: string, v: string) { id = v; return q; },
        maybeSingle() {
          if (fail) return Promise.resolve({ data: null, error: { message: "caída" } });
          return Promise.resolve({ data: db[table][id] ?? null, error: null });
        },
      };
      return q;
    },
  },
}));
import { clearEmployeeAccessCache, getEmployeeAccess, checkRegisterActive } from "../employeeAccess";

beforeEach(() => {
  fail = false;
  clearEmployeeAccessCache();
  db.stores = { s1: { id: "s1", active: true }, s2: { id: "s2", active: false } };
  db.registers = { r1: { id: "r1", active: true, store_id: "s1" }, r2: { id: "r2", active: false, store_id: "s1" }, r3: { id: "r3", active: true, store_id: "s2" } };
  db.employees = {
    ok: { id: "ok", role: "cashier", is_active: true, store_id: "s1", register_id: "r1" },
    off: { id: "off", role: "cashier", is_active: false, store_id: "s1", register_id: "r1" },
    regoff: { id: "regoff", role: "cashier", is_active: true, store_id: "s1", register_id: "r2" },
    storeoff: { id: "storeoff", role: "cashier", is_active: true, store_id: "s2", register_id: "r3" },
    sup: { id: "sup", role: "supervisor", is_active: true, store_id: null, register_id: null },
  };
});

describe("getEmployeeAccess (Fase 7B)", () => {
  it("cajero activo con caja y sucursal activas: ok, con los datos de la base", async () => {
    expect(await getEmployeeAccess("ok")).toEqual({ status: "ok", role: "cashier", store_id: "s1", register_id: "r1" });
  });
  it("empleado desactivado: denegado", async () => {
    expect((await getEmployeeAccess("off")).status).toBe("denied");
  });
  it("caja desactivada: denegado", async () => {
    expect((await getEmployeeAccess("regoff")).status).toBe("denied");
  });
  it("sucursal desactivada: denegado", async () => {
    expect((await getEmployeeAccess("storeoff")).status).toBe("denied");
  });
  it("empleado inexistente: denegado", async () => {
    expect((await getEmployeeAccess("nadie")).status).toBe("denied");
  });
  it("supervisor sin caja: ok", async () => {
    expect((await getEmployeeAccess("sup")).status).toBe("ok");
  });
  it("si la base no responde: unknown (se usan los datos del token)", async () => {
    fail = true;
    expect((await getEmployeeAccess("ok")).status).toBe("unknown");
  });
  it("una desactivación rige al vencer el caché o con fresh", async () => {
    expect((await getEmployeeAccess("ok")).status).toBe("ok");
    db.employees.ok.is_active = false;
    expect((await getEmployeeAccess("ok", { fresh: true })).status).toBe("denied");
  });
});

describe("checkRegisterActive (Fase 7B)", () => {
  it("caja activa de esa sucursal: ok", async () => {
    expect(await checkRegisterActive("s1", "r1")).toEqual({ ok: true });
  });
  it("caja desactivada, de otra sucursal o sucursal desactivada: rechazo", async () => {
    expect((await checkRegisterActive("s1", "r2")).ok).toBe(false);
    expect((await checkRegisterActive("s2", "r1")).ok).toBe(false);
    expect((await checkRegisterActive("s2", "r3")).ok).toBe(false);
  });
  it("si la base no responde: rechazo transitorio", async () => {
    fail = true;
    expect(await checkRegisterActive("s1", "r1")).toMatchObject({ ok: false, transient: true });
  });
});
