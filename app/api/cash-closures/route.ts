import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  forbidCashierRegisterMismatch,
  forbidCashierStoreMismatch,
  getSessionFromRequest,
  isSupervisor,
  unauthorized,
  type SessionPayload,
} from "@/lib/session";
import { computeClosureTotals } from "@/lib/computeClosureTotals";
import { dayShiftSummary } from "@/lib/shiftDaySummary";

function isUuid(v: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    v
  );
}

function auditNote(
  previousNotes: unknown,
  action: "cierre" | "reemplazo",
  session: { employee_id: string; role: string; store_id: string | null; register_id: string | null },
  reason?: string | null
) {
  const base = typeof previousNotes === "string" && previousNotes.trim() ? `${previousNotes.trim()}\n` : "";
  const parts = [
    `[AUDITORIA ${action.toUpperCase()}]`,
    `at=${new Date().toISOString()}`,
    `by=${session.employee_id}`,
    `role=${session.role}`,
    `store=${session.store_id ?? "-"}`,
    `register=${session.register_id ?? "-"}`,
  ];
  if (reason?.trim()) parts.push(`reason=${reason.trim().slice(0, 200)}`);
  return `${base}${parts.join(" ")}`;
}

/**
 * Fase 2.2 — condiciones de los turnos para cerrar el día de una caja:
 *  - con un turno abierto no se cierra el día (falta el conteo);
 *  - sin turnos (ventas sin apertura) solo un supervisor puede cerrar, con
 *    motivo, y el cierre queda sin conteo (el panel nunca lo muestra como OK).
 * Devuelve los importes de efectivo contado/esperado para cash_closures.
 */
async function shiftGate(
  session: SessionPayload,
  registerIdRaw: unknown,
  dateRaw: unknown,
  reason: unknown
): Promise<{ response: Response } | { cash: { real_cash: number | null; expected_cash: number | null; cash_diff: number | null }; reason: string | null }> {
  const registerId = typeof registerIdRaw === "string" ? registerIdRaw : "";
  const date = typeof dateRaw === "string" ? dateRaw : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !registerId) {
    return { response: NextResponse.json({ error: "date o register_id inválidos" }, { status: 400 }) };
  }
  const s = await dayShiftSummary(registerId, date);
  if (s.open > 0) {
    return {
      response: NextResponse.json(
        { error: "Hay un turno abierto en esta caja. Cerralo con el conteo de efectivo (menú Caja) antes de cerrar el día." },
        { status: 409 }
      ),
    };
  }
  const why = typeof reason === "string" ? reason.trim().slice(0, 200) : "";
  if (s.shifts === 0 || s.uncounted > 0) {
    if (!isSupervisor(session)) {
      return {
        response: NextResponse.json(
          {
            error:
              s.shifts === 0
                ? "Para cerrar el día primero abrí la caja con el fondo y cerrala con el conteo de efectivo (menú Caja)."
                : "Hay un turno cerrado sin conteo. Pedile al supervisor que revise el cierre.",
          },
          { status: 409 }
        ),
      };
    }
    if (!why) {
      return {
        response: NextResponse.json(
          { error: "Este día no tiene conteo de efectivo. Para cerrarlo igual indicá el motivo.", needs_reason: true },
          { status: 409 }
        ),
      };
    }
    return { cash: { real_cash: null, expected_cash: null, cash_diff: null }, reason: `sin conteo: ${why}` };
  }
  return {
    cash: { real_cash: s.real_cash, expected_cash: s.expected_cash, cash_diff: s.cash_diff },
    reason: why || null,
  };
}

export async function GET(req: Request) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return unauthorized();

    const { searchParams } = new URL(req.url);
    const date = searchParams.get("date");
    const requestedStoreId = searchParams.get("store_id");
    const requestedRegisterId = searchParams.get("register_id");
    const store_id = isSupervisor(session) ? requestedStoreId : (session.store_id ?? null);
    const register_id = isSupervisor(session) ? requestedRegisterId : (session.register_id ?? null);

    // Cajeros solo pueden consultar su propia sucursal
    const storeMismatch = forbidCashierStoreMismatch(session, requestedStoreId);
    if (storeMismatch) return storeMismatch;
    const registerMismatch = forbidCashierRegisterMismatch(session, requestedRegisterId);
    if (registerMismatch) return registerMismatch;

    // ✅ Validaciones estrictas (evita devolver datos de otra caja por error)
    if (store_id && !isUuid(store_id)) {
      return NextResponse.json({ error: "store_id inválido (UUID)" }, { status: 400 });
    }
    if (register_id && !isUuid(register_id)) {
      return NextResponse.json({ error: "register_id inválido (UUID)" }, { status: 400 });
    }
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return NextResponse.json({ error: "date inválida (YYYY-MM-DD)" }, { status: 400 });
    }

    let q = supabaseAdmin
      .from("cash_closures")
      .select("*")
      .order("date", { ascending: false });

    if (date) q = q.eq("date", date);
    if (store_id) q = q.eq("store_id", store_id);
    if (register_id) q = q.eq("register_id", register_id);

    // Cajeros sin store_id explícito → forzar filtro a su propia sucursal
    if (!isSupervisor(session) && !store_id && session.store_id) {
      q = q.eq("store_id", session.store_id);
    }

    // Fecha + sucursal + caja → 1 cierre
    if (date && store_id && register_id) {
      const { data, error } = await q.maybeSingle();
      if (error) {
        console.error("Error en cash-closures:", error);
        return NextResponse.json({ error: "Error al procesar la operación" }, { status: 400 });
      }
      return NextResponse.json({ data }, { status: 200 });
    }

    // Listado
    const { data, error } = await q;
    if (error) {
      console.error("Error leyendo cash-closures:", error);
      return NextResponse.json({ error: "Error al procesar la operación" }, { status: 500 });
    }

    return NextResponse.json({ data: data ?? [] }, { status: 200 });
  } catch (e) {
    console.error("Error en GET /api/cash-closures:", e);
    return NextResponse.json({ error: "Error inesperado en el servidor" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return unauthorized();

    const body = await req.json();

    const requestedStoreId = body.store_id ?? null;
    const requestedRegisterId = body.register_id ?? null;
    const storeId = isSupervisor(session) ? requestedStoreId : (session.store_id ?? null);
    const registerId = isSupervisor(session) ? requestedRegisterId : (session.register_id ?? null);

    const storeMismatch = forbidCashierStoreMismatch(session, requestedStoreId);
    if (storeMismatch) return storeMismatch;
    const registerMismatch = forbidCashierRegisterMismatch(session, requestedRegisterId);
    if (registerMismatch) return registerMismatch;

    if (!storeId || !body.date || !registerId) {
      return NextResponse.json({ error: "Faltan campos obligatorios (store_id, date, register_id)" }, { status: 400 });
    }

    // Fase 2.2 — el cierre del día exige los turnos cerrados con conteo.
    const gateInput = body as { date?: unknown; reason?: unknown };
    const gate = await shiftGate(session, registerId as unknown, gateInput.date, gateInput.reason);
    if ("response" in gate) return gate.response;

    // Recalcular totales desde la DB — ignorar los del body
    const totals = await computeClosureTotals(storeId, body.date, registerId);
    const notes = auditNote(body.notes ?? null, "cierre", session, gate.reason);

    const { data, error } = await supabaseAdmin
      .from("cash_closures")
      .insert({
        store_id: storeId,
        register_id: registerId,
        date: body.date,
        ...totals,
        ...gate.cash,
        first_ticket_at: body.first_ticket_at ?? null,
        last_ticket_at: body.last_ticket_at ?? null,
        notes,
      })
      .select()
      .single();

    if (error) {
      if (error.code === "23505") {
        return NextResponse.json({ error: "Cierre ya existente para esta caja" }, { status: 409 });
      }
      console.error("Error insertando cash-closure:", error);
      return NextResponse.json({ error: "Error al procesar la operación" }, { status: 500 });
    }

    return NextResponse.json({ data }, { status: 200 });
  } catch (e) {
    console.error("Error en POST /api/cash-closures:", e);
    return NextResponse.json({ error: "Error inesperado en el servidor" }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return unauthorized();

    const body = await req.json();

    const requestedStoreId = body.store_id ?? null;
    const requestedRegisterId = body.register_id ?? null;
    const storeId = isSupervisor(session) ? requestedStoreId : (session.store_id ?? null);
    const registerId = isSupervisor(session) ? requestedRegisterId : (session.register_id ?? null);

    const storeMismatch = forbidCashierStoreMismatch(session, requestedStoreId);
    if (storeMismatch) return storeMismatch;
    const registerMismatch = forbidCashierRegisterMismatch(session, requestedRegisterId);
    if (registerMismatch) return registerMismatch;

    if (!storeId || !body.date || !registerId) {
      return NextResponse.json({ error: "Faltan campos obligatorios (store_id, date, register_id)" }, { status: 400 });
    }
    const replaceReason = String(body.reason ?? "").trim();
    if (!replaceReason) {
      return NextResponse.json({ error: "Falta el motivo del reemplazo" }, { status: 400 });
    }
    if (replaceReason.length > 200) {
      return NextResponse.json({ error: "El motivo no puede superar 200 caracteres" }, { status: 400 });
    }

    const { data: existing, error: existingErr } = await supabaseAdmin
      .from("cash_closures")
      .select("id, notes")
      .eq("store_id", storeId)
      .eq("register_id", registerId)
      .eq("date", body.date)
      .maybeSingle();

    if (existingErr) {
      console.error("Error leyendo cierre existente:", existingErr);
      return NextResponse.json({ error: "Error al procesar la operación" }, { status: 500 });
    }
    if (!existing) {
      return NextResponse.json({ error: "No existe un cierre previo para reemplazar" }, { status: 404 });
    }

    const gate = await shiftGate(session, registerId as unknown, (body as { date?: unknown }).date, replaceReason);
    if ("response" in gate) return gate.response;

    // Recalcular totales desde la DB — ignorar los del body
    const totals = await computeClosureTotals(storeId, body.date, registerId);
    const notes = auditNote(existing.notes, "reemplazo", session, replaceReason);

    const { data, error } = await supabaseAdmin
      .from("cash_closures")
      .upsert(
        {
          store_id: storeId,
          register_id: registerId,
          date: body.date,
          ...totals,
          ...gate.cash,
          first_ticket_at: body.first_ticket_at ?? null,
          last_ticket_at: body.last_ticket_at ?? null,
          notes,
        },
        { onConflict: "store_id,register_id,date" }
      )
      .select()
      .single();

    if (error) {
      console.error("Error en upsert cash-closure:", error);
      return NextResponse.json({ error: "Error al procesar la operación" }, { status: 500 });
    }

    return NextResponse.json({ data }, { status: 200 });
  } catch (e) {
    console.error("Error en PUT /api/cash-closures:", e);
    return NextResponse.json({ error: "Error inesperado en el servidor" }, { status: 500 });
  }
}
