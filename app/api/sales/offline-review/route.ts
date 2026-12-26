export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { forbidden, getSessionFromRequest, isSupervisor, unauthorized } from "@/lib/session";

// Fase 4 — Conciliación de ventas offline.
// GET  ?status=pendiente|conciliada  → ventas offline marcadas (máx. 300)
// GET  ?status=diferencia_precio → ventas offline con diferencia de precio (informativo)
// POST { sale_id, note, assignment? } → el supervisor deja constancia de lo que
//   verificó. Conciliar NO cambia importes ni stock. Fase 4.1: una venta
//   "pendiente de asignación" (cobrada en un turno o día ya cerrado) necesita
//   que el supervisor elija dónde va: turno_original | recepcion | ajuste_dia_cerrado.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type SaleRow = {
  id: string; created_at: string; declared_sold_at: string | null; offline_sold_at: string | null;
  total: number | string; client_total: number | string | null; store_id: string | null; register_id: string | null;
  reference_total: number | string | null; price_difference: number | string | null;
  status: string; offline_review: string; offline_review_reasons: string[] | null;
  offline_reviewed_by: string | null; offline_reviewed_at: string | null; offline_review_note: string | null;
  payment: { method?: string; total_paid?: number } | null;
};

async function run<T>(p: PromiseLike<unknown>): Promise<{ data: T | null; error: { code?: string; message?: string } | null }> {
  return (await p) as { data: T | null; error: { code?: string; message?: string } | null };
}

export async function GET(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();
  if (!isSupervisor(session)) return forbidden("Solo supervisores pueden conciliar ventas offline");
  const q = new URL(req.url).searchParams.get("status");
  const status = q === "conciliada" ? "conciliada" : q === "diferencia_precio" ? "diferencia_precio" : "pendiente";
  const cols = "id, created_at, declared_sold_at, offline_sold_at, total, client_total, reference_total, price_difference, store_id, register_id, status, offline_review, offline_review_reasons, offline_reviewed_by, offline_reviewed_at, offline_review_note, payment";
  const base = supabaseAdmin.from("sales").select(cols);
  const filtered = status === "diferencia_precio"
    ? base.not("price_difference", "is", null).neq("price_difference", 0)
    : base.eq("offline_review", status);
  const { data, error } = await run<SaleRow[]>(filtered.order("created_at", { ascending: false }).limit(300));
  if (error) {
    console.error("Error en /api/sales/offline-review:", error);
    return NextResponse.json({ error: "Error al procesar la operación" }, { status: 500 });
  }
  const rows = data ?? [];
  const eids = [...new Set(rows.map((r) => r.offline_reviewed_by).filter((x): x is string => !!x))];
  const { data: emps } = eids.length
    ? await run<{ id: string; name: string }[]>(supabaseAdmin.from("employees").select("id, name").in("id", eids))
    : { data: [] as { id: string; name: string }[] };
  const emap = new Map((emps ?? []).map((e) => [e.id, e.name]));
  return NextResponse.json({
    sales: rows.map((r) => ({
      id: r.id,
      received_at: r.created_at,
      declared_sold_at: r.declared_sold_at,
      counted_at: r.offline_sold_at ?? r.created_at,
      total: Number(r.total),
      client_total: r.client_total === null ? null : Number(r.client_total),
      reference_total: r.reference_total === null ? null : Number(r.reference_total),
      price_difference: r.price_difference === null ? null : Number(r.price_difference),
      pending_assignment: r.status === "pendiente_asignacion",
      review: r.offline_review,
      paid: r.payment?.total_paid ?? null,
      method: r.payment?.method ?? null,
      store_id: r.store_id,
      register_id: r.register_id,
      voided: r.status === "anulada",
      reasons: r.offline_review_reasons ?? [],
      reviewed_by: r.offline_reviewed_by ? emap.get(r.offline_reviewed_by) ?? null : null,
      reviewed_at: r.offline_reviewed_at,
      note: r.offline_review_note,
    })),
    truncated: rows.length === 300,
  });
}

export async function POST(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();
  if (!isSupervisor(session)) return forbidden("Solo supervisores pueden conciliar ventas offline");
  const body = (await req.json().catch(() => null)) as { sale_id?: unknown; note?: unknown; assignment?: unknown; assign_to_shift?: unknown } | null;
  const ASSIGN = new Set(["turno_original", "recepcion", "ajuste_dia_cerrado"]);
  // assign_to_shift (fase 4) se sigue aceptando como "turno_original".
  const assignment = typeof body?.assignment === "string" && ASSIGN.has(body.assignment)
    ? body.assignment
    : body?.assign_to_shift === true ? "turno_original" : null;
  const saleId = typeof body?.sale_id === "string" ? body.sale_id : "";
  const note = typeof body?.note === "string" ? body.note.trim() : "";
  if (!UUID_RE.test(saleId)) return NextResponse.json({ error: "Venta inválida" }, { status: 400 });
  if (note.length < 3 || note.length > 500) return NextResponse.json({ error: "Escribí qué verificaste (3 a 500 caracteres)" }, { status: 400 });
  const { data, error } = await run<{ status: string; sale_id: string; reviewed_at: string | null; assignment: string | null; adjustment_id: number | null }[]>(
    supabaseAdmin.rpc("sale_offline_reconcile", { p_sale_id: saleId, p_employee_id: session.employee_id, p_note: note, p_assignment: assignment }),
  );
  if (error) {
    const msg = String(error.message ?? "");
    if (msg.startsWith("no_supervisor")) return forbidden("Solo supervisores pueden conciliar ventas offline");
    if (msg.startsWith("nota_invalida")) return NextResponse.json({ error: msg.replace(/^[a-z_]+:\s*/, "") }, { status: 400 });
    if (/^(no_asignable|dia_cerrado|sin_cierre|asignacion_requerida|asignacion_no_corresponde):/.test(msg)) {
      return NextResponse.json({ error: msg.replace(/^[a-z_]+:\s*/, ""), code: msg.split(":")[0] }, { status: 409 });
    }
    console.error("Error en sale_offline_reconcile:", error);
    return NextResponse.json({ error: "Error al procesar la operación" }, { status: 500 });
  }
  const r = (data ?? [])[0];
  if (r?.status === "reconciled") return NextResponse.json({ ok: true, reviewed_at: r.reviewed_at, assignment: r.assignment, assigned: !!r.assignment && r.assignment !== "recepcion", adjustment_id: r.adjustment_id });
  if (r?.status === "not_pending") return NextResponse.json({ error: "Esa venta ya estaba conciliada" }, { status: 409 });
  return NextResponse.json({ error: "La venta no existe" }, { status: 404 });
}
