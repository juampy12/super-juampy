import { NextResponse } from "next/server";
import { supabaseAdminAs } from "@/lib/supabaseAdmin";
import { priceRoundsToZero, PRICE_TOO_SMALL_MSG } from "@/lib/money";
import { getSessionFromRequest, isSupervisor, unauthorized, forbidden } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PriceUpdate = {
  productId: string;
  price: number;
  cost_net?: number;
  markup_rate?: number;
  name?: string;
  units_per_case?: number;
};

// Tope por request: el cliente ya divide en lotes (ver importar-precios/page.tsx),
// esto es una segunda barrera por si alguien llama el endpoint directo con un
// array gigante — un solo UPDATE...unnest() con miles de filas sigue siendo
// rápido, pero el payload/parseo de JSON no debería crecer sin límite.
const MAX_BATCH = 1000;

export async function POST(req: Request) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return unauthorized();
    if (!isSupervisor(session)) return forbidden("Solo supervisores pueden modificar precios");

    const body = await req.json();
    const updates: PriceUpdate[] = body?.updates ?? [];

    if (!Array.isArray(updates) || updates.length === 0) {
      return NextResponse.json({ ok: false, error: "Sin actualizaciones" }, { status: 400 });
    }
    if (updates.length > MAX_BATCH) {
      return NextResponse.json(
        { ok: false, error: `Máximo ${MAX_BATCH} productos por request — dividí en lotes más chicos` },
        { status: 400 }
      );
    }

    const ids: string[] = [];
    const prices: number[] = [];
    const costNets: (number | null)[] = [];
    const markupRates: (number | null)[] = [];
    const vatRates: (number | null)[] = [];
    const names: (string | null)[] = [];
    const unitsPerCase: (number | null)[] = [];
    const errors: string[] = [];

    for (const item of updates) {
      const price = Math.round(Number(item.price) * 100) / 100;
      if (!item.productId || !Number.isFinite(price) || price < 0) {
        errors.push(`Dato inválido: ${JSON.stringify(item)}`);
        continue;
      }
      if (priceRoundsToZero(Number(item.price))) {
        errors.push(`${PRICE_TOO_SMALL_MSG} (${JSON.stringify(item)})`);
        continue;
      }

      // cost_net es opcional por item — si no viene o es inválido, se manda null
      // y la función SQL conserva el costo actual del producto sin pisarlo.
      // markup_rate y vat_rate van siempre atados a cost_net: el precio del
      // importador es costo × (1 + margen%) sin IVA aplicado por separado,
      // así que vat_rate=0 mantiene el "precio sugerido" de /products
      // consistente con el price real guardado.
      let costNet: number | null = null;
      let markupRate: number | null = null;
      let vatRate: number | null = null;
      if (item.cost_net !== undefined) {
        const parsedCost = Math.round(Number(item.cost_net) * 100) / 100;
        if (Number.isFinite(parsedCost) && parsedCost >= 0) {
          costNet = parsedCost;
          vatRate = 0;
          const parsedMarkup = Number(item.markup_rate ?? 0);
          markupRate = Number.isFinite(parsedMarkup) && parsedMarkup >= 0 ? parsedMarkup : 0;
        } else {
          errors.push(`cost_net inválido para ${item.productId}: ${JSON.stringify(item.cost_net)}`);
        }
      }

      // name es opcional por item — solo viene cuando el checkbox "Actualizar
      // también el nombre desde la lista" está tildado en /importar-precios.
      // Vacío/undefined = null = la función SQL conserva el nombre actual.
      const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : null;

      // units_per_case es opcional por item — solo viene cuando "Precio por
      // bulto" está tildado y esa fila tiene unidades resueltas (detectadas o
      // corregidas a mano). undefined/inválido = null = no tocar la columna.
      const parsedUnits = Number(item.units_per_case);
      const unitsPerCaseItem =
        Number.isFinite(parsedUnits) && parsedUnits > 0 ? Math.round(parsedUnits) : null;

      ids.push(item.productId);
      prices.push(price);
      costNets.push(costNet);
      markupRates.push(markupRate);
      vatRates.push(vatRate);
      names.push(name);
      unitsPerCase.push(unitsPerCaseItem);
    }

    // Un solo UPDATE ... FROM unnest() para todo el lote en vez de N updates
    // secuenciales — evita el timeout de la función serverless con imports grandes.
    let updated = 0;
    if (ids.length > 0) {
      const { data, error } = await supabaseAdminAs(session.employee_id, "importacion").rpc("bulk_update_product_prices_v3", {
        p_ids: ids,
        p_prices: prices,
        p_cost_nets: costNets,
        p_markup_rates: markupRates,
        p_vat_rates: vatRates,
        p_names: names,
        p_units_per_case: unitsPerCase,
      });

      if (error) {
        console.error("Error en bulk_update_product_prices_v3:", error);
        return NextResponse.json({ ok: false, error: "Error actualizando precios" }, { status: 500 });
      }
      updated = data ?? 0;
    }

    return NextResponse.json({ ok: true, updated, errors });
  } catch (e: any) {
    console.error("Error en bulk-price-import:", e);
    return NextResponse.json({ ok: false, error: "Error inesperado" }, { status: 500 });
  }
}
