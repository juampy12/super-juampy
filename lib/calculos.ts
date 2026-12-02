// Lógica pura de negocio: normalización, cálculo de compras, variaciones y resúmenes.
// Sin dependencias de React ni de Supabase, para poder testearla.

import type { Item, Precio, Proveedor, RepartoSucursal, ResumenJornada, ResumenProductoJornada, Sucursal } from "./tipos";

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

// ---------- Clases de unidad ----------
//
// - "agrupada": trae varias unidades adentro (caja, bulto, fardo, pack, cajón, display, maple, docena).
//   Su contenido solo se conoce si se cargó "unidades por bulto" (la docena siempre trae 12).
// - "pieza": una unidad física que se puede contar (unidad, botella, lata). Son intercambiables 1 a 1.
// - "envase": un envase individual cuyo contenido no se cuenta en unidades (paquete, bolsa, bidón, sobre…).
//   Solo se compara consigo mismo.
// - "peso": kilo. Nunca se mezcla con unidades físicas.

const AGRUPADAS = new Set(["caja", "bulto", "fardo", "pack", "cajon", "display", "maple", "docena"]);
const PIEZAS = new Set(["unidad", "botella", "lata"]);
const PESO = new Set(["kilo"]);

export type TipoUnidad = "agrupada" | "pieza" | "envase" | "peso";

export function tipoUnidad(u: string | null | undefined): TipoUnidad | null {
  const n = normalizarUnidad(u);
  if (!n) return null;
  if (AGRUPADAS.has(n)) return "agrupada";
  if (PIEZAS.has(n)) return "pieza";
  if (PESO.has(n)) return "peso";
  return "envase";
}

export function esAgrupada(u: string | null | undefined) {
  return tipoUnidad(u) === "agrupada";
}

/**
 * Cuántas unidades físicas trae una unidad de compra, si se sabe.
 * docena = 12; caja/bulto/… = lo cargado en "unidades por bulto"; unidad/botella/lata = 1.
 * Paquetes, bolsas, kilos, etc. no se cuentan en unidades físicas: null.
 */
export function contenidoEnUnidades(unidad: string | null | undefined, unidades_por_bulto: number | null | undefined): number | null {
  const n = normalizarUnidad(unidad);
  if (!n) return null;
  if (PIEZAS.has(n)) return 1;
  if (n === "docena") return unidades_por_bulto && unidades_por_bulto > 0 ? unidades_por_bulto : 12;
  if (AGRUPADAS.has(n)) return unidades_por_bulto && unidades_por_bulto > 0 ? unidades_por_bulto : null;
  return null;
}

export interface UnidadConContenido {
  unidad: string | null;
  unidades_por_bulto: number | null;
}

/**
 * Convierte una cantidad de una unidad a otra SOLO si hay una equivalencia comprobada.
 * Devuelve null cuando no se puede convertir (nunca adivina).
 * Ej: 24 botellas -> cajas x6 = 4; 2 docenas -> unidades = 24; 3 bultos (sin contenido) -> cajas = null; kilos -> paquetes = null.
 */
export function convertirCantidad(cantidad: number, desde: UnidadConContenido, hacia: UnidadConContenido): number | null {
  const d = normalizarUnidad(desde.unidad);
  const h = normalizarUnidad(hacia.unidad);
  if (d === h) {
    // misma unidad: si son agrupadas con contenidos distintos conocidos, se pasa por unidades
    if (d && AGRUPADAS.has(d)) {
      const cd = contenidoEnUnidades(d, desde.unidades_por_bulto);
      const ch = contenidoEnUnidades(h, hacia.unidades_por_bulto);
      if (cd != null && ch != null && cd !== ch) return redondear((cantidad * cd) / ch, 4);
    }
    return cantidad;
  }
  const cd = contenidoEnUnidades(d, desde.unidades_por_bulto);
  const ch = contenidoEnUnidades(h, hacia.unidades_por_bulto);
  if (cd == null || ch == null) return null;
  return redondear((cantidad * cd) / ch, 4);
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
  /** Precio por unidad física (agrupada con contenido conocido o pieza) o por kilo. null si no se puede saber. */
  costo_unitario: number | null;
}

export function calcularCompra(d: DatosCompra): ResultadoCompra {
  const desc = Math.min(Math.max(d.descuento_pct || 0, 0), 100);
  const neto = redondear(d.precio_unidad_compra * (1 - desc / 100), 4);
  const importe_total = redondear(neto * d.cantidad, 2);
  let costo_unitario: number | null = null;
  const contenido = contenidoEnUnidades(d.unidad, d.unidades_por_bulto);
  if (contenido != null) costo_unitario = redondear(neto / contenido, 4);
  else if (tipoUnidad(d.unidad) === "peso") costo_unitario = neto; // por kilo
  return { precio_neto: redondear(neto, 2), importe_total, costo_unitario };
}

// ---------- Comparaciones ----------

type RegistroComparable = Pick<Precio, "precio_neto" | "costo_unitario" | "unidad" | "unidades_por_bulto">;

export type BaseComparacion = "unidad" | "bulto";

/**
 * Cómo comparar dos precios del MISMO producto, o null si no se puede comparar sin inventar.
 * - Misma unidad sin contenido que contar (paquete, bolsa, kilo, unidad): precio contra precio ("bulto").
 * - Misma unidad agrupada: solo si se conoce el contenido de las dos. Igual contenido -> "bulto"; distinto -> por unidad.
 * - Unidades distintas: por unidad física si las dos lo permiten (ej. caja x6 contra botella). Nunca kilos contra unidades.
 */
export function baseComparable(a: RegistroComparable, b: RegistroComparable): BaseComparacion | null {
  const ua = normalizarUnidad(a.unidad);
  const ub = normalizarUnidad(b.unidad);
  const ta = tipoUnidad(ua);
  const tb = tipoUnidad(ub);
  if ((ta === "peso") !== (tb === "peso")) return null;
  if (ua === ub) {
    if (ta === "agrupada") {
      const ca = contenidoEnUnidades(ua, a.unidades_por_bulto);
      const cb = contenidoEnUnidades(ub, b.unidades_por_bulto);
      if (ca == null || cb == null) return null; // bultos de contenido desconocido: no se comparan
      return ca === cb ? "bulto" : "unidad";
    }
    return "bulto";
  }
  if (ta === "envase" || tb === "envase") return null;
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
  /** true cuando hay un precio anterior pero no se puede comparar (otra presentación o contenido desconocido) */
  no_comparable?: boolean;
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
    return { tendencia: "nuevo", base: null, anterior, no_comparable: true, valor_anterior: null, valor_actual: actual.precio_neto, diferencia: null, pct: null };
  }
  const va = valor(anterior, base);
  const vn = valor(actual, base);
  const diferencia = redondear(vn - va, 2);
  const pct = va > 0 ? redondear(((vn - va) / va) * 100, 2) : null;
  const tendencia: Tendencia = Math.abs(vn - va) < 0.005 ? "igual" : vn > va ? "sube" : "baja";
  return { tendencia, base, anterior, valor_anterior: va, valor_actual: vn, diferencia, pct };
}

const esConsulta = (p: Precio) => p.tipo === "consulta";

/** Registros válidos de un producto (compras y consultas), del más nuevo al más viejo. */
export function historialProducto(precios: Precio[], producto_id: string): Precio[] {
  return precios
    .filter((p) => p.producto_id === producto_id && !p.anulado)
    .sort((a, b) => (a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : a.id < b.id ? 1 : -1));
}

/**
 * Último precio PAGADO anterior a `actual` que se pueda comparar.
 * Con `proveedor_id` busca solo en ese proveedor (variación histórica del mismo proveedor).
 */
export function precioAnterior(
  precios: Precio[],
  producto_id: string,
  actual?: { id?: string; fecha?: string; grupo_id?: string | null } & RegistroComparable,
  opciones: { proveedor_id?: string; incluirConsultas?: boolean } = {},
): Precio | null {
  const hist = historialProducto(precios, producto_id).filter((p) => {
    if (!opciones.incluirConsultas && esConsulta(p)) return false;
    if (opciones.proveedor_id && p.proveedor_id !== opciones.proveedor_id) return false;
    if (!actual) return true;
    if (actual.id && p.id === actual.id) return false;
    // la otra parte de la misma compra repartida entre sucursales no es "la compra anterior"
    if (actual.grupo_id && p.grupo_id === actual.grupo_id) return false;
    if (actual.fecha && p.fecha > actual.fecha) return false;
    return true;
  });
  if (!actual) return hist[0] ?? null;
  return hist.find((p) => baseComparable(actual, p) !== null) ?? hist[0] ?? null;
}

/** Variación contra la compra anterior en el mismo proveedor. */
export function variacionMismoProveedor(
  precios: Precio[],
  producto_id: string,
  actual: { id?: string; fecha?: string; grupo_id?: string | null; proveedor_id: string } & RegistroComparable,
): Variacion {
  return calcularVariacion(actual, precioAnterior(precios, producto_id, actual, { proveedor_id: actual.proveedor_id }));
}

export function ultimoPrecio(precios: Precio[], producto_id: string, opciones: { incluirConsultas?: boolean } = {}): Precio | null {
  return historialProducto(precios, producto_id).filter((p) => opciones.incluirConsultas || !esConsulta(p))[0] ?? null;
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

/**
 * Último precio conocido (pagado o consultado) de cada proveedor, comparado contra una referencia
 * (el precio que se está cargando, o el más reciente). Las filas que no se pueden comparar quedan con valor null.
 */
export function compararProveedores(registros: Precio[], producto_id: string, referencia?: RegistroComparable, hasta?: string): FilaComparador[] {
  const hist = historialProducto(registros, producto_id).filter((p) => !hasta || p.fecha <= hasta);
  const ultimos = new Map<string, Precio>();
  for (const p of hist) if (!ultimos.has(p.proveedor_id)) ultimos.set(p.proveedor_id, p);
  const lista = [...ultimos.values()];
  if (lista.length === 0) return [];
  const ref = referencia ?? lista[0];
  const bases = lista.map((p) => baseComparable(ref, p));
  // si alguna fila necesita comparar por unidad, todas las comparables se comparan por unidad
  const porUnidad = bases.some((b) => b === "unidad");
  const filas: FilaComparador[] = lista.map((p, i) => {
    let base: BaseComparacion | null = bases[i];
    if (base && porUnidad) base = p.costo_unitario != null && ref.costo_unitario != null ? "unidad" : null;
    return { proveedor_id: p.proveedor_id, registro: p, base, valor: base ? valor(p, base) : null, es_minimo: false, diferencia_vs_minimo: null, pct_vs_minimo: null };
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
export function cantidadComparable(r: Pick<Precio, "cantidad" | "unidades_por_bulto" | "unidad">, base: BaseComparacion): number {
  if (base === "unidad") {
    const c = contenidoEnUnidades(r.unidad, r.unidades_por_bulto);
    if (c != null) return r.cantidad * c;
  }
  return r.cantidad;
}

// ---------- Estado de ítems ----------

export function estadoTrasCompra(cantidad: number, comprada: number, estadoActual?: string): Item["estado"] {
  if (comprada <= 0) return estadoActual === "sin_stock" ? "sin_stock" : "pendiente";
  if (comprada + 1e-9 >= cantidad) return "comprado";
  return "parcial";
}

/** Cuánto descontó una compra del renglón de la lista. Registros viejos (sin el dato): la cantidad comprada. */
export function cantidadDescontada(p: Pick<Precio, "cantidad" | "cantidad_lista">): number {
  return p.cantidad_lista ?? p.cantidad;
}

// ---------- Resumen de jornada ----------

export function resumirJornada(args: {
  jornada_id: string;
  fecha: string;
  precios: Precio[]; // compras (historial suficiente) incluyendo las de la jornada
  consultas?: Precio[]; // precios consultados (solo para "mejor en otro proveedor")
  proveedores: Proveedor[];
  nombres: Map<string, string>;
  items: Item[];
}): ResumenJornada {
  const { jornada_id, fecha, precios, proveedores, nombres, items } = args;
  const compras = precios.filter((p) => !esConsulta(p));
  const todos = [...compras, ...(args.consultas ?? []).map((c) => ({ ...c, tipo: "consulta" as const }))];
  const provNombre = new Map(proveedores.map((p) => [p.id, p.nombre]));
  const deJornada = compras.filter((p) => p.jornada_id === jornada_id && !p.anulado).sort((a, b) => (a.fecha < b.fecha ? -1 : 1));

  const porProv = new Map<string, { total: number; compras: Set<string> }>();
  const porSuc = new Map<Sucursal | null, { total: number; compras: Set<string>; productos: RepartoSucursal["productos"] }>();
  const gruposContados = new Set<string>();
  const productos: ResumenProductoJornada[] = [];
  let total = 0;
  let diferencia_total = 0;
  const cont = { sube: 0, baja: 0, igual: 0, nuevo: 0 };

  for (const r of deJornada) {
    total += r.importe_total;
    const compra = r.grupo_id ?? r.id; // una compra repartida cuenta una sola vez
    const acc = porProv.get(r.proveedor_id) ?? { total: 0, compras: new Set<string>() };
    acc.total += r.importe_total;
    acc.compras.add(compra);
    porProv.set(r.proveedor_id, acc);
    const suc = r.sucursal ?? null;
    const accS = porSuc.get(suc) ?? { total: 0, compras: new Set<string>(), productos: [] };
    accS.total += r.importe_total;
    accS.compras.add(compra);
    accS.productos.push({
      nombre: nombres.get(r.producto_id) ?? "Producto",
      cantidad: r.cantidad,
      unidad: r.unidad,
      unidades_por_bulto: r.unidades_por_bulto,
      proveedor: provNombre.get(r.proveedor_id) ?? "Proveedor",
    });
    porSuc.set(suc, accS);
    const primeraParte = !gruposContados.has(compra);
    gruposContados.add(compra);

    const v = variacionMismoProveedor(compras, r.producto_id, r);
    let difComparable: number | null = null;
    if (v.base && v.valor_anterior != null) {
      difComparable = redondear((v.valor_actual - v.valor_anterior) * cantidadComparable(r, v.base), 2);
      diferencia_total += difComparable;
    }
    if (primeraParte) cont[v.tendencia] += 1;

    // mejor precio en OTRO proveedor conocido hasta ese momento
    const otros = compararProveedores(todos.filter((p) => p.proveedor_id !== r.proveedor_id), r.producto_id, r, r.fecha).filter((f) => f.valor != null);
    const mejor = otros[0];
    let mejor_otro: ResumenProductoJornada["mejor_otro"] = null;
    if (mejor && mejor.base) {
      const propio = valor(r, mejor.base);
      mejor_otro = {
        proveedor: provNombre.get(mejor.proveedor_id) ?? "Proveedor",
        valor: mejor.valor as number,
        fecha: mejor.registro.fecha,
        tipo: mejor.registro.tipo === "consulta" ? "consulta" : "compra",
        diferencia_pct: (mejor.valor as number) > 0 ? redondear(((propio - (mejor.valor as number)) / (mejor.valor as number)) * 100, 2) : null,
      };
    }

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
      no_comparable: !!v.no_comparable,
      sucursal: r.sucursal ?? null,
      mejor_otro,
    });
  }

  const nombreItem = (i: Item) => [i.nombre, i.marca, i.presentacion].filter(Boolean).join(" ");

  return {
    fecha,
    total: redondear(total, 2),
    por_proveedor: [...porProv.entries()]
      .map(([proveedor_id, v]) => ({ proveedor_id, nombre: provNombre.get(proveedor_id) ?? "Proveedor", total: redondear(v.total, 2), compras: v.compras.size }))
      .sort((a, b) => b.total - a.total),
    productos,
    aumentaron: cont.sube,
    bajaron: cont.baja,
    iguales: cont.igual,
    nuevos: cont.nuevo,
    diferencia_total: redondear(diferencia_total, 2),
    por_sucursal: ordenSucursales([...porSuc.entries()]).map(([sucursal, v]) => ({ sucursal, total: redondear(v.total, 2), compras: v.compras.size })),
    reparto: ordenSucursales([...porSuc.entries()]).map(([sucursal, v]) => ({ sucursal, total: redondear(v.total, 2), productos: v.productos })),
    pendientes: items.filter((i) => i.estado === "pendiente" || i.estado === "parcial").map(nombreItem),
    sin_stock: items.filter((i) => i.estado === "sin_stock").map(nombreItem),
  };
}

const ORDEN_SUC: (Sucursal | null)[] = ["san_martin", "alberdi", null];
function ordenSucursales<T>(xs: [Sucursal | null, T][]): [Sucursal | null, T][] {
  return xs.sort((a, b) => ORDEN_SUC.indexOf(a[0]) - ORDEN_SUC.indexOf(b[0]));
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
