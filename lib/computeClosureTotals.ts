import { supabaseAdmin } from "./supabaseAdmin";
import { fetchAllPages } from "./fetchAllRows";
import { accumulateClosureTotals, type ClosureTotals } from "./closureMath";

export type { ClosureTotals };

export async function computeClosureTotals(
  storeId: string,
  date: string,
  registerId?: string | null
): Promise<ClosureTotals> {
  // Fase 2.2b: día operativo (sales_for_business_day). Una venta pertenece al
  // día del turno que estaba abierto en su caja; sin turno, a su fecha. Así el
  // cierre del día y el control de caja usan el mismo criterio, también con
  // turnos que cruzan la medianoche y ventas offline sincronizadas después.
  // M6: se pagina (PostgREST corta en 1.000 filas). Orden estable created_at + id.
  const data = await fetchAllPages<{ total: number | string | null; payment: unknown; status: string | null }>(() =>
    supabaseAdmin
      .rpc("sales_for_business_day", { p_date: date, p_store_id: storeId, p_register_id: registerId ?? null })
      .eq("status", "confirmed")
      .select("id, created_at, total, payment, status")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
  );

  // A3: el efectivo es recibido − vuelto (ver lib/closureMath.ts). Las
  // anuladas quedan afuera dos veces: por el filtro y por accumulateClosureTotals.
  return accumulateClosureTotals(data as Parameters<typeof accumulateClosureTotals>[0]);
}
