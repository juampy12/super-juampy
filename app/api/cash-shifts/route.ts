export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  forbidCashierRegisterMismatch,
  forbidden,
  getSessionFromRequest,
  isSupervisor,
  unauthorized,
  type SessionPayload,
} from "@/lib/session";
import { verifySupervisorPin } from "@/lib/supervisorAuth";
import {
  OPEN_SHIFT_PUBLIC_COLUMNS,
  closeResult,
  mapShiftRpcError,
  parseMoneyInput,
  type ShiftRow,
} from "@/lib/cashShift";

// Fase 2.2 — Turnos de caja: apertura con fondo, retiros/ingresos, cierre con
// conteo ciego, cierre administrativo y revisión del supervisor.
// Toda la lógica que mueve dinero vive en funciones SQL atómicas
// (cash_shift_open / cash_movement_add / cash_shift_close / cash_shift_review).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const RELEVO_WINDOW_MS = 18 * 60 * 60 * 1000;

type Movement = {
  id: string;
  shift_id: string;
  kind: string;
  amount: number | string;
  reason: string;
  employee_id: string;
  authorized_by: string | null;
  created_at: string;
};

/** Resultado tipado de una consulta de Supabase (el cliente no tiene tipos generados). */
async function run<T>(p: PromiseLike<unknown>): Promise<{ data: T | null; error: unknown }> {
  return (await p) as { data: T | null; error: unknown };
}

function toError(e: unknown): Error {
  return e instanceof Error ? e : new Error(typeof e === "string" ? e : JSON.stringify(e));
}

/** Texto de un campo del body sin convertir objetos en "[object Object]". */
function text(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

/** Importe opcional: vacío → null (no informado); inválido → undefined. */
function optionalMoney(v: unknown): number | null | undefined {
  if (v === null || v === undefined || v === "") return null;
  return parseMoneyInput(v) ?? undefined;
}

function bad(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

async function employeeNames(ids: (string | null | undefined)[]) {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  if (!unique.length) return {} as Record<string, string>;
  const { data } = await run<{ id: string; name: string }[]>(supabaseAdmin.from("employees").select("id, name").in("id", unique));
  const map: Record<string, string> = {};
  for (const e of (data ?? []) as { id: string; name: string }[]) map[e.id] = e.name;
  return map;
}

async function loadShift(id: string): Promise<ShiftRow | null> {
  const { data, error } = await run<ShiftRow>(supabaseAdmin.from("cash_shifts").select("*").eq("id", id).maybeSingle());
  if (error) throw toError(error);
  return data ?? null;
}

/** El cajero solo opera turnos de la caja de su sesión. */
function forbidOtherRegister(session: SessionPayload, shift: ShiftRow) {
  if (isSupervisor(session)) return null;
  if (!session.register_id || shift.register_id !== session.register_id) {
    return forbidden("No podés operar el turno de otra caja");
  }
  return null;
}

async function relevoCandidate(registerId: string) {
  const since = new Date(Date.now() - RELEVO_WINDOW_MS).toISOString();
  const { data } = await run<{ id: string; closed_at: string; closed_by: string | null }[]>(supabaseAdmin
    .from("cash_shifts")
    .select("id, closed_at, closed_by")
    .eq("register_id", registerId)
    .eq("status", "closed")
    .not("opened_by", "is", null)
    .not("counted_cash", "is", null)
    .gt("closed_at", since)
    .order("closed_at", { ascending: false })
    .limit(1));
  const prev = (data ?? [])[0] as { id: string; closed_at: string; closed_by: string | null } | undefined;
  if (!prev) return null;
  const { data: succ } = await run<{ id: string }[]>(supabaseAdmin
    .from("cash_shifts")
    .select("id")
    .eq("previous_shift_id", prev.id)
    .limit(1));
  if ((succ ?? []).length) return null;
  return prev;
}

// =============================================================================
// GET
//   ?register_id=…           turno actual de la caja (cajero: siempre la suya)
//   ?view=list&date_from&date_to[&store_id]   turnos para revisión (supervisor)
//   ?view=events&shift_id=…  auditoría de un turno (supervisor)
// =============================================================================
export async function GET(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();

  try {
    const { searchParams } = new URL(req.url);
    const view = searchParams.get("view") ?? "current";

    if (view === "list") {
      if (!isSupervisor(session)) return forbidden("Solo supervisores pueden revisar turnos");
      const from = searchParams.get("date_from") ?? "";
      const to = searchParams.get("date_to") ?? "";
      const storeId = searchParams.get("store_id");
      if (!DATE_RE.test(from) || !DATE_RE.test(to)) return bad("Fechas inválidas (YYYY-MM-DD)");
      if (storeId && !UUID_RE.test(storeId)) return bad("store_id inválido");
      let q = supabaseAdmin
        .from("cash_shifts")
        .select("*")
        .not("opened_by", "is", null)
        .gte("business_date", from)
        .lte("business_date", to)
        .order("business_date", { ascending: false })
        .order("opened_at", { ascending: false })
        .limit(500);
      if (storeId) q = q.eq("store_id", storeId);
      const { data, error } = await run<(ShiftRow & { reconciled_by: string | null })[]>(q);
      if (error) throw toError(error);
      const rows = data ?? [];
      const ids = rows.map((r) => r.id);
      const { data: movs } = ids.length
        ? await run<Movement[]>(supabaseAdmin.from("cash_movements").select("*").in("shift_id", ids).order("created_at"))
        : { data: [] as Movement[] };
      const movements = movs ?? [];
      const regIds = [...new Set(rows.map((r) => r.register_id))];
      const { data: regs } = regIds.length
        ? await run<{ id: string; name: string }[]>(supabaseAdmin.from("registers").select("id, name").in("id", regIds))
        : { data: [] as { id: string; name: string }[] };
      const regName: Record<string, string> = {};
      for (const r of regs ?? []) regName[r.id] = r.name;
      const names = await employeeNames([
        ...rows.flatMap((r) => [r.opened_by, r.closed_by, r.reviewed_by, r.reconciled_by]),
        ...movements.flatMap((m) => [m.employee_id, m.authorized_by]),
      ]);
      return NextResponse.json({
        shifts: rows.map((r) => ({
          ...closeResult(r),
          id: r.id,
          status: r.status,
          business_date: r.business_date,
          store_id: r.store_id,
          register_id: r.register_id,
          register_name: regName[r.register_id] ?? null,
          opened_at: r.opened_at,
          opened_by_name: r.opened_by ? names[r.opened_by] ?? null : null,
          closed_by_name: r.closed_by ? names[r.closed_by] ?? null : null,
          reviewed_by_name: r.reviewed_by ? names[r.reviewed_by] ?? null : null,
          reconciled_by_name: r.reconciled_by ? names[r.reconciled_by] ?? null : null,
          is_relevo: !!r.previous_shift_id,
          close_note: r.close_note,
          review_note: r.review_note,
          reviewed_at: r.reviewed_at,
          movements: movements
            .filter((m) => m.shift_id === r.id)
            .map((m) => ({
              ...m,
              amount: Number(m.amount),
              employee_name: names[m.employee_id] ?? null,
              authorized_by_name: m.authorized_by ? names[m.authorized_by] ?? null : null,
            })),
        })),
      });
    }

    if (view === "events") {
      if (!isSupervisor(session)) return forbidden("Solo supervisores pueden ver la auditoría");
      const shiftId = searchParams.get("shift_id") ?? "";
      if (!UUID_RE.test(shiftId)) return bad("shift_id inválido");
      const { data, error } = await run<{ employee_id: string | null }[]>(supabaseAdmin
        .from("cash_shift_events")
        .select("id, event, employee_id, data, created_at")
        .eq("shift_id", shiftId)
        .order("id"));
      if (error) throw toError(error);
      const rows = data ?? [];
      const names = await employeeNames(rows.map((r) => r.employee_id));
      return NextResponse.json({
        events: rows.map((r) => ({ ...r, employee_name: r.employee_id ? names[r.employee_id] ?? null : null })),
      });
    }

    // ---- turno actual de una caja ----
    const requestedRegister = searchParams.get("register_id");
    const registerId = isSupervisor(session) ? requestedRegister : (session.register_id ?? null);
    const mismatch = forbidCashierRegisterMismatch(session, requestedRegister);
    if (mismatch) return mismatch;
    if (!registerId || !UUID_RE.test(registerId)) return bad("register_id inválido");

    // Consulta liviana para el aviso del POS: solo si la caja tiene un turno abierto.
    if (view === "status") {
      const { data: st, error: stErr } = await run<{ id: string }[]>(supabaseAdmin
        .from("cash_shifts")
        .select("id")
        .eq("register_id", registerId)
        .eq("status", "open")
        .is("closed_at", null)
        .not("opened_by", "is", null)
        .limit(1));
      if (stErr) throw toError(stErr);
      return NextResponse.json({ register_id: registerId, open: (st ?? []).length > 0 });
    }

    type PublicShift = Pick<ShiftRow, "id" | "register_id" | "store_id" | "opened_by" | "opened_at" | "opening_cash" | "status" | "business_date" | "previous_shift_id">;
    const { data: openRows, error: openErr } = await run<PublicShift[]>(supabaseAdmin
      .from("cash_shifts")
      .select(OPEN_SHIFT_PUBLIC_COLUMNS)
      .eq("register_id", registerId)
      .eq("status", "open")
      .is("closed_at", null)
      .limit(1));
    if (openErr) throw toError(openErr);
    const open = (openRows ?? [])[0] ?? null;
    const legacyOpen = !!open && !open.opened_by;
    const shift = open && !legacyOpen ? open : null;

    let movements: Movement[] = [];
    let live: unknown = null;
    if (shift) {
      const { data: movs } = await run<Movement[]>(supabaseAdmin
        .from("cash_movements")
        .select("*")
        .eq("shift_id", shift.id)
        .order("created_at"));
      movements = movs ?? [];
      if (isSupervisor(session)) {
        // El supervisor no cuenta: puede ver el esperado en vivo.
        type Totals = Record<string, number | string>;
        const { data: t } = await run<Totals[] | Totals>(supabaseAdmin.rpc("cash_shift_compute", {
          p_shift_id: shift.id,
          p_until: new Date().toISOString(),
        }));
        const row = (Array.isArray(t) ? t[0] : t) ?? null;
        if (row) {
          const n = (k: string) => Number(row[k] ?? 0);
          live = {
            ...Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v)])),
            expected_cash:
              Math.round((Number(shift.opening_cash ?? 0) + n("cash_sales_net") + n("cash_in_total") - n("cash_out_total")) * 100) / 100,
          };
        }
      }
    }

    // Resultado del último cierre propio (para volver a verlo si recarga la página).
    let lastClosed: ReturnType<typeof closeResult> | null = null;
    if (!shift) {
      const since = new Date(Date.now() - RELEVO_WINDOW_MS).toISOString();
      let q = supabaseAdmin
        .from("cash_shifts")
        .select("*")
        .eq("register_id", registerId)
        .eq("status", "closed")
        .not("opened_by", "is", null)
        .gt("closed_at", since)
        .order("closed_at", { ascending: false })
        .limit(1);
      if (!isSupervisor(session)) q = q.eq("closed_by", session.employee_id);
      const { data: lc } = await run<ShiftRow[]>(q);
      const row = (lc ?? [])[0] ?? null;
      if (row) lastClosed = closeResult(row);
    }

    const names = await employeeNames([shift?.opened_by, ...movements.flatMap((m) => [m.employee_id, m.authorized_by])]);
    const relevo = shift ? null : await relevoCandidate(registerId);

    return NextResponse.json({
      register_id: registerId,
      shift: shift
        ? {
            ...shift,
            opening_cash: Number(shift.opening_cash ?? 0),
            opened_by_name: shift.opened_by ? names[shift.opened_by] ?? null : null,
            is_relevo: !!shift.previous_shift_id,
            movements: movements.map((m) => ({
              id: m.id,
              kind: m.kind,
              amount: Number(m.amount),
              reason: m.reason,
              created_at: m.created_at,
              employee_name: names[m.employee_id] ?? null,
              authorized_by_name: m.authorized_by ? names[m.authorized_by] ?? null : null,
            })),
          }
        : null,
      legacy_open: legacyOpen,
      can_relevo: !!relevo,
      last_closed: lastClosed,
      live,
    });
  } catch (e) {
    console.error("Error en GET /api/cash-shifts:", e);
    return bad("Error al procesar la operación", 500);
  }
}

// =============================================================================
// POST { action: "open" | "movement" | "close" | "force_close" | "review", … }
// =============================================================================
export async function POST(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return bad("Cuerpo inválido");
  }
  const action = text(body.action);

  try {
    if (action === "open") {
      const requestedRegister = typeof body.register_id === "string" ? body.register_id : null;
      const registerId = isSupervisor(session) ? requestedRegister : (session.register_id ?? null);
      const mismatch = forbidCashierRegisterMismatch(session, requestedRegister);
      if (mismatch) return mismatch;
      if (!registerId || !UUID_RE.test(registerId)) return bad("register_id inválido");
      const opening = parseMoneyInput(body.opening_cash);
      if (opening === null) return bad("Ingresá el fondo inicial contado (puede ser 0)");
      const { data, error } = await run<unknown>(supabaseAdmin.rpc("cash_shift_open", {
        p_register_id: registerId,
        p_employee_id: session.employee_id,
        p_opening_cash: opening,
        p_relevo: body.relevo === true,
      }));
      if (error) {
        const m = mapShiftRpcError(error);
        if (m.status === 500) console.error("cash_shift_open:", error);
        return bad(m.message, m.status);
      }
      const row = data as ShiftRow;
      return NextResponse.json({
        shift: { id: row.id, register_id: row.register_id, opened_at: row.opened_at, opening_cash: Number(row.opening_cash ?? 0), is_relevo: !!row.previous_shift_id },
      });
    }

    const shiftId = typeof body.shift_id === "string" ? body.shift_id : "";
    if (!UUID_RE.test(shiftId)) return bad("shift_id inválido");
    const shift = await loadShift(shiftId);
    if (!shift) return bad("El turno no existe", 404);
    const other = forbidOtherRegister(session, shift);
    if (other) return other;

    if (action === "movement") {
      // Antes de pedir el PIN del supervisor: con el turno cerrado no hay movimientos.
      if (shift.status !== "open" || shift.closed_at) return bad("el turno ya está cerrado", 409);
      const kind = body.kind === "retiro" || body.kind === "ingreso" ? body.kind : null;
      if (!kind) return bad("Tipo de movimiento inválido");
      const amount = parseMoneyInput(body.amount);
      if (amount === null || amount <= 0) return bad("Ingresá un importe mayor a 0");
      const reason = text(body.reason).trim();
      if (reason.length < 3) return bad("Indicá el motivo (mínimo 3 letras)");
      if (reason.length > 200) return bad("El motivo no puede superar 200 caracteres");

      // Fase 2.2b: retiros e ingresos requieren autorización del supervisor (la
      // base también lo exige: cash_movement_add rechaza un movimiento sin supervisor).
      let authorizedBy: string | null = isSupervisor(session) ? session.employee_id : null;
      if (!isSupervisor(session)) {
        const label = kind === "retiro" ? "Un retiro de efectivo" : "Un ingreso de efectivo";
        const auth = await verifySupervisorPin(req, body.supervisor_code, body.supervisor_pin, label);
        if (!auth.ok) return bad(auth.error, auth.status);
        authorizedBy = auth.supervisor.id;
      }
      const { data, error } = await run<unknown>(supabaseAdmin.rpc("cash_movement_add", {
        p_shift_id: shiftId,
        p_kind: kind,
        p_amount: amount,
        p_reason: reason,
        p_employee_id: session.employee_id,
        p_authorized_by: authorizedBy,
      }));
      if (error) {
        const m = mapShiftRpcError(error);
        if (m.status === 500) console.error("cash_movement_add:", error);
        return bad(m.message, m.status);
      }
      const mv = data as Movement;
      return NextResponse.json({ movement: { id: mv.id, kind: mv.kind, amount: Number(mv.amount), reason: mv.reason, created_at: mv.created_at } });
    }

    if (action === "close") {
      const counted = parseMoneyInput(body.counted_cash);
      if (counted === null) return bad("Ingresá el efectivo que contaste en la caja");
      const debit = optionalMoney(body.declared_debit);
      const credit = optionalMoney(body.declared_credit);
      const mp = optionalMoney(body.declared_mp);
      if (debit === undefined || credit === undefined || mp === undefined) {
        return bad("Los totales de cierre de lote tienen que ser importes válidos");
      }
      const note = text(body.note).trim().slice(0, 300) || null;
      const { data, error } = await run<unknown>(supabaseAdmin.rpc("cash_shift_close", {
        p_shift_id: shiftId,
        p_employee_id: session.employee_id,
        p_counted_cash: counted,
        p_declared_debit: debit,
        p_declared_credit: credit,
        p_declared_mp: mp,
        p_note: note,
        p_admin: false,
      }));
      if (error) {
        const m = mapShiftRpcError(error);
        if (m.status === 500) console.error("cash_shift_close:", error);
        return bad(m.message, m.status);
      }
      return NextResponse.json({ result: closeResult(data as ShiftRow) });
    }

    if (action === "force_close") {
      if (!isSupervisor(session)) return forbidden("Solo un supervisor puede cerrar un turno sin conteo");
      const reason = text(body.reason).trim();
      if (reason.length < 3) return bad("Indicá el motivo del cierre administrativo");
      const { data, error } = await run<unknown>(supabaseAdmin.rpc("cash_shift_close", {
        p_shift_id: shiftId,
        p_employee_id: session.employee_id,
        p_counted_cash: null,
        p_declared_debit: null,
        p_declared_credit: null,
        p_declared_mp: null,
        p_note: reason.slice(0, 300),
        p_admin: true,
      }));
      if (error) {
        const m = mapShiftRpcError(error);
        if (m.status === 500) console.error("cash_shift_close(admin):", error);
        return bad(m.message, m.status);
      }
      return NextResponse.json({ result: closeResult(data as ShiftRow) });
    }

    if (action === "review") {
      if (!isSupervisor(session)) return forbidden("Solo un supervisor puede revisar turnos");
      const note = text(body.note).trim();
      if (note.length < 3) return bad("Escribí una nota de revisión");
      const debit = optionalMoney(body.declared_debit);
      const credit = optionalMoney(body.declared_credit);
      const mp = optionalMoney(body.declared_mp);
      if (debit === undefined || credit === undefined || mp === undefined) {
        return bad("Los totales de cierre de lote tienen que ser importes válidos");
      }
      const { data, error } = await run<unknown>(supabaseAdmin.rpc("cash_shift_review", {
        p_shift_id: shiftId,
        p_supervisor_id: session.employee_id,
        p_note: note.slice(0, 500),
        p_declared_debit: debit,
        p_declared_credit: credit,
        p_declared_mp: mp,
      }));
      if (error) {
        const m = mapShiftRpcError(error);
        if (m.status === 500) console.error("cash_shift_review:", error);
        return bad(m.message, m.status);
      }
      return NextResponse.json({ result: closeResult(data as ShiftRow) });
    }

    return bad("Acción inválida");
  } catch (e) {
    console.error("Error en POST /api/cash-shifts:", e);
    return bad("Error al procesar la operación", 500);
  }
}
