import { createClient } from "@supabase/supabase-js";
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!url) throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL");
if (!key) throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY");

export const supabaseAdmin = createClient(url, key, { auth: { persistSession: false } });

/**
 * Fase 4: cliente del servidor que además identifica al empleado que hace el
 * cambio. El historial de precios (trigger products_price_audit) toma estos
 * encabezados SOLO cuando la llamada viene con la clave del servidor, así que
 * un navegador no puede hacerse pasar por otro empleado.
 * `source`: edicion | importacion | alta | alta_masiva | edicion_masiva.
 */
export type PriceSource = "edicion" | "importacion" | "alta" | "alta_masiva" | "edicion_masiva";
export function supabaseAdminAs(employeeId: string, source: PriceSource) {
  return createClient(url!, key!, {
    auth: { persistSession: false },
    global: { headers: { "x-sj-employee": employeeId, "x-sj-price-source": source } },
  });
}
