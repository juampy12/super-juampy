import { NextResponse } from "next/server";
import { getSessionFromRequest, isSupervisor, unauthorized, forbidden } from "@/lib/session";
import { applyScaleConfig } from "@/lib/scaleConfig";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Configuración de balanza de un producto existente (Fase 7B):
//   { id, plu, is_weighted? }  → con PLU queda pesable; "no pesable" quita el PLU.
// Valida formato (1 a 5 dígitos) y que ningún otro producto activo use el PLU.
// No toca precio, stock ni código.
export async function POST(req: Request) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return unauthorized();
    if (!isSupervisor(session)) return forbidden("Solo supervisores pueden modificar productos");

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const id = typeof body?.id === "string" ? body.id.trim() : "";
    if (!id) return NextResponse.json({ ok: false, error: "Falta id" }, { status: 400 });

    const r = await applyScaleConfig(id, { plu: body?.plu, is_weighted: body?.is_weighted });
    if (!r.ok) return NextResponse.json({ ok: false, error: r.error }, { status: r.status });
    return NextResponse.json({ ok: true, is_weighted: r.is_weighted, plu: r.plu });
  } catch (e: unknown) {
    console.error("Error inesperado en /api/products/update-plu:", e);
    return NextResponse.json({ ok: false, error: "Error inesperado" }, { status: 500 });
  }
}
