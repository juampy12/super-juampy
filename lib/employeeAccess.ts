// El cliente de Supabase se carga recién al usarlo: este módulo lo importa
// lib/session.ts, y muchos módulos (y pruebas) importan session sin base.
async function db() {
  return (await import("./supabaseAdmin")).supabaseAdmin;
}

// Fase 7B — Vigencia del acceso de un empleado, consultada en la base.
//
// El token de sesión dura 24 horas. Sin esta consulta, un empleado desactivado
// (o un cajero cuya caja o sucursal se desactivó) seguía operando hasta que
// venciera el token. Se consulta en cada pedido autenticado, con un caché corto
// por instancia para no sumar una consulta a cada pedido.
//
// Regla ante fallas de la base: si la consulta FALLA (caída, timeout) se
// devuelve "unknown" y quien llama usa los datos del token (la operación
// misma va a fallar igual si la base no responde). Solo un "no" explícito de
// la base corta el acceso.

export type EmployeeAccess =
  | { status: "ok"; role: string; store_id: string | null; register_id: string | null }
  | { status: "denied"; reason: string }
  | { status: "unknown" };

const TTL_MS = 30_000;
const cache = new Map<string, { at: number; value: EmployeeAccess }>();

export function clearEmployeeAccessCache() {
  cache.clear();
}

export async function getEmployeeAccess(employeeId: string, opts: { fresh?: boolean } = {}): Promise<EmployeeAccess> {
  const now = Date.now();
  const hit = cache.get(employeeId);
  if (!opts.fresh && hit && now - hit.at < TTL_MS) return hit.value;

  const value = await queryAccess(employeeId);
  if (value.status !== "unknown") cache.set(employeeId, { at: now, value });
  return value;
}

async function queryAccess(employeeId: string): Promise<EmployeeAccess> {
  try {
    const supabaseAdmin = await db();
    const { data: emp, error } = (await supabaseAdmin
      .from("employees")
      .select("id, role, is_active, store_id, register_id")
      .eq("id", employeeId)
      .maybeSingle()) as {
      data: { id: string; role: string; is_active: boolean | null; store_id: string | null; register_id: string | null } | null;
      error: unknown;
    };
    if (error) return { status: "unknown" };
    if (!emp) return { status: "denied", reason: "El empleado no existe." };
    if (emp.is_active === false) return { status: "denied", reason: "El empleado está desactivado. Consultá con el supervisor." };

    if (emp.role !== "supervisor") {
      if (emp.register_id) {
        const { data: reg, error: regErr } = (await supabaseAdmin
          .from("registers")
          .select("id, active, store_id")
          .eq("id", emp.register_id)
          .maybeSingle()) as { data: { id: string; active: boolean | null; store_id: string | null } | null; error: unknown };
        if (regErr) return { status: "unknown" };
        if (!reg || reg.active === false) return { status: "denied", reason: "La caja asignada a este empleado está desactivada." };
      }
      const storeId = emp.store_id;
      if (storeId) {
        const { data: st, error: stErr } = (await supabaseAdmin
          .from("stores")
          .select("id, active")
          .eq("id", storeId)
          .maybeSingle()) as { data: { id: string; active: boolean | null } | null; error: unknown };
        if (stErr) return { status: "unknown" };
        if (!st || st.active === false) return { status: "denied", reason: "La sucursal de este empleado está desactivada." };
      }
    }
    return { status: "ok", role: emp.role, store_id: emp.store_id ?? null, register_id: emp.register_id ?? null };
  } catch {
    return { status: "unknown" };
  }
}

/** ¿La caja existe, está activa, es de esa sucursal y la sucursal está activa? */
export async function checkRegisterActive(storeId: string, registerId: string): Promise<{ ok: true } | { ok: false; error: string; transient?: boolean }> {
  try {
    const supabaseAdmin = await db();
    const { data: reg, error } = (await supabaseAdmin
      .from("registers")
      .select("id, active, store_id")
      .eq("id", registerId)
      .maybeSingle()) as { data: { id: string; active: boolean | null; store_id: string | null } | null; error: unknown };
    if (error) return { ok: false, error: "No se pudo verificar la caja", transient: true };
    if (!reg) return { ok: false, error: "La caja no existe" };
    if (reg.active === false) return { ok: false, error: "La caja está desactivada: no se pueden registrar ventas en ella" };
    if (reg.store_id && reg.store_id !== storeId) return { ok: false, error: "La caja no pertenece a esa sucursal" };
    const { data: st, error: stErr } = (await supabaseAdmin
      .from("stores")
      .select("id, active")
      .eq("id", storeId)
      .maybeSingle()) as { data: { id: string; active: boolean | null } | null; error: unknown };
    if (stErr) return { ok: false, error: "No se pudo verificar la sucursal", transient: true };
    if (!st) return { ok: false, error: "La sucursal no existe" };
    if (st.active === false) return { ok: false, error: "La sucursal está desactivada: no se pueden registrar ventas en ella" };
    return { ok: true };
  } catch {
    return { ok: false, error: "No se pudo verificar la caja", transient: true };
  }
}
