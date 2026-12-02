// Reglas de la lista de compras (puras, testeables): cuándo dos pedidos son "el mismo renglón",
// cuánto descuenta una compra del renglón, y el texto para compartir por WhatsApp.

import { claveProducto, convertirCantidad, etiquetaUnidad, nombreCompleto, normalizarUnidad, numero } from "./calculos";
import { NOMBRE_SUCURSAL, SUCURSALES } from "./sucursales";
import type { Item, Producto, RepartoSucursal, Sucursal } from "./tipos";

export interface PedidoProducto {
  producto_id?: string | null;
  nombre: string;
  marca?: string | null;
  presentacion?: string | null;
  unidad?: string | null;
  /** "caja de 12": si se dijo, solo se suma a renglones con el mismo contenido (o sin contenido cargado). */
  unidades_por_bulto?: number | null;
}

export function esMismoProducto(i: Pick<Item, "producto_id" | "nombre" | "marca" | "presentacion">, p: PedidoProducto): boolean {
  if (p.producto_id && i.producto_id && p.producto_id === i.producto_id) return true;
  return claveProducto(i.nombre, i.marca, i.presentacion) === claveProducto(p.nombre, p.marca, p.presentacion);
}

/**
 * Renglón de la lista al que se le puede SUMAR un pedido nuevo: mismo producto Y misma unidad.
 * Nunca se suman cajas con botellas, bultos con unidades ni kilos con paquetes.
 */
export function renglonCompatible(items: Item[], p: PedidoProducto): Item | undefined {
  const u = normalizarUnidad(p.unidad);
  return items.find((i) => esMismoProducto(i, p) && normalizarUnidad(i.unidad) === u && mismoContenido(i.unidades_por_bulto, p.unidades_por_bulto));
}

function mismoContenido(a: number | null | undefined, b: number | null | undefined) {
  return a == null || b == null || a === b;
}

/** Renglones del mismo producto pero en OTRA unidad (para avisar que se anota aparte). */
export function renglonesOtraUnidad(items: Item[], p: PedidoProducto): Item[] {
  const u = normalizarUnidad(p.unidad);
  return items.filter((i) => esMismoProducto(i, p) && (normalizarUnidad(i.unidad) !== u || !mismoContenido(i.unidades_por_bulto, p.unidades_por_bulto)));
}

/** ¿Una cantidad expresada en `unidadDicha` corresponde a la unidad del renglón? */
export function mismaUnidad(item: Pick<Item, "unidad">, unidadDicha: string | null | undefined): boolean {
  const a = normalizarUnidad(item.unidad);
  const b = normalizarUnidad(unidadDicha);
  return !b || !a || a === b;
}

/**
 * Cuánto descuenta del renglón de la lista una compra hecha en otra unidad.
 * - Misma unidad: la cantidad comprada.
 * - Unidad distinta con equivalencia comprobada (contenido por caja conocido, docena, botellas=unidades): convierte.
 * - Si no hay equivalencia: null (hay que preguntarle al comprador).
 */
export function cantidadParaLista(args: {
  item: Pick<Item, "unidad"> & { unidades_por_bulto?: number | null };
  producto?: Pick<Producto, "unidad_compra" | "unidades_por_bulto"> | null;
  cantidad: number;
  unidad: string | null;
  unidades_por_bulto: number | null;
}): number | null {
  const ui = normalizarUnidad(args.item.unidad);
  const uc = normalizarUnidad(args.unidad);
  const upbItem =
    args.item.unidades_por_bulto ?? // lo que se dijo al anotar ("2 cajas de 12")
    // si no, el del catálogo cuando el renglón está en la misma unidad
    (args.producto && normalizarUnidad(args.producto.unidad_compra) === ui ? args.producto.unidades_por_bulto : null);
  if (!ui) return args.cantidad;
  if (ui === uc) {
    // misma unidad pero contenido distinto conocido (cajas de 6 contra cajas de 12): se convierte
    return convertirCantidad(args.cantidad, { unidad: uc, unidades_por_bulto: args.unidades_por_bulto }, { unidad: ui, unidades_por_bulto: upbItem }) ?? args.cantidad;
  }
  return convertirCantidad(args.cantidad, { unidad: uc, unidades_por_bulto: args.unidades_por_bulto }, { unidad: ui, unidades_por_bulto: upbItem });
}

export function textoCantidad(cantidad: number, unidad: string | null, unidades_por_bulto?: number | null) {
  const base = `${numero(cantidad)} ${etiquetaUnidad(unidad, cantidad)}`.trim();
  return unidades_por_bulto && unidad ? `${base} x${numero(unidades_por_bulto)}` : base;
}

const fechaCortaAR = (fecha: Date) => fecha.toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", timeZone: "America/Argentina/Buenos_Aires" });

function lineaItem(i: Item) {
  let t = `${textoCantidad(i.cantidad, i.unidad, i.unidades_por_bulto)} ${nombreCompleto(i)}`.replace(/\s+/g, " ").trim();
  if (i.estado === "parcial") t += ` (ya ${textoCantidad(i.cantidad_comprada, i.unidad)})`;
  if (i.estado === "sin_stock") t += " (no había)";
  if (i.observaciones) t += ` — ${i.observaciones}`;
  return t;
}

function bloqueItems(items: Item[]): string[] {
  const faltan = items.filter((i) => i.estado !== "comprado").sort((a, b) => a.orden - b.orden);
  const listos = items.filter((i) => i.estado === "comprado");
  const partes: string[] = [];
  if (faltan.length) partes.push(...faltan.map((i) => `• ${lineaItem(i)}`));
  else partes.push("No falta nada.");
  if (listos.length) partes.push("_Ya comprado:_", ...listos.map((i) => `✓ ${lineaItem(i)}`));
  return partes;
}

/** Texto plano de la lista para compartir por WhatsApp, separado por sucursal. */
export function textoParaWhatsApp(items: Item[], fecha = new Date()): string {
  const suc = new Set(items.map((i) => i.sucursal ?? null));
  const unaSola = suc.size === 1 ? [...suc][0] : undefined;
  const titulo = unaSola ? ` · ${NOMBRE_SUCURSAL[unaSola]}` : "";
  const partes = [`*Lista de compras Super Juampy${titulo}* (${fechaCortaAR(fecha)})`];
  if (items.length === 0) return [...partes, "", "No falta nada."].join("\n");
  if (unaSola !== undefined) return [...partes, "", ...bloqueItems(items)].join("\n");
  for (const s of [...SUCURSALES, null] as (Sucursal | null)[]) {
    const deEsta = items.filter((i) => (i.sucursal ?? null) === s);
    if (!deEsta.length) continue;
    partes.push("", `*${s ? NOMBRE_SUCURSAL[s].toUpperCase() : "SIN SUCURSAL"}*`, ...bloqueItems(deEsta));
  }
  return partes.join("\n");
}

/** Qué va a cada sucursal, para mandar por WhatsApp al repartir. */
export function textoRepartoWhatsApp(reparto: RepartoSucursal[], fecha = new Date()): string {
  const partes = [`*Reparto de mercadería Super Juampy* (${fechaCortaAR(fecha)})`];
  for (const r of reparto) {
    partes.push("", `*${r.sucursal ? NOMBRE_SUCURSAL[r.sucursal].toUpperCase() : "SIN SUCURSAL"}*`);
    for (const p of r.productos) partes.push(`• ${textoCantidad(p.cantidad, p.unidad, p.unidades_por_bulto)} ${p.nombre}`.replace(/\s+/g, " "));
  }
  if (reparto.length === 0) partes.push("", "Todavía no hay compras.");
  return partes.join("\n");
}

export interface ParteCompra {
  item: Pick<Item, "id" | "unidad"> & { unidades_por_bulto?: number | null };
  /** Cuánto se compró para este renglón, en la unidad de la compra. */
  cantidad: number;
  /** Respuesta del comprador cuando no hay equivalencia ("¿cuántas cajas de la lista cubre?"). */
  cubre?: number | null;
}

/**
 * Una compra (posiblemente repartida entre sucursales) → cuánto descuenta de cada renglón.
 * cantidad_lista: número = descontar eso; null = no descontar; undefined = falta que el comprador diga cuánto cubre.
 * Las partes con cantidad 0 no se registran.
 */
export function partesDeCompra(args: {
  partes: ParteCompra[];
  producto?: Pick<Producto, "unidad_compra" | "unidades_por_bulto"> | null;
  unidad: string | null;
  unidades_por_bulto: number | null;
  noDescontar?: boolean;
}): { item_id: string; cantidad: number; cantidad_lista: number | null | undefined }[] {
  return args.partes
    .filter((p) => p.cantidad > 0)
    .map((p) => {
      if (args.noDescontar) return { item_id: p.item.id, cantidad: p.cantidad, cantidad_lista: null };
      const conv = cantidadParaLista({ item: p.item, producto: args.producto, cantidad: p.cantidad, unidad: args.unidad, unidades_por_bulto: args.unidades_por_bulto });
      const cantidad_lista = conv != null ? conv : p.cubre != null && p.cubre >= 0 ? p.cubre : undefined;
      return { item_id: p.item.id, cantidad: p.cantidad, cantidad_lista };
    });
}
