// Fase 5 — Formato monetario argentino único para toda la interfaz.
// Solo cambia cómo se MUESTRA un importe: nunca redondea ni modifica el valor
// que se guarda, se envía o se calcula.

const conCentavos = new Intl.NumberFormat("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sinCentavos = new Intl.NumberFormat("es-AR", { minimumFractionDigits: 0, maximumFractionDigits: 0 });

function toNumber(n: unknown): number {
  const v = typeof n === "string" ? Number(n) : (n as number);
  return Number.isFinite(v) ? v : 0;
}

/** "$ 15.650,00" (con centavos) o "$ 15.650" (decimals: 0). Negativos: "− $ 500,00". */
export function formatARS(n: unknown, opts: { decimals?: 0 | 2 } = {}): string {
  const v = toNumber(n);
  const f = opts.decimals === 0 ? sinCentavos : conCentavos;
  const abs = f.format(Math.abs(v));
  return v < 0 ? `− $ ${abs}` : `$ ${abs}`;
}

/** Solo el número, sin signo de pesos: "15.650,00". */
export function formatNumberAR(n: unknown, decimals: 0 | 2 = 2): string {
  const v = toNumber(n);
  return (decimals === 0 ? sinCentavos : conCentavos).format(v);
}

/** Parte entera y centavos por separado, para mostrar el total grande: ["15.650", "00"]. */
export function splitARS(n: unknown): [string, string] {
  const [ent, dec = "00"] = conCentavos.format(Math.abs(toNumber(n))).split(",");
  return [ent, dec];
}

/** Cantidad: enteros sin decimales, pesables con hasta 3 ("0,385"). */
export function formatQty(n: unknown, weighted = false): string {
  const v = toNumber(n);
  return weighted
    ? new Intl.NumberFormat("es-AR", { minimumFractionDigits: 3, maximumFractionDigits: 3 }).format(v)
    : new Intl.NumberFormat("es-AR", { maximumFractionDigits: 3 }).format(v);
}
