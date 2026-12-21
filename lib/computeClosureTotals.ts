import { supabaseAdmin } from "./supabaseAdmin";
import { fetchAllPages } from "./fetchAllRows";
import { accumulateClosureTotals, type ClosureTotals } from "./closureMath";

export type { ClosureTotals };

// Argentina = UTC-3 fijo (sin DST)
function argentinaDayToUtcRange(date: string) {
  const startUtcIso = `${date}T03:00:00.000Z`;
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  const nextDay = d.toISOString().slice(0, 10);
  return { startUtcIso, endUtcIso: `${nextDay}T03:00:00.000Z` };
}

export async function computeClosureTotals(
  storeId: string,
  date: string,
  registerId?: string | null
): Promise<ClosureTotals> {
  const { startUtcIso, endUtcIso } = argentinaDayToUtcRange(date);

  // M6: se pagina (antes una sola consulta: PostgREST corta en 1.000 filas y
  // el cierre de un día con más ventas quedaba incompleto sin avisar).
  // Orden estable created_at + id para que las páginas no se pisen.
  const data = await fetchAllPages<{ total: number | string | null; payment: unknown; status: string | null }>(() => {
    let q = supabaseAdmin
      .from("sales")
      .select("id, total, payment, status")
      .eq("status", "confirmed")
      .eq("store_id", storeId)
      .gte("created_at", startUtcIso)
      .lt("created_at", endUtcIso)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true });
    if (registerId) q = q.eq("register_id", registerId);
    return q;
  });

  // A3: el efectivo es recibido − vuelto (ver lib/closureMath.ts). Las
  // anuladas quedan afuera dos veces: por el filtro y por accumulateClosureTotals.
  return accumulateClosureTotals(data as Parameters<typeof accumulateClosureTotals>[0]);
}
