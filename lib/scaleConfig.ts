import { supabaseAdmin } from "./supabaseAdmin";

// Fase 7B — Configuración de productos pesables (venta por etiqueta de balanza).
//
// La etiqueta de la balanza es un EAN-13: 2 + PLU (5 dígitos) + importe (5) +
// verificador (lib/productLookup.ts → parseScaleLabel). El PLU se guarda sin
// ceros adelante ("00101" → "101"). La venta exige que el producto sea pesable
// (/api/pos/confirm), así que asignar un PLU implica marcarlo como pesable.

export type PluParse = { ok: true; plu: string | null } | { ok: false; error: string };

/** "" / null → sin PLU. Acepta 1 a 5 dígitos (con o sin ceros adelante), distinto de 0. */
export function normalizePlu(raw: unknown): PluParse {
  if (raw === null || raw === undefined) return { ok: true, plu: null };
  if (typeof raw !== "string" && typeof raw !== "number") return { ok: false, error: "PLU inválido" };
  const s = String(raw).trim();
  if (s === "") return { ok: true, plu: null };
  if (!/^\d{1,5}$/.test(s)) {
    return { ok: false, error: "El PLU tiene que ser un número de 1 a 5 dígitos (el que figura en la balanza)" };
  }
  const n = parseInt(s, 10);
  if (n <= 0) return { ok: false, error: "El PLU no puede ser 0" };
  return { ok: true, plu: String(n) };
}

export type ScaleDecision =
  | { ok: true; is_weighted: boolean; plu: string | null }
  | { ok: false; error: string };

/**
 * Combina lo pedido con el estado actual:
 * - con PLU → pesable (si se pidió explícitamente "no pesable" con PLU, es un error);
 * - "no pesable" → se quita el PLU;
 * - sin indicar pesable y sin PLU → queda como estaba.
 */
export function decideScaleConfig(
  current: { is_weighted: boolean | null },
  input: { plu: unknown; is_weighted?: unknown },
): ScaleDecision {
  const p = normalizePlu(input.plu);
  if (!p.ok) return p;
  const wantWeighted = typeof input.is_weighted === "boolean" ? input.is_weighted : undefined;
  if (p.plu && wantWeighted === false) {
    return { ok: false, error: "Un PLU solo se puede asignar a un producto pesable" };
  }
  if (p.plu) return { ok: true, is_weighted: true, plu: p.plu };
  if (wantWeighted === false) return { ok: true, is_weighted: false, plu: null };
  if (wantWeighted === true) return { ok: true, is_weighted: true, plu: null };
  return { ok: true, is_weighted: Boolean(current.is_weighted), plu: null };
}

/** Otro producto ACTIVO que ya usa ese PLU (null si está libre). */
export async function findPluOwner(plu: string, exceptId: string | null): Promise<{ id: string; name: string; sku: string | null } | null> {
  let q = supabaseAdmin.from("products").select("id, name, sku").eq("plu", plu).eq("active", true).limit(1);
  if (exceptId) q = q.neq("id", exceptId);
  const { data, error } = (await q) as { data: Array<{ id: string; name: string; sku: string | null }> | null; error: unknown };
  if (error) throw error instanceof Error ? error : new Error(JSON.stringify(error));
  return data && data.length > 0 ? data[0] : null;
}

/** Aplica la configuración a un producto existente, con todas las validaciones. */
export async function applyScaleConfig(
  productId: string,
  input: { plu: unknown; is_weighted?: unknown },
): Promise<{ ok: true; is_weighted: boolean; plu: string | null } | { ok: false; status: number; error: string }> {
  const { data: prod, error } = (await supabaseAdmin
    .from("products")
    .select("id, name, is_weighted, plu, active")
    .eq("id", productId)
    .maybeSingle()) as { data: { id: string; name: string; is_weighted: boolean | null; plu: string | null; active: boolean | null } | null; error: unknown };
  if (error) return { ok: false, status: 500, error: "Error al buscar el producto" };
  if (!prod) return { ok: false, status: 404, error: "Producto no encontrado" };

  const d = decideScaleConfig(prod, input);
  if (!d.ok) return { ok: false, status: 400, error: d.error };

  if (d.plu) {
    const owner = await findPluOwner(d.plu, productId);
    if (owner) {
      return { ok: false, status: 409, error: `El PLU ${d.plu} ya lo usa "${owner.name}"${owner.sku ? ` (${owner.sku})` : ""}` };
    }
  }

  const { error: upErr } = (await supabaseAdmin
    .from("products")
    .update({ is_weighted: d.is_weighted, plu: d.plu })
    .eq("id", productId)) as { error: { code?: string } | null };
  if (upErr) {
    if (upErr.code === "23505") return { ok: false, status: 409, error: `El PLU ${d.plu} ya está asignado a otro producto activo` };
    return { ok: false, status: 500, error: "Error al guardar la configuración de balanza" };
  }
  return { ok: true, is_weighted: d.is_weighted, plu: d.plu };
}
