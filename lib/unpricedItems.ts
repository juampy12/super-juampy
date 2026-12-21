// A2: regla única para "producto sin precio", compartida por la caja
// (online y offline) y por /api/pos/confirm.
//
// Se mira el PRECIO DE LISTA, no el precio final de la línea: una promoción
// legítima (2x1, segunda unidad al X %, porcentaje) siempre parte de un
// precio de lista > 0, así que nunca se bloquea por esta regla. Las líneas de
// balanza quedan afuera: su importe viene en el código de barras y el
// servidor ya lo valida por separado (> 0 y con tope).

export type PriceCheckLine = {
  name?: string | null;
  /** Precio de lista del producto. Si falta, se usa unit_price. */
  base_unit_price?: number | string | null;
  unit_price?: number | string | null;
  source?: string | null;
  is_balanza?: boolean | null;
};

export function isScaleLine(line: PriceCheckLine): boolean {
  return line.source === "scale_barcode" || line.is_balanza === true;
}

export function isUnpricedLine(line: PriceCheckLine): boolean {
  if (isScaleLine(line)) return false;
  const raw = line.base_unit_price ?? line.unit_price ?? 0;
  const price = Number(raw);
  return !(Number.isFinite(price) && price > 0);
}

/** Nombres (sin repetir) de las líneas sin precio. Vacío = venta válida. */
export function unpricedNames(lines: PriceCheckLine[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (!isUnpricedLine(line)) continue;
    const name = String(line.name ?? "").trim() || "Producto sin nombre";
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

export function unpricedMessage(names: string[]): string {
  const list = names.slice(0, 5).join(", ") + (names.length > 5 ? ` y ${names.length - 5} más` : "");
  return names.length === 1
    ? `No se puede vender "${list}": no tiene precio cargado. Avisá al supervisor.`
    : `No se pueden vender productos sin precio cargado: ${list}. Avisá al supervisor.`;
}
