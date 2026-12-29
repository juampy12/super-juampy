import { fetchAllPages } from "@/lib/fetchAllRows";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getSessionFromRequest, isSupervisor, unauthorized, forbidden } from "@/lib/session";

export async function POST(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();

  const body = await req.json().catch(() => ({}));
  const query = typeof body.query === "string" ? body.query.trim() || null : null;
  let store_id: string = body.store_id ?? "";

  if (!isSupervisor(session)) {
    if (!session.store_id) return forbidden("Sin sucursal asignada");
    if (store_id && store_id !== session.store_id)
      return forbidden("Sin acceso a esa sucursal");
    store_id = session.store_id;
  }

  if (!store_id) {
    return NextResponse.json({ error: "Falta store_id" }, { status: 400 });
  }

  try {
    const rows = await fetchAllPages(() => supabaseAdmin.rpc("pos_stock_minimums", {
      p_store: store_id,
      p_query: query,
    }).order("missing", { ascending: false }).order("name").order("id"));
    const limit = Number(body.limit);
    return NextResponse.json(Number.isInteger(limit) && limit > 0 ? rows.slice(0, limit) : rows);
  } catch (err) {
    console.error("stock/low:", err);
    return NextResponse.json({ error: "Error consultando mínimos y stock" }, { status: 500 });
  }
}
