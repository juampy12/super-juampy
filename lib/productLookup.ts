import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { buildProductName } from "@/lib/productNaming";

// Fase 3 — Qué es un código escaneado. Una sola lógica para /catalogo y la
// carga rápida. Solo lectura: nunca crea, reactiva, fusiona ni cambia nada.
//
//  exists           un producto activo (con precio)
//  exists_no_price  un producto activo sin precio (0)
//  conflict         más de un producto ACTIVO con códigos equivalentes: no se elige
//  inactive         solo productos inactivos con ese código (se puede reactivar)
//  scale            etiqueta de balanza (13 dígitos que empiezan con 2), sin producto con ese código exacto
//  catalog          no existe en el sistema pero está en el catálogo SEPA (nombre sugerido)
//  none             desconocido
//  invalid          código vacío o inválido
// Equivalentes = mismo código, o mismo número con distinta cantidad de ceros
// adelante (solo códigos 100% numéricos). No se mezcla con PLU ni nombres.

export type LookupProduct = {
  id: string;
  sku: string;
  plu: string | null;
  name: string;
  price: number;
  active: boolean;
  price_updated_at: string | null;
  is_weighted: boolean;
  exact: boolean;
};

export type CatalogRef = { ean: string; nombre: string | null; marca: string | null; cantidad: string | null; unidad: string | null };

export type LookupResult =
  | { status: "exists" | "exists_no_price"; code: string; product: LookupProduct; scale?: { plu: string; label_price: number } }
  | { status: "conflict"; code: string; products: LookupProduct[] }
  | { status: "inactive"; code: string; products: LookupProduct[] }
  | { status: "scale"; code: string; plu: string; label_price: number }
  | { status: "catalog"; code: string; catalog: CatalogRef; suggested_name: string }
  | { status: "none"; code: string }
  | { status: "invalid"; code: string };

type MatchRow = Omit<LookupProduct, "price"> & { price: number | string | null };

export function cleanCode(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : typeof raw === "number" ? String(raw) : "";
}

/** EAN-13 de balanza: 2 + PLU(5) + precio(5, en décimos) + verificador. */
export function parseScaleLabel(code: string): { plu: string; price: number } | null {
  if (!/^2\d{12}$/.test(code)) return null;
  const plu = String(parseInt(code.substring(1, 6), 10));
  const price = parseInt(code.substring(6, 11), 10) / 10;
  return Number.isFinite(price) ? { plu, price } : null;
}

/** EAN para el catálogo SEPA (13 dígitos). UPC-12 / EAN-8 se completan con ceros; GTIN-14 con 0 adelante se recorta. */
export function catalogEan(code: string): string | null {
  if (!/^\d+$/.test(code)) return null;
  if (code.length === 14 && code.startsWith("0")) return code.slice(1);
  if (code.length < 8 || code.length > 13) return null;
  return code.padStart(13, "0");
}

export async function lookupProductCode(raw: unknown): Promise<LookupResult> {
  const code = cleanCode(raw);
  if (!code || code.length > 64 || /\s/.test(code)) return { status: "invalid", code };

  const { data, error } = (await supabaseAdmin.rpc("product_code_matches", { p_code: code })) as {
    data: MatchRow[] | null;
    error: unknown;
  };
  if (error) throw error instanceof Error ? error : new Error(JSON.stringify(error));
  const matches: LookupProduct[] = (data ?? []).map((m) => ({ ...m, price: Number(m.price ?? 0) }));
  const active = matches.filter((m) => m.active);

  if (active.length > 1) return { status: "conflict", code, products: active };
  if (active.length === 1) {
    const p = active[0];
    return { status: p.price > 0 ? "exists" : "exists_no_price", code, product: p };
  }
  if (matches.length > 0) return { status: "inactive", code, products: matches };

  const scale = parseScaleLabel(code);
  if (scale) {
    // Fase 7B: si el PLU ya está asignado a un producto activo, es ese producto
    // (se puede actualizar su precio por kg como cualquier otro).
    const { data: byPlu } = (await supabaseAdmin
      .from("products")
      .select("id, sku, plu, name, price, active, price_updated_at, is_weighted")
      .eq("plu", scale.plu)
      .eq("active", true)
      .limit(2)) as { data: MatchRow[] | null };
    if (byPlu && byPlu.length === 1) {
      const p = { ...byPlu[0], price: Number(byPlu[0].price ?? 0), exact: false } as LookupProduct;
      return { status: p.price > 0 ? "exists" : "exists_no_price", code, product: p, scale: { plu: scale.plu, label_price: scale.price } };
    }
    return { status: "scale", code, plu: scale.plu, label_price: scale.price };
  }

  const ean = catalogEan(code);
  if (!ean) return { status: "none", code };
  const { data: rows, error: e2 } = (await supabaseAdmin
    .from("product_catalog")
    .select("ean, nombre, marca, cantidad, unidad")
    .eq("ean", ean)
    .limit(1)) as { data: CatalogRef[] | null; error: unknown };
  if (e2) {
    // El catálogo es solo una ayuda: si falla, se sigue como desconocido.
    console.error("product_catalog:", e2);
    return { status: "none", code };
  }
  const catalog = rows?.[0];
  if (!catalog) return { status: "none", code };
  return { status: "catalog", code, catalog, suggested_name: buildProductName(catalog) };
}
