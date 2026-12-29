import { describe, it, expect, vi, beforeEach } from "vitest";

const access = vi.fn();
vi.mock("@/lib/jwt", () => ({ verifySession: async () => ({ employee_id: "e1", role: "cashier", store_id: "s1", register_id: "r1" }) }));
vi.mock("@/lib/employeeAccess", () => ({ getEmployeeAccess: (...a: unknown[]) => access(...a) }));
vi.mock("../jwt", () => ({ verifySession: async () => ({ employee_id: "e1", role: "cashier", store_id: "s1", register_id: "r1" }) }));
vi.mock("../employeeAccess", () => ({ getEmployeeAccess: (...a: unknown[]) => access(...a) }));

import { EmployeeAccessUnavailable, getSessionFromRequest } from "../session";

const req = (method: string) => new Request("http://x/api/pos/confirm", { method, headers: { cookie: "sj_pos_auth=tok" } });

describe("sesión: operaciones que escriben consultan la base en el momento", () => {
  beforeEach(() => access.mockReset());
  it("POST usa fresh: un empleado desactivado queda afuera sin esperar el caché", async () => {
    access.mockResolvedValue({ status: "denied", reason: "Empleado desactivado" });
    expect(await getSessionFromRequest(req("POST"))).toBeNull();
    expect(access).toHaveBeenCalledWith("e1", { fresh: true });
  });
  it("GET puede usar el caché de 30 s", async () => {
    access.mockResolvedValue({ status: "ok", role: "cashier", store_id: "s1", register_id: "r1" });
    expect(await getSessionFromRequest(req("GET"))).not.toBeNull();
    expect(access).toHaveBeenCalledWith("e1", { fresh: false });
  });
  it("una falla parcial de verificación no autoriza escrituras con el token anterior", async () => {
    access.mockResolvedValue({ status: "unknown" });
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      await expect(getSessionFromRequest(req(method))).rejects.toBeInstanceOf(EmployeeAccessUnavailable);
    }
  });
});
