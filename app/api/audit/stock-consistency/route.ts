export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { forbidden, getSessionFromRequest, isSupervisor, unauthorized } from "@/lib/session";

// Fase 4 — Inconsistencias entre existencias y movimientos (solo lectura).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Row = { kind: string; store_id: string | null; product_id: string; product_name: string; stock: number | string | null; movements_sum: number | string | null; difference: number | string | null; sale_id: string | null };

export async function GET(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();
  if (!isSupervisor(session)) return forbidden("Solo supervisores pueden ver la auditoría");
  const storeId = new URL(req.url).searchParams.get("store_id");
  const t0 = Date.now();
  const { data, error } = (await supabaseAdmin
    .rpc("stock_consistency_report", { p_store_id: storeId && UUID_RE.test(storeId) ? storeId : null })
    .limit(2000)) as { data: Row[] | null; error: unknown };
  if (error) {
    console.error("Error en stock_consistency_report:", error);
    return NextResponse.json({ error: "Error al procesar la operación" }, { status: 500 });
  }
  const rows = data ?? [];
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.kind] = (counts[r.kind] ?? 0) + 1;
  return NextResponse.json({
    counts,
    rows: rows.slice(0, 300).map((r) => ({
      kind: r.kind, store_id: r.store_id, product_id: r.product_id, product_name: r.product_name,
      stock: r.stock === null ? null : Number(r.stock),
      movements_sum: r.movements_sum === null ? null : Number(r.movements_sum),
      difference: r.difference === null ? null : Number(r.difference),
      sale_id: r.sale_id,
    })),
    // PostgREST devuelve hasta 1000 filas: en ese caso los conteos son "al menos".
    truncated: rows.length > 300,
    capped: rows.length >= 1000,
    ms: Date.now() - t0,
  });
}
