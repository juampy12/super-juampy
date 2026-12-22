import { supabaseAdmin } from "@/lib/supabaseAdmin";

// Fase 2.2 — resumen de los turnos de una caja en un día operativo, para el
// cierre del día (cash_closures) y para ocultar importes durante el conteo ciego.

type Row = {
  id: string;
  status: string | null;
  opening_cash: number | string | null;
  counted_cash: number | string | null;
  expected_cash: number | string | null;
  handover_expected: number | string | null;
  opened_at: string;
};

const n = (v: unknown) => (v === null || v === undefined || v === "" ? 0 : Number(v));
const r2 = (x: number) => Math.round(x * 100) / 100;

/** ¿La caja tiene ahora un turno abierto del circuito nuevo? */
export async function registerHasOpenShift(registerId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("cash_shifts")
    .select("id")
    .eq("register_id", registerId)
    .eq("status", "open")
    .is("closed_at", null)
    .not("opened_by", "is", null)
    .limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

export type DayShiftSummary = {
  shifts: number;
  open: number;
  uncounted: number;
  /** Mismo significado que en la fase 2.1: contado físico con el fondo del primer turno. */
  real_cash: number | null;
  expected_cash: number | null;
  cash_diff: number | null;
};

/**
 * Totales de efectivo de los turnos del día operativo de una caja.
 * Nunca suma los fondos entre sí: real = fondo del primer turno
 * + Σ (contado − fondo) + diferencias de traspaso; esperado = fondo del primer
 * turno + Σ (esperado − fondo). Así una función de la fase 2.1 que reste el
 * fondo del primer turno sigue interpretando bien el dato.
 */
export async function dayShiftSummary(registerId: string, businessDate: string): Promise<DayShiftSummary> {
  const { data, error } = await supabaseAdmin
    .from("cash_shifts")
    .select("id, status, opening_cash, counted_cash, expected_cash, handover_expected, opened_at")
    .eq("register_id", registerId)
    .eq("business_date", businessDate)
    .not("opened_by", "is", null)
    .order("opened_at", { ascending: true });
  if (error) throw error;
  const rows = (data ?? []) as Row[];
  const open = rows.filter((x) => x.status === "open").length;
  const uncounted = rows.filter((x) => x.status === "closed" && (x.counted_cash === null || x.counted_cash === undefined)).length;
  if (!rows.length || open || uncounted) {
    return { shifts: rows.length, open, uncounted, real_cash: null, expected_cash: null, cash_diff: null };
  }
  const firstOpening = n(rows[0].opening_cash);
  let countedNet = 0;
  let expectedNet = 0;
  let handover = 0;
  for (const x of rows) {
    countedNet += n(x.counted_cash) - n(x.opening_cash);
    expectedNet += n(x.expected_cash) - n(x.opening_cash);
    if (x.handover_expected !== null && x.handover_expected !== undefined) {
      handover += n(x.opening_cash) - n(x.handover_expected);
    }
  }
  const real = r2(firstOpening + countedNet + handover);
  const expected = r2(firstOpening + expectedNet);
  return { shifts: rows.length, open, uncounted, real_cash: real, expected_cash: expected, cash_diff: r2(real - expected) };
}
