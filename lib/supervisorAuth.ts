import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { isBlocked, recordFailure, resetFailures } from "@/lib/rateLimiter";

// Autorización puntual de un supervisor (código + PIN) para una acción de un
// cajero, validada contra verify_employee_pin. Mismo criterio que A1
// (app/api/stock/adjust), extraído para el circuito de caja.

export type SupervisorAuthResult =
  | { ok: true; supervisor: { id: string; code: string; name: string | null } }
  | { ok: false; status: number; error: string };

const TOO_MANY = "Demasiados intentos fallidos. Intentá en 15 minutos.";

export function requestIp(req: Request): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0].trim() ??
    req.headers.get("x-real-ip") ??
    "unknown"
  );
}

export async function verifySupervisorPin(
  req: Request,
  codeRaw: unknown,
  pinRaw: unknown,
  actionLabel: string
): Promise<SupervisorAuthResult> {
  const asText = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
  const code = asText(codeRaw);
  const pin = asText(pinRaw);
  if (!code || !pin) {
    return { ok: false, status: 403, error: `${actionLabel} requiere autorización de un supervisor (código y PIN).` };
  }
  const ip = requestIp(req);
  if (isBlocked(ip)) return { ok: false, status: 429, error: TOO_MANY };

  type Verified = { employee_id?: string; role?: string; name?: string | null };
  const { data, error } = (await supabaseAdmin.rpc("verify_employee_pin", { p_code: code, p_pin: pin })) as {
    data: Verified[] | null;
    error: unknown;
  };
  if (error) {
    console.error("Error validando supervisor:", error);
    return { ok: false, status: 500, error: "Error al procesar la operación" };
  }
  const sup = Array.isArray(data) ? (data[0] ?? null) : null;
  if (!sup?.employee_id || sup.role !== "supervisor") {
    const { blocked } = recordFailure(ip);
    if (blocked) return { ok: false, status: 429, error: TOO_MANY };
    return { ok: false, status: 401, error: "Código o PIN de supervisor incorrecto" };
  }
  resetFailures(ip);
  return { ok: true, supervisor: { id: sup.employee_id, code, name: sup.name ?? null } };
}
