import { NextResponse } from "next/server";
import { getSessionFromRequest, unauthorized } from "@/lib/session";
import { lookupProductCode } from "@/lib/productLookup";

// GET /api/products/catalog-lookup?code=…
// Solo lectura. Lo usa el alta de /catalogo al escanear un código:
//   { ok: true, status: "exists",   product: { id, sku, plu, name, price, active } }
//   { ok: true, status: "conflict", products: [...] }   (fase 3: más de un activo equivalente)
//   { ok: true, status: "catalog",  catalog: { ean, nombre, marca, cantidad, unidad }, suggested_name }
//   { ok: true, status: "none" }
// Fase 3: la lógica vive en lib/productLookup.ts (la misma que la carga rápida).
// Entre equivalentes (4166 = 000000004166) gana el ACTIVO; si solo hay
// inactivos se devuelve el inactivo (active: false) para ofrecer reactivarlo.

export async function GET(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();

  try {
    const r = await lookupProductCode(new URL(req.url).searchParams.get("code"));
    const mini = (p: { id: string; sku: string; plu: string | null; name: string; price: number; active: boolean }) => ({
      id: p.id, sku: p.sku, plu: p.plu, name: p.name, price: p.price, active: p.active,
    });
    switch (r.status) {
      case "exists":
      case "exists_no_price":
        return NextResponse.json({ ok: true, status: "exists", product: mini(r.product), price_missing: r.status === "exists_no_price" });
      case "inactive":
        return NextResponse.json({ ok: true, status: "exists", product: mini(r.products[0]), inactive_count: r.products.length });
      case "conflict":
        return NextResponse.json({ ok: true, status: "conflict", products: r.products.map(mini) });
      case "catalog":
        return NextResponse.json({ ok: true, status: "catalog", catalog: r.catalog, suggested_name: r.suggested_name });
      default:
        return NextResponse.json({ ok: true, status: "none", kind: r.status });
    }
  } catch (e) {
    console.error("products/catalog-lookup error:", e);
    return NextResponse.json({ ok: false, error: "Error al buscar el código" }, { status: 500 });
  }
}
