import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getSessionFromRequest, isSupervisor, unauthorized, forbidden } from "@/lib/session";

export async function POST(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();
  if (!isSupervisor(session)) return forbidden("Solo supervisores pueden modificar productos");
  try {
    const body = await req.json();
    const id = String(body?.id ?? "").trim();
    const active = Boolean(body?.active ?? false);

    if (!id) {
      return NextResponse.json({ ok: false, error: "Falta id" }, { status: 400 });
    }

    const { data, error } = await supabaseAdmin
      .from("products")
      .update({ active })
      .eq("id", id)
      .select("id,sku,name,price,active")
      .maybeSingle();

    if (error && error.code === "23505") {
      // Fase 4: reactivar no puede dejar dos productos activos con el mismo código.
      return NextResponse.json(
        { ok: false, error: "No se puede reactivar: ya hay un producto activo con ese código (o uno equivalente). Revisalo en Catálogo." },
        { status: 409 },
      );
    }
    if (error) {
      console.error("Error actualizando estado de producto:", error);
      return NextResponse.json({ ok: false, error: "Error al procesar la operación" }, { status: 500 });
    }

    if (!data) return NextResponse.json({ ok: false, error: "El producto no existe" }, { status: 404 });
    return NextResponse.json({ ok: true, product: data });
  } catch (e: any) {
    console.error("Error inesperado en /api/products/update-active:", e);
    return NextResponse.json({ ok: false, error: "Error inesperado" }, { status: 500 });
  }
}
