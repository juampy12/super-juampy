// Reglas de la lista de compras (puras, testeables): cuándo dos pedidos son "el mismo renglón",
// cuánto descuenta una compra del renglón, y el texto para compartir por WhatsApp.

import { claveProducto, convertirCantidad, etiquetaUnidad, nombreCompleto, normalizarUnidad, numero } from "./calculos";
import type { Item, Producto } from "./tipos";

export interface PedidoProducto {
  producto_id?: string | null;
  nombre: string;
  marca?: string | null;
  presentacion?: string | null;
  unidad?: string | null;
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
  return items.find((i) => esMismoProducto(i, p) && normalizarUnidad(i.unidad) === u);
}

/** Renglones del mismo producto pero en OTRA unidad (para avisar que se anota aparte). */
export function renglonesOtraUnidad(items: Item[], p: PedidoProducto): Item[] {
  const u = normalizarUnidad(p.unidad);
  return items.filter((i) => esMismoProducto(i, p) && normalizarUnidad(i.unidad) !== u);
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
  item: Pick<Item, "unidad">;
  producto?: Pick<Producto, "unidad_compra" | "unidades_por_bulto"> | null;
  cantidad: number;
  unidad: string | null;
  unidades_por_bulto: number | null;
}): number | null {
  const ui = normalizarUnidad(args.item.unidad);
  const uc = normalizarUnidad(args.unidad);
  if (!ui || ui === uc) return args.cantidad;
  // contenido del renglón: si el renglón está en la misma unidad que el catálogo, sabemos cuánto trae
  const upbItem = args.producto && normalizarUnidad(args.producto.unidad_compra) === ui ? args.producto.unidades_por_bulto : null;
  return convertirCantidad(args.cantidad, { unidad: uc, unidades_por_bulto: args.unidades_por_bulto }, { unidad: ui, unidades_por_bulto: upbItem });
}

export function textoCantidad(cantidad: number, unidad: string | null) {
  return `${numero(cantidad)} ${etiquetaUnidad(unidad, cantidad)}`.trim();
}

/** Texto plano de la lista para compartir por WhatsApp. */
export function textoParaWhatsApp(items: Item[], fecha = new Date()): string {
  const f = fecha.toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", timeZone: "America/Argentina/Buenos_Aires" });
  const faltan = items.filter((i) => i.estado !== "comprado").sort((a, b) => a.orden - b.orden);
  const listos = items.filter((i) => i.estado === "comprado");
  const linea = (i: Item) => {
    let t = `${textoCantidad(i.cantidad, i.unidad)} ${nombreCompleto(i)}`.replace(/\s+/g, " ").trim();
    if (i.estado === "parcial") t += ` (ya ${textoCantidad(i.cantidad_comprada, i.unidad)})`;
    if (i.estado === "sin_stock") t += " (no había)";
    if (i.observaciones) t += ` — ${i.observaciones}`;
    return t;
  };
  const partes = [`*Lista de compras Super Juampy* (${f})`, ""];
  if (faltan.length) partes.push(...faltan.map((i) => `• ${linea(i)}`));
  else partes.push("No falta nada.");
  if (listos.length) partes.push("", "*Ya comprado:*", ...listos.map((i) => `✓ ${linea(i)}`));
  return partes.join("\n");
}
