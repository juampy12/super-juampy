// Fase 6A — PLU de balanza guardados en la caja, para leer etiquetas sin conexión.
import { normalizeSku } from "@/lib/sku";
import type { CachedProduct } from "@/lib/productCache";

export type PluItem = { id: string; name: string; sku: string | null; plu: string | null };
const KEY = "pos_plu_map_v1";

export async function warmPluMap(): Promise<void> {
  try {
    const r = await fetch("/api/products/plu-map", { cache: "no-store" });
    if (!r.ok) return;
    const j = (await r.json()) as { items?: PluItem[] };
    if (Array.isArray(j.items)) localStorage.setItem(KEY, JSON.stringify({ savedAt: Date.now(), items: j.items }));
  } catch { /* sin conexión: queda la lista anterior */ }
}

function readPluMap(): PluItem[] {
  try {
    const raw = localStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as { items?: PluItem[] }) : null;
    return Array.isArray(v?.items) ? v.items : [];
  } catch { return []; }
}

/**
 * Busca sin conexión el producto de una etiqueta de balanza, con el mismo orden
 * que /api/products/by-plu: primero por PLU, después por SKU exacto o normalizado.
 */
export function findOfflineByPlu(plu: string, cached: CachedProduct[] | null): { id: string; name: string; sku: string | null } | null {
  const norm = normalizeSku(plu);
  const byPlu = readPluMap().find((p) => p.plu != null && (String(p.plu) === plu || normalizeSku(String(p.plu)) === norm));
  if (byPlu) return { id: byPlu.id, name: byPlu.name, sku: byPlu.sku };
  const list = (cached ?? []).filter((p) => p.active !== false);
  const exact = list.find((p) => p.sku === plu) ?? list.find((p) => normalizeSku(p.sku) === norm);
  return exact ? { id: exact.id, name: exact.name, sku: exact.sku } : null;
}
