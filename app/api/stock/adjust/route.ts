import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getSessionFromRequest, isSupervisor, unauthorized, forbidden } from "@/lib/session";
import { isBlocked, recordFailure, resetFailures } from "@/lib/rateLimiter";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Change = { product_id: string; stock: number; expected?: number | null };

function getIp(req: Request): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0].trim() ??
    req.headers.get("x-real-ip") ??
    "unknown"
  );
}

const TOO_MANY = "Demasiados intentos fallidos. Intentá en 15 minutos.";

/** Fase 4.1: stock que mostraba la pantalla al contar; null si no vino. */
function expectedOf(c: unknown): number | null {
  const v = (c as { expected?: unknown } | null)?.expected;
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export async function POST(req: Request) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return unauthorized();

    const body: any = await req.json().catch(() => ({}));

    const isBatch = Array.isArray(body?.changes);
    const storeId = String((body?.store_id ?? body?.storeId) ?? "").trim();
    const reason = String((body?.reason ?? body?._reason) ?? "adjust").trim();

    const changes: Change[] = isBatch
      ? (body.changes ?? [])
          .map((c: any) => ({
            product_id: String(c?.product_id ?? c?.productId ?? "").trim(),
            stock: Number(c?.stock ?? c?.newStock ?? NaN),
            // Fase 4.1: stock que mostraba la pantalla al contar (para detectar cambios).
            expected: expectedOf(c),
          }))
          .filter((c: any) => c.product_id && Number.isFinite(c.stock))
      : [
          {
            product_id: String(body?.productId ?? body?.product_id ?? "").trim(),
            stock: Number(body?.newStock ?? body?.stock ?? NaN),
          },
        ].filter((c) => c.product_id && Number.isFinite(c.stock));

    if (!storeId) {
      return NextResponse.json({ ok: false, error: "Falta store_id" }, { status: 400 });
    }

    if (!isSupervisor(session) && session.store_id !== storeId) {
      return forbidden("No podés ajustar stock de otra sucursal");
    }

    if (!changes.length) {
      return NextResponse.json(
        { ok: false, error: "No hay cambios válidos para guardar." },
        { status: 400 }
      );
    }

    // A1: modificar stock requiere supervisor. Un cajero solo puede hacerlo con
    // la autorización de un supervisor (código + PIN), validada acá contra
    // verify_employee_pin — nunca se confía en un rol que mande el navegador.
    let authorizedBy: { id: string; code: string; name: string | null } | null = null;
    if (isSupervisor(session)) {
      authorizedBy = { id: session.employee_id, code: "", name: null };
    } else {
      const auth = (body ?? {}) as { supervisor_code?: unknown; supervisor_pin?: unknown };
      const asText = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
      const supervisorCode = asText(auth.supervisor_code);
      const supervisorPin = asText(auth.supervisor_pin);
      if (!supervisorCode || !supervisorPin) {
        return forbidden("Modificar stock requiere autorización de un supervisor (código y PIN).");
      }

      const ip = getIp(req);
      if (isBlocked(ip)) {
        return NextResponse.json({ ok: false, error: TOO_MANY }, { status: 429 });
      }

      type VerifiedEmployee = { employee_id?: string; role?: string; name?: string | null };
      const verify = (await supabaseAdmin.rpc("verify_employee_pin", {
        p_code: supervisorCode,
        p_pin: supervisorPin,
      })) as { data: VerifiedEmployee[] | null; error: unknown };
      const supData = verify.data;
      const supErr = verify.error;
      if (supErr) {
        console.error("Error validando supervisor en stock/adjust:", supErr);
        return NextResponse.json({ ok: false, error: "Error al procesar la operación" }, { status: 500 });
      }
      const sup: VerifiedEmployee | null = Array.isArray(supData) ? (supData[0] ?? null) : null;
      if (!sup?.employee_id || sup.role !== "supervisor") {
        const { blocked } = recordFailure(ip);
        if (blocked) return NextResponse.json({ ok: false, error: TOO_MANY }, { status: 429 });
        return NextResponse.json(
          { ok: false, error: "Código o PIN de supervisor incorrecto" },
          { status: 401 }
        );
      }
      resetFailures(ip);
      authorizedBy = { id: sup.employee_id, code: supervisorCode, name: sup.name ?? null };
    }
    const auditNote =
      `Hecho por empleado ${session.employee_id} (${session.role})` +
      (isSupervisor(session) ? "" : `. Autorizó supervisor ${authorizedBy.code}${authorizedBy.name ? ` (${authorizedBy.name})` : ""}`);

    // Fase 4: stock + movimiento en una sola transacción (stock_adjust_apply).
    // La diferencia se calcula con el stock bloqueado en ese instante: si se
    // vendió algo mientras se contaba, el movimiento queda correcto.
    // Fase 4.1: si el stock cambió desde que se contó (otra caja vendió), en modo
    // "estricto" no se aplica nada y se devuelven los conflictos para que el
    // supervisor elija: "conservar_ventas" (descuenta lo vendido después de
    // contar) o "conteo_exacto" (aplica el número contado tal cual).
    const MODES = new Set(["estricto", "conservar_ventas", "conteo_exacto"]);
    const rawMode = (body as { mode?: unknown })?.mode;
    const mode = typeof rawMode === "string" && MODES.has(rawMode) ? rawMode : "estricto";
    const { data: rows, error: rpcErr } = await supabaseAdmin.rpc("stock_adjust_apply", {
      p_store_id: storeId,
      p_changes: changes.map((c) => ({ product_id: c.product_id, stock: c.stock, ...(c.expected !== null && c.expected !== undefined ? { expected: c.expected } : {}) })),
      p_reason: reason,
      p_note: auditNote,
      p_mode: mode,
    });

    if (rpcErr) {
      console.error("Error en stock_adjust_apply:", rpcErr);
      const msg = String(rpcErr.message ?? "");
      if (rpcErr.code === "P0001" && /^(cambios_invalidos|sucursal_invalida):/.test(msg)) {
        return NextResponse.json({ ok: false, error: msg.replace(/^[a-z_]+:\s*/, "") }, { status: 400 });
      }
      return NextResponse.json({ ok: false, error: "Error al procesar la operación" }, { status: 500 });
    }

    type Row = { product_id: string; status: string; before: number | string; stored: number | string; delta: number | string; expected: number | string | null };
    const typed = (rows ?? []) as Row[];
    const conflicts = typed.filter((r) => r.status === "conflict");
    if (conflicts.length > 0) {
      return NextResponse.json(
        {
          ok: false,
          conflict: true,
          error: "El stock de algunos productos cambió desde que se contó (se vendió o se ajustó mientras tanto). No se guardó nada.",
          conflicts: conflicts.map((r) => ({
            product_id: r.product_id,
            seen: r.expected === null ? null : Number(r.expected),
            current: Number(r.before),
            counted: Number(r.stored),
            moved: Number(r.delta),
          })),
        },
        { status: 409 },
      );
    }
    const results = typed.map((r) => ({
      product_id: r.product_id,
      changed: r.status === "changed",
      before: Number(r.before),
      requested: changes.find((c) => c.product_id === r.product_id)?.stock ?? Number(r.stored),
      stored: Number(r.stored),
      delta: Number(r.delta),
    }));

    return NextResponse.json({ ok: true, results });
  } catch (e: any) {
    console.error("Error inesperado en /api/stock/adjust:", e);
    return NextResponse.json({ ok: false, error: "Error inesperado" }, { status: 500 });
  }
}
