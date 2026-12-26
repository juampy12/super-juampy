import { NextResponse } from "next/server";
import { supabaseAdmin, supabaseAdminAs } from "@/lib/supabaseAdmin";
import { priceRoundsToZero } from "@/lib/money";
import { getSessionFromRequest, isSupervisor, unauthorized, forbidden } from "@/lib/session";

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function yyyymmdd(d: Date) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
}

async function generateOwnSku() {
  // Formato: JP-YYYYMMDD-XXXX
  const base = `JP-${yyyymmdd(new Date())}-`;

  for (let i = 0; i < 8; i++) {
    const suffix = String(Math.floor(Math.random() * 10000)).padStart(4, "0");
    const sku = base + suffix;

    const { data, error } = await supabaseAdmin
      .from("products")
      .select("id")
      .eq("sku", sku)
      .limit(1);

    if (error) {
      // Si falla el check, igualmente probamos otro
      continue;
    }
    if (!data || data.length === 0) return sku;
  }

  // fallback (casi imposible llegar acá)
  return base + String(Date.now()).slice(-4);
}

export async function POST(req: Request) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return unauthorized();
    if (!isSupervisor(session)) return forbidden("Solo supervisores pueden crear productos");

    const body = await req.json();

    const name = String(body?.name ?? "").trim();
    if (!name) {
      return NextResponse.json({ ok: false, error: "Falta name" }, { status: 400 });
    }

const is_own = Boolean(body?.is_own ?? body?.is_own_product ?? false);

    let sku = body?.sku != null ? String(body.sku).trim() : "";
    if (!is_own && !sku) {
      return NextResponse.json(
        { ok: false, error: "Falta sku (para productos no propios)" },
        { status: 400 }
      );
    }

    if (is_own && !sku) {
      sku = await generateOwnSku();
    }

    const is_weighted = Boolean(body?.is_weighted ?? false);

const cost_net = Number(body?.cost_net ?? 0);
const vat_rate = Number(body?.vat_rate ?? 21);
const markup_rate = Number(body?.markup_rate ?? 0);
const units_per_case = Math.max(1, Number(body?.units_per_case ?? 1));

// ✅ Soporte precio final manual
const use_final_price = Boolean(body?.use_final_price ?? body?.use_final ?? false);
const manual_final = body?.final_price != null ? Number(body.final_price) : NaN;

// Precio final = manual (si corresponde) o cálculo por costo
let finalPrice: number;

if (use_final_price) {
  if (!Number.isFinite(manual_final) || manual_final <= 0 || priceRoundsToZero(manual_final)) {
    return NextResponse.json(
      { ok: false, error: "Precio final manual inválido" },
      { status: 400 }
    );
  }
  finalPrice = Math.round(manual_final * 100) / 100;
} else {
  // Evita crear productos con precio 0 por error
  if (!Number.isFinite(cost_net) || cost_net <= 0) {
    return NextResponse.json(
      { ok: false, error: "Costo neto inválido (o 0). Cargá costo o marcá precio final manual." },
      { status: 400 }
    );
  }

  // Precio final = costo * (1 + IVA%) * (1 + margen%)
  const withVat = cost_net * (1 + vat_rate / 100);
  finalPrice = Math.round(withVat * (1 + markup_rate / 100) * 100) / 100;
}

    // Stock inicial (opcional): validar ANTES de crear el producto para no
    // dejar un alta a medias si falta la sucursal.
    const initialStock = Number(body?.initial_stock ?? 0);
    const wantsStock = Number.isFinite(initialStock) && initialStock > 0;
    const stockStoreId = body?.stock_store_id != null ? String(body.stock_store_id).trim() : "";

    if (wantsStock && !stockStoreId) {
      return NextResponse.json(
        { ok: false, error: "Falta la sucursal para el stock inicial" },
        { status: 400 }
      );
    }

    const { data, error } = await supabaseAdminAs(session.employee_id, "alta")
      .from("products")
      .insert({
        sku,
        name,
        price: finalPrice,
        cost_net,
        vat_rate,
        markup_rate,
        units_per_case,
        is_weighted,
        active: true,
      })
      .select("id,sku,name,price")
      .single();

    if (error) {
      console.error("Error creando producto:", error);
      // Código 23505 = unique violation (SKU duplicado): es un error de negocio, no interno
      if (error.code === "23505") {
        const equivalent = String(error.message ?? "").includes("codigo_duplicado");
        return NextResponse.json(
          { ok: false, error: equivalent ? "Ya existe un producto activo con ese código (o uno equivalente con ceros adelante)" : "El SKU ya existe" },
          { status: 409 },
        );
      }
      return NextResponse.json({ ok: false, error: "Error al procesar la operación" }, { status: 500 });
    }

    let stock_warning: string | null = null;

    if (wantsStock) {
      let targetStoreIds: string[] = [];

      if (stockStoreId === "all") {
        const { data: storeRows, error: storesErr } = await supabaseAdmin
          .from("stores")
          .select("id")
          .eq("active", true);
        if (storesErr || !storeRows?.length) {
          stock_warning = "No se pudieron leer las sucursales";
        } else {
          targetStoreIds = storeRows.map((s) => s.id);
        }
      } else {
        targetStoreIds = [stockStoreId];
      }

      if (targetStoreIds.length > 0) {
        const { error: psErr } = await supabaseAdmin.from("product_stocks").upsert(
          targetStoreIds.map((store_id) => ({
            store_id,
            product_id: data.id,
            stock: initialStock,
          })),
          { onConflict: "store_id,product_id" }
        );

        if (psErr) {
          console.error("Error creando stock inicial:", psErr);
          stock_warning = "No se pudo guardar el stock inicial";
        } else {
          const now = new Date().toISOString();
          const { error: movErr } = await supabaseAdmin.from("stock_movements").insert(
            targetStoreIds.map((store_id) => ({
              store_id,
              product_id: data.id,
              qty: initialStock,
              qty_delta: initialStock,
              delta: initialStock,
              reason: "alta_inicial",
              note: null,
              created_at: now,
            }))
          );
          if (movErr) {
            console.error("Error registrando movimiento de stock inicial:", movErr);
            stock_warning = "Stock guardado, pero no se pudo registrar el movimiento";
          }
        }
      }
    }

    return NextResponse.json({ ok: true, product: data, stock_warning });
  } catch (e: any) {
    console.error("Error inesperado en /api/products/create:", e);
    return NextResponse.json({ ok: false, error: "Error inesperado" }, { status: 500 });
  }
}
