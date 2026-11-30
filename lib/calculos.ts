// Lógica pura de negocio: normalización, cálculo de compras, variaciones y resúmenes.
// Sin dependencias de React ni de Supabase, para poder testearla.

import type { Item, Precio, Proveedor, ResumenJornada, ResumenProductoJornada } from "./tipos";

// ---------- Texto ----------

export function normalizarTexto(s: string | null | undefined): string {
  return (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9.,/ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Normaliza presentaciones para que "2 litros", "2L", "2 lts" den la misma clave. */
export function normalizarPresentacion(s: string | null | undefined): string {
  let t = normalizarTexto(s);
  t = t.replace(/(\d),(\d)/g, "$1.$2");
  t = t
    .replace(/\b(litros?|lts?|l)\b/g, "l")
    .replace(/\b(kilos?|kgs?|kg)\b/g, "kg")
    .replace(/\b(gramos?|grs?|gr|g)\b/g, "g")
    .replace(/\b(mililitros?|ml|cc)\b/g, "ml")
    .replace(/(\d)\s+(l|kg|g|ml)\b/g, "$1$2");
  return t.replace(/\s+/g, " ").trim();
}

export function claveProducto(nombre: string, marca?: string | null, presentacion?: string | null): string {
  return [normalizarTexto(nombre), normalizarTexto(marca), normalizarPresentacion(presentacion)].join("|");
}

export function claveProveedor(nombre: string): string {
  return normalizarTexto(nombre);
}

// ---------- Unidades ----------

const UNIDADES: Record<string, string> = {
  caja: "caja", cajas: "caja",
  bulto: "bulto", bultos: "bulto",
  fardo: "fardo", fardos: "fardo",
  pack: "pack", packs: "pack", paquetito: "pack",
  paquete: "paquete", paquetes: "paquete",
  bolsa: "bolsa", bolsas: "bolsa", bolson: "bolsa", bolsones: "bolsa",
  unidad: "unidad", unidades: "unidad", u: "unidad", un: "unidad", unid: "unidad",
  kilo: "kilo", kilos: "kilo", kg: "kilo", kgs: "kilo",
  docena: "docena", docenas: "docena",
  cajon: "cajon", cajones: "cajon",
  botella: "botella", botellas: "botella",
  lata: "lata", latas: "lata",
  maple: "maple", maples: "maple",
  bidon: "bidon", bidones: "bidon",
  balde: "balde", baldes: "balde",
  tira: "tira", tiras: "tira",
  display: "display", displays: "display",
  barra: "barra", barras: "barra",
  horma: "horma", hormas: "horma",
  sobre: "sobre", sobres: "sobre",
};

export const UNIDADES_PRINCIPALES = [
  "caja", "bulto", "fardo", "pack", "paquete", "bolsa", "unidad", "kilo", "docena", "cajon",
] as const;

export function normalizarUnidad(u: string | null | undefined): string | null {
  const t = normalizarTexto(u);
  if (!t) return null;
  if (UNIDADES[t]) return UNIDADES[t];
  // plural genérico
  if (t.endsWith("es") && UNIDADES[t.slice(0, -2)]) return UNIDADES[t.slice(0, -2)];
  if (t.endsWith("s") && UNIDADES[t.slice(0, -1)]) return UNIDADES[t.slice(0, -1)];
  return t;
}

const PLURALES: Record<string, string> = {
  caja: "cajas", bulto: "bultos", fardo: "fardos", pack: "packs", paquete: "paquetes",
  bolsa: "bolsas", unidad: "unidades", kilo: "kilos", docena: "docenas", cajon: "cajones",
  botella: "botellas", lata: "latas", maple: "maples", bidon: "bidones", balde: "baldes",
  tira: "tiras", display: "displays", barra: "barras", horma: "hormas", sobre: "sobres",
};

const CON_TILDE: Record<string, string> = { cajon: "cajón", bidon: "bidón" };

export function etiquetaUnidad(u: string | null | undefined, cantidad = 2): string {
  const n = normalizarUnidad(u);
  if (!n) return "";
  if (cantidad === 1) return CON_TILDE[n] ?? n;
  return PLURALES[n] ?? n;
}

/** Unidades que se compran sueltas: su precio ya es precio por unidad. */
function esUnidadSuelta(u: string | null | undefined) {
  const n = normalizarUnidad(u);
  return n === "unidad" || n === "kilo";
}

// ---------- Números en formato argentino ----------

export function parseNumeroAR(entrada: string | number | null | undefined): number | null {
  if (entrada === null || entrada === undefined) return null;
  if (typeof entrada === "number") return Number.isFinite(entrada) ? entrada : null;
  let s = entrada.replace(/[$\s]/g, "").trim();
  if (!s) return null;
  if (s.includes(",")) {
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, "");
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const fmtPesos = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

export function pesos(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return fmtPesos.format(redondear(n));
}

export function numero(n: number | null | undefined, decimales = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return new Intl.NumberFormat("es-AR", { maximumFractionDigits: decimales }).format(n);
}

export function porcentaje(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const s = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 1 }).format(Math.abs(n));
  return `${n > 0 ? "+" : n < 0 ? "−" : ""}${s}%`;
}

export function redondear(n: number, dec = 2): number {
  const f = 10 ** dec;
  return Math.round((n + Number.EPSILON) * f) / f;
}

// ---------- Cálculo de una compra ----------

export interface DatosCompra {
  cantidad: number;
  unidad: string | null;
  unidades_por_bulto: number | null;
  precio_unidad_compra: number;
  descuento_pct: number;
}

export interface ResultadoCompra {
  precio_neto: number;
  importe_total: number;
  costo_unitario: number | null;
}

export function calcularCompra(d: DatosCompra): ResultadoCompra {
  const desc = Math.min(Math.max(d.descuento_pct || 0, 0), 100);
  const precio_neto = redondear(d.precio_unidad_compra * (1 - desc / 100), 4);
  const importe_total = redondear(precio_neto * d.cantidad, 2);
  let costo_unitario: number | null = null;
  if (d.unidades_por_bulto && d.unidades_por_bulto > 0) {
    costo_unitario = redondear(precio_neto / d.unidades_por_bulto, 4);
  } else if (esUnidadSuelta(d.unidad)) {
    costo_unitario = precio_neto;
  }
  return { precio_neto: redondear(precio_neto, 2), importe_total, costo_unitario };
}

// ---------- Comparaciones ----------

type RegistroComparable = Pick<
  Precio,
  "precio_neto" | "costo_unitario" | "unidad" | "unidades_por_bulto"
>;

export type BaseComparacion = "unidad" | "bulto";

/**
 * Devuelve cómo comparar dos registros, o null si no son comparables.
 * - Si ambos tienen costo unitario: se compara por unidad (sirve aunque cambie la cantidad por bulto).
 * - Si no, solo se comparan si son la misma unidad de compra con la misma cantidad por bulto.
 */
export function baseComparable(a: RegistroComparable, b: RegistroComparable): BaseComparacion | null {
  const mismaPresentacion =
    normalizarUnidad(a.unidad) === normalizarUnidad(b.unidad) &&
    (a.unidades_por_bulto ?? null) === (b.unidades_por_bulto ?? null);
  // Misma unidad de compra y mismo contenido: se compara el precio de la caja/bulto tal cual.
  if (mismaPresentacion) return "bulto";
  // Cambió la presentación: se compara el costo por unidad si se conoce.
  if (a.costo_unitario != null && b.costo_unitario != null) return "unidad";
  return null;
}

function valor(r: RegistroComparable, base: BaseComparacion): number {
  return base === "unidad" ? (r.costo_unitario as number) : r.precio_neto;
}

export type Tendencia = "sube" | "baja" | "igual" | "nuevo";

export interface Variacion {
  tendencia: Tendencia;
  base: BaseComparacion | null;
  anterior: Precio | null;
  valor_anterior: number | null;
  valor_actual: number;
  diferencia: number | null;
  pct: number | null;
}

export function calcularVariacion(actual: RegistroComparable, anterior: Precio | null): Variacion {
  if (!anterior) {
    return { tendencia: "nuevo", base: null, anterior: null, valor_anterior: null, valor_actual: actual.precio_neto, diferencia: null, pct: null };
  }
  const base = baseComparable(actual, anterior);
  if (!base) {
    return { tendencia: "nuevo", base: null, anterior, valor_anterior: null, valor_actual: actual.precio_neto, diferencia: null, pct: null };
  }
  const va = valor(anterior, base);
  const vn = valor(actual, base);
  const diferencia = redondear(vn - va, 2);
  const pct = va > 0 ? redondear(((vn - va) / va) * 100, 2) : null;
  const tendencia: Tendencia = Math.abs(vn - va) < 0.005 ? "igual" : vn > va ? "sube" : "baja";
  return { tendencia, base, anterior, valor_anterior: va, valor_actual: vn, diferencia, pct };
}

/** Registros válidos de un producto, del más nuevo al más viejo. */
export function historialProducto(precios: Precio[], producto_id: string): Precio[] {
  return precios
    .filter((p) => p.producto_id === producto_id && !p.anulado)
    .sort((a, b) => (a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : a.id < b.id ? 1 : -1));
}

/**
 * Último precio comparable anterior a `actual` (cualquier proveedor).
 * Si `actual` es un borrador sin fecha/id, toma el último registrado.
 */
export function precioAnterior(
  precios: Precio[],
  producto_id: string,
  actual?: { id?: string; fecha?: string } & RegistroComparable,
): Precio | null {
  const hist = historialProducto(precios, producto_id).filter((p) => {
    if (!actual) return true;
    if (actual.id && p.id === actual.id) return false;
    if (actual.fecha && p.fecha > actual.fecha) return false;
    return true;
  });
  if (!actual) return hist[0] ?? null;
  return hist.find((p) => baseComparable(actual, p) !== null) ?? hist[0] ?? null;
}

export function ultimoPrecio(precios: Precio[], producto_id: string): Precio | null {
  return historialProducto(precios, producto_id)[0] ?? null;
}

export interface FilaComparador {
  proveedor_id: string;
  registro: Precio;
  valor: number | null;
  base: BaseComparacion | null;
  es_minimo: boolean;
  diferencia_vs_minimo: number | null;
  pct_vs_minimo: number | null;
}

/** Último precio de cada proveedor para un producto, marcando el más barato. */
export function compararProveedores(precios: Precio[], producto_id: string): FilaComparador[] {
  const hist = historialProducto(precios, producto_id);
  const ultimos = new Map<string, Precio>();
  for (const p of hist) if (!ultimos.has(p.proveedor_id)) ultimos.set(p.proveedor_id, p);
  const lista = [...ultimos.values()];
  if (lista.length === 0) return [];

  const ref = lista[0];
  const todosIguales = lista.every((p) => baseComparable(ref, p) === "bulto");
  const todosUnitarios = lista.every((p) => p.costo_unitario != null);
  const filas: FilaComparador[] = lista.map((p) => {
    let base: BaseComparacion | null = null;
    if (todosIguales) base = "bulto";
    else if (todosUnitarios) base = "unidad";
    else if (baseComparable(ref, p) === "bulto") base = "bulto";
    return {
      proveedor_id: p.proveedor_id,
      registro: p,
      base,
      valor: base ? valor(p, base) : null,
      es_minimo: false,
      diferencia_vs_minimo: null,
      pct_vs_minimo: null,
    };
  });
  const comparables = filas.filter((f) => f.valor != null);
  if (comparables.length > 0) {
    const min = Math.min(...comparables.map((f) => f.valor as number));
    for (const f of comparables) {
      f.es_minimo = Math.abs((f.valor as number) - min) < 0.005;
      f.diferencia_vs_minimo = redondear((f.valor as number) - min, 2);
      f.pct_vs_minimo = min > 0 ? redondear((((f.valor as number) - min) / min) * 100, 2) : null;
    }
  }
  return filas.sort((a, b) => (a.valor ?? Infinity) - (b.valor ?? Infinity));
}

/** Cantidad de "unidades comparables" de una compra, para calcular diferencias de dinero. */
export function cantidadComparable(r: Pick<Precio, "cantidad" | "unidades_por_bulto">, base: BaseComparacion): number {
  if (base === "unidad" && r.unidades_por_bulto && r.unidades_por_bulto > 0) return r.cantidad * r.unidades_por_bulto;
  return r.cantidad;
}

// ---------- Estado de ítems ----------

export function estadoTrasCompra(cantidad: number, comprada: number, estadoActual?: string): Item["estado"] {
  if (comprada <= 0) return estadoActual === "sin_stock" ? "sin_stock" : "pendiente";
  if (comprada + 1e-9 >= cantidad) return "comprado";
  return "parcial";
}

// ---------- Resumen de jornada ----------

export function resumirJornada(args: {
  jornada_id: string;
  fecha: string;
  precios: Precio[]; // historial completo (o suficiente) incluyendo los de la jornada
  proveedores: Proveedor[];
  nombres: Map<string, string>; // producto_id -> nombre legible
  items: Item[]; // ítems activos de la lista
}): ResumenJornada {
  const { jornada_id, fecha, precios, proveedores, nombres, items } = args;
  const provNombre = new Map(proveedores.map((p) => [p.id, p.nombre]));
  const deJornada = precios
    .filter((p) => p.jornada_id === jornada_id && !p.anulado)
    .sort((a, b) => (a.fecha < b.fecha ? -1 : 1));

  const porProv = new Map<string, { total: number; compras: number }>();
  const productos: ResumenProductoJornada[] = [];
  let total = 0;
  let diferencia_total = 0;
  const cont = { sube: 0, baja: 0, igual: 0, nuevo: 0 };

  for (const r of deJornada) {
    total += r.importe_total;
    const acc = porProv.get(r.proveedor_id) ?? { total: 0, compras: 0 };
    acc.total += r.importe_total;
    acc.compras += 1;
    porProv.set(r.proveedor_id, acc);

    // anterior = último registro previo que NO sea de esta jornada
    const previos = precios.filter((p) => p.jornada_id !== jornada_id);
    const ant = precioAnterior(previos, r.producto_id, r);
    const v = calcularVariacion(r, ant);
    let difComparable: number | null = null;
    if (v.base && v.diferencia != null && v.valor_anterior != null) {
      difComparable = redondear((v.valor_actual - v.valor_anterior) * cantidadComparable(r, v.base), 2);
      diferencia_total += difComparable;
    }
    cont[v.tendencia] += 1;
    productos.push({
      producto_id: r.producto_id,
      nombre: nombres.get(r.producto_id) ?? "Producto",
      proveedor: provNombre.get(r.proveedor_id) ?? "Proveedor",
      cantidad: r.cantidad,
      unidad: r.unidad,
      precio_neto: r.precio_neto,
      importe_total: r.importe_total,
      precio_anterior: v.valor_anterior,
      variacion_pct: v.pct,
      diferencia_comparable: difComparable,
      tendencia: v.tendencia,
    });
  }

  const nombreItem = (i: Item) => [i.nombre, i.marca, i.presentacion].filter(Boolean).join(" ");

  return {
    fecha,
    total: redondear(total, 2),
    por_proveedor: [...porProv.entries()]
      .map(([proveedor_id, v]) => ({ proveedor_id, nombre: provNombre.get(proveedor_id) ?? "Proveedor", total: redondear(v.total, 2), compras: v.compras }))
      .sort((a, b) => b.total - a.total),
    productos,
    aumentaron: cont.sube,
    bajaron: cont.baja,
    iguales: cont.igual,
    nuevos: cont.nuevo,
    diferencia_total: redondear(diferencia_total, 2),
    pendientes: items.filter((i) => i.estado === "pendiente" || i.estado === "parcial").map(nombreItem),
    sin_stock: items.filter((i) => i.estado === "sin_stock").map(nombreItem),
  };
}

export function nombreCompleto(p: { nombre: string; marca?: string | null; presentacion?: string | null }): string {
  const partes = [p.nombre];
  if (p.marca && !normalizarTexto(p.nombre).includes(normalizarTexto(p.marca))) partes.push(p.marca);
  if (p.presentacion) partes.push(p.presentacion);
  return partes.join(" ");
}

export function uuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  // fallback
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}
