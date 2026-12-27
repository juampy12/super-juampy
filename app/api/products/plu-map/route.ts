import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getSessionFromRequest, unauthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Fase 6A — PLU de balanza de los productos activos (solo lectura), para que el
// POS reconozca etiquetas de balanza también sin conexión. Mismos datos que
// /api/products/by-plu, en una sola lista.
export async function GET(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();
  const { data, error } = await supabaseAdmin
    .from("products")
    .select("id, name, sku, plu")
    .eq("active", true)
    .not("plu", "is", null)
    .limit(5000);
  if (error) {
    console.error("plu-map error:", error);
    return NextResponse.json({ error: "Error cargando PLU" }, { status: 500 });
  }
  return NextResponse.json({ items: data ?? [] });
}
