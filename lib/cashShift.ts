// Fase 2.2 — utilidades compartidas del circuito de turnos de caja
// (apertura con fondo, retiros/ingresos, conteo ciego al cerrar, revisión).

/**
 * Convierte lo que tipea un empleado en un importe.
 * Acepta "12500", "12.500", "12.500,50", "12500,5", "$ 1.234", "1234.56".
 * Devuelve null si no es un importe válido (vacío, letras, negativo).
 */
export function parseMoneyInput(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0 ? Math.round(raw * 100) / 100 : null;
  if (typeof raw !== "string") return null;
  let s = raw.replace(/\$/g, "").replace(/\s/g, "").trim();
  if (!s) return null;
  if (!/^[0-9.,]+$/.test(s)) return null;
  const hasComma = s.includes(",");
  if (hasComma) {
    // formato argentino: punto = miles, coma = decimales
    if ((s.match(/,/g) ?? []).length > 1) return null;
    s = s.replace(/\./g, "").replace(",", ".");
  } else {
    const dots = (s.match(/\./g) ?? []).length;
    if (dots > 1) {
      s = s.replace(/\./g, ""); // 1.234.567 → miles
    } else if (dots === 1) {
      const [, dec] = s.split(".");
      // "12.500" → miles; "12.5" / "12.50" → decimales
      if (dec.length === 3) s = s.replace(".", "");
    }
  }
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

/** Errores de las funciones SQL: "codigo: mensaje" → status HTTP + mensaje para el empleado. */
const ERROR_STATUS: Record<string, number> = {
  turno_abierto: 409,
  turno_cerrado: 409,
  sin_turno_previo: 409,
  turno_inexistente: 404,
  caja_invalida: 400,
  empleado_invalido: 400,
  fondo_invalido: 400,
  importe_invalido: 400,
  motivo_invalido: 400,
  tipo_invalido: 400,
  falta_conteo: 400,
  conteo_invalido: 400,
  lote_invalido: 400,
  no_supervisor: 403,
  falta_supervisor: 403,
  umbral_invalido: 400,
  sucursal_invalida: 400,
  turno_protegido: 409,
};

export function mapShiftRpcError(error: unknown): { status: number; message: string } {
  const msg = error && typeof error === "object" ? (error as { message?: unknown }).message : undefined;
  const raw = typeof msg === "string" ? msg : "";
  const m = /^([a-z_]+): (.+)$/.exec(raw);
  if (m && ERROR_STATUS[m[1]]) return { status: ERROR_STATUS[m[1]], message: m[2] };
  // Carrera entre dos aperturas: lo frena el índice único de turno abierto.
  if (raw.includes("cash_shifts_one_open_per_register")) {
    return { status: 409, message: "esta caja ya tiene un turno abierto" };
  }
  return { status: 500, message: "Error al procesar la operación" };
}

export type DiffKind = "cuadra" | "faltante" | "sobrante" | "sin_conteo";

/** Clasifica una diferencia de efectivo (contado − esperado). */
export function classifyDiff(diff: number | null | undefined): DiffKind {
  if (diff === null || diff === undefined || !Number.isFinite(Number(diff))) return "sin_conteo";
  const d = Math.round(Number(diff) * 100) / 100;
  if (Math.abs(d) < 0.01) return "cuadra";
  return d < 0 ? "faltante" : "sobrante";
}

/**
 * Estado que muestra el panel de diferencias para cada nivel de riesgo.
 * Regla de la fase 2.2: solo "bajo" sin diferencia es OK; un nivel desconocido
 * nunca se muestra como OK.
 */
export function riskBadge(level: string | null | undefined, absDiff?: number | null) {
  switch (level) {
    case "pendiente":
      return { text: "PENDIENTE", tone: "blue", ok: false };
    case "sin_conteo":
      return { text: "SIN CONTEO", tone: "orange", ok: false };
    case "alto":
      return { text: "ALTO", tone: "red", ok: false };
    case "medio":
      return { text: "ATENCIÓN", tone: "yellow", ok: false };
    case "sin_conciliar":
      return { text: "POR CONCILIAR", tone: "purple", ok: false };
    case "bajo":
      return Number(absDiff ?? 0) >= 0.01
        ? { text: "DIF. REVISADA", tone: "lime", ok: true }
        : { text: "OK", tone: "green", ok: true };
    default:
      return { text: "REVISAR", tone: "orange", ok: false };
  }
}

export const TONE_CLASSES: Record<string, string> = {
  blue: "bg-blue-100 text-blue-800 border-blue-200",
  orange: "bg-orange-100 text-orange-800 border-orange-200",
  red: "bg-red-100 text-red-800 border-red-200",
  yellow: "bg-yellow-100 text-yellow-800 border-yellow-200",
  purple: "bg-purple-100 text-purple-800 border-purple-200",
  lime: "bg-lime-100 text-lime-800 border-lime-200",
  green: "bg-green-100 text-green-800 border-green-200",
};

/** Columnas de cash_shifts que ve un cajero mientras el turno está abierto (sin esperado). */
export const OPEN_SHIFT_PUBLIC_COLUMNS =
  "id, register_id, store_id, opened_by, opened_at, opening_cash, status, business_date, previous_shift_id";

export type ShiftRow = {
  id: string;
  register_id: string;
  store_id: string | null;
  opened_by: string | null;
  closed_by: string | null;
  opened_at: string;
  closed_at: string | null;
  opening_cash: number | string | null;
  status: string | null;
  business_date: string | null;
  previous_shift_id: string | null;
  handover_expected: number | string | null;
  counted_cash: number | string | null;
  expected_cash: number | string | null;
  cash_diff: number | string | null;
  cash_sales_net: number | string | null;
  cash_in_total: number | string | null;
  cash_out_total: number | string | null;
  sales_count: number | null;
  sales_total: number | string | null;
  system_debit: number | string | null;
  system_credit: number | string | null;
  system_mp: number | string | null;
  system_cuenta_corriente: number | string | null;
  declared_debit: number | string | null;
  declared_credit: number | string | null;
  declared_mp: number | string | null;
  close_kind: string | null;
  close_note: string | null;
  review_status: string | null;
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
};

const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));

/** Resultado del cierre que se le muestra al cajero DESPUÉS de declarar el conteo. */
export function closeResult(row: ShiftRow) {
  const opening = num(row.opening_cash) ?? 0;
  const handover = num(row.handover_expected);
  const lote = (system: unknown, declared: unknown) => {
    const s = num(system) ?? 0;
    const d = num(declared);
    return { system: s, declared: d, diff: d === null ? null : Math.round((d - s) * 100) / 100 };
  };
  return {
    shift_id: row.id,
    opening_cash: opening,
    cash_sales_net: num(row.cash_sales_net) ?? 0,
    cash_in: num(row.cash_in_total) ?? 0,
    cash_out: num(row.cash_out_total) ?? 0,
    expected_cash: num(row.expected_cash),
    counted_cash: num(row.counted_cash),
    cash_diff: num(row.cash_diff),
    diff_kind: classifyDiff(num(row.cash_diff)),
    handover_diff: handover === null ? null : Math.round((opening - handover) * 100) / 100,
    sales_count: row.sales_count ?? 0,
    debit: lote(row.system_debit, row.declared_debit),
    credit: lote(row.system_credit, row.declared_credit),
    mp: lote(row.system_mp, row.declared_mp),
    cuenta_corriente: num(row.system_cuenta_corriente) ?? 0,
    review_status: row.review_status,
    close_kind: row.close_kind,
    closed_at: row.closed_at,
  };
}
