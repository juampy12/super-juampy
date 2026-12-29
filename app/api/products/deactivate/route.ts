import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getSessionFromRequest, isSupervisor, unauthorized, forbidden } from "@/lib/session";

export async function POST(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();
  if (!isSupervisor(session)) return forbidden("Solo supervisores pueden desactivar productos");
  try {
    const body = await req.json();

    const id = String(body?.id ?? "").trim();
    if (!id) return NextResponse.json({ ok: false, error: "Falta id" }, { status: 400 });

    const { data, error } = await supabaseAdmin
      .from("products")
      .update({ active: false })
      .eq("id", id)
      .select("id,sku,name,price,active")
      .maybeSingle();

    if (error) {
      console.error("Error desactivando producto:", error);
      return NextResponse.json({ ok: false, error: "Error al procesar la operación" }, { status: 500 });
    }

    if (!data) return NextResponse.json({ ok: false, error: "El producto no existe" }, { status: 404 });
    return NextResponse.json({ ok: true, product: data });
  } catch (e: any) {
    console.error("Error inesperado en /api/products/deactivate:", e);
    return NextResponse.json({ ok: false, error: "Error inesperado" }, { status: 500 });
  }
}
