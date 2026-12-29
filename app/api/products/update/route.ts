import { NextResponse } from "next/server";
import { supabaseAdmin, supabaseAdminAs } from "@/lib/supabaseAdmin";
import { priceRoundsToZero, PRICE_TOO_SMALL_MSG } from "@/lib/money";
import { getSessionFromRequest, isSupervisor, unauthorized, forbidden } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isProvided(v: any) {
  return v !== undefined && v !== null && v !== "";
}

export async function POST(req: Request) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return unauthorized();
    if (!isSupervisor(session)) return forbidden("Solo supervisores pueden modificar productos");

    const body = await req.json();

    const productId = String(body?.productId ?? body?.product_id ?? "").trim();
    if (!productId) {
      return NextResponse.json({ ok: false, error: "Falta productId" }, { status: 400 });
    }

    // Precio actual, para sellar price_updated_at solo si realmente cambia
    // (mismo criterio que bulk_update_product_prices_v3 con IS DISTINCT FROM).
    // Si la consulta falla, se sella igual — más seguro asumir "cambió" que
    // dejar el sello desactualizado.
    const { data: currentRow } = await supabaseAdmin
      .from("products")
      .select("price")
      .eq("id", productId)
      .maybeSingle();
    const currentPrice = currentRow ? Number(currentRow.price) : null;

    // ✅ Modo manual SOLO si el front lo indica explícitamente
    const useFinal = body?.use_final_price === true;

    if (useFinal) {
      if (!isProvided(body?.final_price)) {
        return NextResponse.json(
          { ok: false, error: "Falta final_price en modo manual" },
          { status: 400 }
        );
      }

      let finalPrice = Number(body.final_price);
      if (!Number.isFinite(finalPrice) || finalPrice < 0) {
        return NextResponse.json({ ok: false, error: "final_price inválido" }, { status: 400 });
      }
      if (priceRoundsToZero(finalPrice)) {
        return NextResponse.json({ ok: false, error: PRICE_TOO_SMALL_MSG }, { status: 400 });
      }
      finalPrice = Math.round(finalPrice * 100) / 100;

      const priceChanged = currentPrice === null || Math.abs(finalPrice - currentPrice) > 0.009;

      const { data, error } = await supabaseAdminAs(session.employee_id, "edicion")
        .from("products")
        .update({
          price: finalPrice,
          ...(priceChanged ? { price_updated_at: new Date().toISOString() } : {}),
        })
        .eq("id", productId).select("id").maybeSingle();

      if (error) {
        console.error("Error actualizando precio directo:", error);
        return NextResponse.json({ ok: false, error: "Error al procesar la operación" }, { status: 500 });
      }

      if (!data) return NextResponse.json({ ok: false, error: "El producto no existe" }, { status: 404 });
    return NextResponse.json({ ok: true, price: finalPrice, mode: "direct" });
    }

    // ✅ Modo cálculo: acá sí esperamos cost/vat/markup
    const cost_net = Number(body?.cost_net);
    const vat_rate = Number(body?.vat_rate);
    const markup_rate = Number(body?.markup_rate);
    const units_per_case = isProvided(body?.units_per_case) ? Number(body.units_per_case) : 1;

    if (!Number.isFinite(cost_net) || cost_net < 0) {
      return NextResponse.json({ ok: false, error: "cost_net inválido" }, { status: 400 });
    }
    if (!Number.isFinite(vat_rate) || vat_rate < 0) {
      return NextResponse.json({ ok: false, error: "vat_rate inválido" }, { status: 400 });
    }
    if (!Number.isFinite(markup_rate) || markup_rate < 0) {
      return NextResponse.json({ ok: false, error: "markup_rate inválido" }, { status: 400 });
    }
    if (!Number.isFinite(units_per_case) || units_per_case <= 0) {
      return NextResponse.json({ ok: false, error: "units_per_case inválido" }, { status: 400 });
    }

    const withVat = cost_net * (1 + vat_rate / 100);
    const rawPrice = withVat * (1 + markup_rate / 100);
    if (priceRoundsToZero(rawPrice)) {
      return NextResponse.json({ ok: false, error: PRICE_TOO_SMALL_MSG }, { status: 400 });
    }
    const finalPrice = Math.round(rawPrice * 100) / 100;

    const priceChanged = currentPrice === null || Math.abs(finalPrice - currentPrice) > 0.009;

    const { data, error } = await supabaseAdminAs(session.employee_id, "edicion")
      .from("products")
      .update({
        cost_net,
        vat_rate,
        markup_rate,
        units_per_case,
        price: finalPrice,
        ...(priceChanged ? { price_updated_at: new Date().toISOString() } : {}),
      })
      .eq("id", productId).select("id").maybeSingle();

    if (error) {
      console.error("Error actualizando producto:", error);
      return NextResponse.json({ ok: false, error: "Error al procesar la operación" }, { status: 500 });
    }

    if (!data) return NextResponse.json({ ok: false, error: "El producto no existe" }, { status: 404 });
    return NextResponse.json({ ok: true, price: finalPrice, mode: "calc" });
  } catch (e: any) {
    console.error("Error inesperado en /api/products/update:", e);
    return NextResponse.json({ ok: false, error: "Error inesperado" }, { status: 500 });
  }
}
