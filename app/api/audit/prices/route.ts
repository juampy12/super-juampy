export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { forbidden, getSessionFromRequest, isSupervisor, unauthorized } from "@/lib/session";

// Fase 3 — Historial de cambios de precio (product_price_log) para la pantalla
// de Auditoría de operaciones. Solo supervisores, solo lectura, máximo 500 filas.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
type LogRow = { id: number; product_id: string | null; old_price: number | string | null; new_price: number | string; source: string; employee_id: string | null; created_at: string; product_sku: string | null; product_name: string | null };

async function run<T>(p: PromiseLike<unknown>): Promise<{ data: T | null; error: unknown }> {
  return (await p) as { data: T | null; error: unknown };
}

function nextDay(d: string) {
  const x = new Date(`${d}T00:00:00.000Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
}

export async function GET(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();
  if (!isSupervisor(session)) return forbidden("Solo supervisores pueden ver la auditoría");
  const sp = new URL(req.url).searchParams;
  const from = sp.get("from") ?? "";
  const to = sp.get("to") ?? "";
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) return NextResponse.json({ error: "Rango de fechas inválido" }, { status: 400 });
  try {
    // Argentina UTC-3 fijo: 00:00 AR = 03:00 UTC.
    const { data, error } = await run<LogRow[]>(supabaseAdmin
      .from("product_price_log")
      .select("id, product_id, old_price, new_price, source, employee_id, created_at, product_sku, product_name")
      .gte("created_at", `${from}T03:00:00.000Z`)
      .lt("created_at", `${nextDay(to)}T03:00:00.000Z`)
      .order("created_at", { ascending: false })
      .limit(500));
    if (error) throw error instanceof Error ? error : new Error("product_price_log");
    const rows = data ?? [];
    const pids = [...new Set(rows.map((r) => r.product_id).filter((x): x is string => !!x))];
    const eids = [...new Set(rows.map((r) => r.employee_id).filter((x): x is string => !!x))];
    const [{ data: products }, { data: emps }] = await Promise.all([
      pids.length ? run<{ id: string; name: string; sku: string }[]>(supabaseAdmin.from("products").select("id, name, sku").in("id", pids)) : Promise.resolve({ data: [] as { id: string; name: string; sku: string }[], error: null }),
      eids.length ? run<{ id: string; name: string }[]>(supabaseAdmin.from("employees").select("id, name").in("id", eids)) : Promise.resolve({ data: [] as { id: string; name: string }[], error: null }),
    ]);
    const pmap = new Map((products ?? []).map((p) => [p.id, p]));
    const emap = new Map((emps ?? []).map((e) => [e.id, e.name]));
    return NextResponse.json({
      changes: rows.map((r) => ({
        id: r.id,
        at: r.created_at,
        product_id: r.product_id,
        // Fase 4: si el producto se borró, el historial conserva código y nombre.
        product_name: (r.product_id ? pmap.get(r.product_id)?.name : null) ?? r.product_name ?? null,
        sku: (r.product_id ? pmap.get(r.product_id)?.sku : null) ?? r.product_sku ?? null,
        deleted: r.product_id === null,
        old_price: r.old_price === null ? null : Number(r.old_price),
        new_price: Number(r.new_price),
        source: r.source,
        employee_name: r.employee_id ? emap.get(r.employee_id) ?? null : null,
      })),
      truncated: rows.length === 500,
    });
  } catch (e) {
    console.error("Error en /api/audit/prices:", e);
    return NextResponse.json({ error: "Error al procesar la operación" }, { status: 500 });
  }
}
