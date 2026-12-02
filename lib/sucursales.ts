// Sucursales de Super Juampy y reglas para separar / juntar la lista de cada una. Puro y testeable.
import { claveProducto, nombreCompleto, normalizarUnidad } from "./calculos";
import type { Item, Sucursal } from "./tipos";

export const SUCURSALES: Sucursal[] = ["san_martin", "alberdi"];

export const NOMBRE_SUCURSAL: Record<Sucursal, string> = {
  san_martin: "Av. San Martín",
  alberdi: "Alberdi",
};

/** Nombre corto para chips y renglones. */
export const CORTO_SUCURSAL: Record<Sucursal, string> = {
  san_martin: "San Martín",
  alberdi: "Alberdi",
};

/** Lo que se eligió al entrar: una sucursal, o las dos (solo el comprador, para compras en conjunto). */
export type VistaSucursal = Sucursal | "ambas";

export function esSucursal(v: unknown): v is Sucursal {
  return v === "san_martin" || v === "alberdi";
}

export function nombreSucursal(s: Sucursal | null | undefined, corto = false): string {
  if (!s) return "Sin sucursal";
  return (corto ? CORTO_SUCURSAL : NOMBRE_SUCURSAL)[s];
}

/**
 * Renglones que se ven / se tocan al trabajar para una sucursal.
 * Los renglones viejos sin sucursal se muestran en las dos (para poder asignarlos), pero no se mezclan con los nuevos.
 */
export function itemsDeSucursal(items: Item[], v: VistaSucursal): Item[] {
  if (v === "ambas") return items;
  return items.filter((i) => i.sucursal === v || !i.sucursal);
}

/** Renglones donde un pedido nuevo para la sucursal `s` puede sumarse: solo los de esa misma sucursal. */
export function itemsParaSumar(items: Item[], s: Sucursal): Item[] {
  return items.filter((i) => i.sucursal === s);
}

/** Un renglón de la vista "las dos": el mismo producto y unidad pedido por una o ambas sucursales. */
export interface GrupoLista {
  clave: string;
  items: Item[];
}

/**
 * Agrupa la lista de las dos sucursales: el mismo producto en la misma unidad (y mismo contenido por caja, si se dijo)
 * queda en UN renglón con su parte para cada sucursal. Distinta unidad o distinto contenido = renglones separados.
 */
export function agruparPorProducto(items: Item[]): GrupoLista[] {
  const grupos = new Map<string, Item[]>();
  for (const i of [...items].sort((a, b) => a.orden - b.orden)) {
    const clave = [
      i.producto_id ?? claveProducto(i.nombre, i.marca, i.presentacion),
      normalizarUnidad(i.unidad) ?? "",
      i.unidades_por_bulto ?? "",
      // dos renglones de la MISMA sucursal nunca se juntan (serían pedidos distintos)
    ].join("|");
    const g = grupos.get(clave);
    if (g && !g.some((x) => x.sucursal === i.sucursal)) g.push(i);
    else if (g) grupos.set(clave + "|" + i.id, [i]);
    else grupos.set(clave, [i]);
  }
  return [...grupos.entries()].map(([clave, items]) => ({
    clave,
    items: items.sort((a, b) => SUCURSALES.indexOf(a.sucursal as Sucursal) - SUCURSALES.indexOf(b.sucursal as Sucursal)),
  }));
}

/** Lo que falta comprar de un renglón. */
export function falta(i: Pick<Item, "cantidad" | "cantidad_comprada">): number {
  return Math.max(i.cantidad - i.cantidad_comprada, 0);
}

export function descripcionItem(i: Item): string {
  return nombreCompleto(i);
}
