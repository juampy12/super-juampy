import { verifySession, SessionPayload } from "./jwt";
import { getEmployeeAccess } from "./employeeAccess";

export type { SessionPayload };

/**
 * Sesión del pedido. Fase 7B: además de validar el token, confirma en la base
 * que el empleado siga activo (y, si es cajero, que su caja y su sucursal
 * sigan activas). El rol, la sucursal y la caja salen de la base: un cambio de
 * rol o de caja rige sin esperar a que venza el token.
 */
export async function getSessionFromRequest(req: Request): Promise<SessionPayload | null> {
  const header = req.headers.get("cookie") ?? "";
  const match = /(?:^|;)\s*sj_pos_auth=([^;]+)/.exec(header);
  const token = match ? decodeURIComponent(match[1]) : null;
  if (!token) return null;
  const session = await verifySession(token);
  if (!session) return null;
  // Toda operación que escribe (cobrar, anular, retirar, cerrar, cambiar precios…)
  // consulta la base en el momento: un empleado, caja o sucursal desactivados
  // no pueden operar ni durante los 30 s del caché, que queda solo para lecturas.
  const method = (req.method ?? "GET").toUpperCase();
  const fresh = method !== "GET" && method !== "HEAD";
  const access = await getEmployeeAccess(session.employee_id, { fresh });
  if (access.status === "denied") return null;
  if (access.status === "ok") {
    return { ...session, role: access.role, store_id: access.store_id, register_id: access.register_id };
  }
  if (fresh) throw new EmployeeAccessUnavailable();
  return session;
}

export class EmployeeAccessUnavailable extends Error {
  constructor() {
    super("No se pudieron verificar los permisos vigentes");
  }
}

export function isSupervisor(session: SessionPayload): boolean {
  return session.role === "supervisor";
}

export function forbidCashierStoreMismatch(session: SessionPayload, storeId: string | null | undefined) {
  if (isSupervisor(session)) return null;
  if (session.store_id && storeId && session.store_id !== storeId) {
    return forbidden("No podés operar sobre otra sucursal");
  }
  return null;
}

export function forbidCashierRegisterMismatch(session: SessionPayload, registerId: string | null | undefined) {
  if (isSupervisor(session)) return null;
  if (!session.register_id) {
    return forbidden("La sesión no tiene caja asignada. Volvé a iniciar sesión.");
  }
  if (registerId && session.register_id !== registerId) {
    return forbidden("No podés operar sobre otra caja");
  }
  return null;
}

/** Devuelve 401 si no hay sesión, 403 si hay sesión pero el rol no alcanza. */
export function unauthorized(reason = "No autorizado") {
  return Response.json({ error: reason }, { status: 401 });
}

export function forbidden(reason = "Acceso denegado") {
  return Response.json({ error: reason }, { status: 403 });
}
