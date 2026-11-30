"use client";
import { claveProducto, etiquetaUnidad, nombreCompleto, numero, uuid } from "../calculos";
import type { Accion, OpcionDuda } from "../dictado";
import type { Item, Producto, Rol } from "../tipos";
import type { NuevaOp } from "./store";

export interface AccionRevisada extends Accion {
  _key: string;
  _resuelta: boolean; // ya no tiene dudas pendientes
}

export function prepararAcciones(acciones: Accion[]): AccionRevisada[] {
  return acciones.map((a) => ({ ...a, _key: uuid(), _resuelta: !a.duda }));
}

/** Aplica la opción elegida a la acción con duda. */
export function elegirOpcion(a: AccionRevisada, o: OpcionDuda, items: Item[]): AccionRevisada {
  const sig: AccionRevisada = { ...a, duda: null, opciones: [], _resuelta: true };
  if (a.tipo !== "agregar" && !a.item_id) {
    // la duda era a qué ítem de la lista se refería
    const it = items.find((i) => i.nombre === o.nombre && (i.marca ?? null) === (o.marca ?? null) && (i.presentacion ?? null) === (o.presentacion ?? null));
    if (it) sig.item_id = it.id;
    else return { ...a, _resuelta: false };
  } else {
    sig.producto_catalogo_id = o.producto_catalogo_id ?? sig.producto_catalogo_id;
    sig.nombre = o.nombre ?? sig.nombre;
    sig.marca = o.marca ?? sig.marca;
    sig.presentacion = o.presentacion ?? sig.presentacion;
    sig.unidad = o.unidad ?? sig.unidad;
    if (o.cantidad) sig.cantidad = o.cantidad;
  }
  if (sig.cantidad == null && sig.tipo !== "quitar" && sig.tipo !== "modificar") {
    sig.duda = "¿Cuánto?";
    sig._resuelta = false;
  }
  return sig;
}

function etiqueta(cant: number | null, unidad: string | null) {
  if (cant == null) return "";
  return `${numero(cant)} ${etiquetaUnidad(unidad, cant)}`.trim();
}

function buscarIgual(a: Accion, items: Item[]) {
  const clave = claveProducto(a.nombre ?? "", a.marca, a.presentacion);
  return items.find((i) => (a.producto_catalogo_id && i.producto_id === a.producto_catalogo_id) || claveProducto(i.nombre, i.marca, i.presentacion) === clave);
}

export function describir(a: Accion, items: Item[]): { icono: string; texto: string; detalle?: string } {
  const it = a.item_id ? items.find((i) => i.id === a.item_id) : undefined;
  const nombreIt = it ? nombreCompleto(it) : nombreCompleto({ nombre: a.nombre ?? "?", marca: a.marca, presentacion: a.presentacion });
  switch (a.tipo) {
    case "agregar": {
      const igual = buscarIgual(a, items);
      const det = igual ? `Ya estaba anotado (${etiqueta(igual.cantidad, igual.unidad)}): se suma` : undefined;
      return {
        icono: "➕",
        texto: `${etiqueta(a.cantidad, a.unidad)} ${nombreCompleto({ nombre: a.nombre ?? "?", marca: a.marca, presentacion: a.presentacion })}`.trim(),
        detalle: [det, a.observaciones].filter(Boolean).join(" · ") || undefined,
      };
    }
    case "sumar":
      return { icono: "➕", texto: `${etiqueta(a.cantidad, a.unidad ?? it?.unidad ?? null)} más de ${nombreIt}`, detalle: it && a.cantidad ? `Queda en ${etiqueta(it.cantidad + a.cantidad, it.unidad)}` : undefined };
    case "restar":
      return { icono: "➖", texto: `${etiqueta(a.cantidad, a.unidad ?? it?.unidad ?? null)} menos de ${nombreIt}`, detalle: it && a.cantidad ? (it.cantidad - a.cantidad <= 0 ? "Se saca de la lista" : `Queda en ${etiqueta(it.cantidad - a.cantidad, it.unidad)}`) : undefined };
    case "cambiar_cantidad":
      return { icono: "✏️", texto: `${nombreIt}: ${it ? etiqueta(it.cantidad, it.unidad) : "?"} → ${etiqueta(a.cantidad, a.unidad ?? it?.unidad ?? null)}` };
    case "quitar":
      return { icono: "🗑️", texto: `Sacar ${nombreIt}` };
    case "modificar": {
      const cambios = [
        a.marca && `marca ${a.marca}`,
        a.presentacion && `presentación ${a.presentacion}`,
        a.unidad && `en ${etiquetaUnidad(a.unidad)}`,
        a.observaciones && `nota: ${a.observaciones}`,
        a.nombre && it && a.nombre !== it.nombre && `nombre ${a.nombre}`,
      ].filter(Boolean);
      return { icono: "✏️", texto: `${nombreIt}: ${cambios.join(", ") || "sin cambios"}` };
    }
  }
}

export function aOperaciones(acciones: Accion[], items: Item[], productos: Producto[], rol: Rol): NuevaOp[] {
  const ops: NuevaOp[] = [];
  // copia para que dos "agregar" del mismo producto se sumen entre sí
  const lista = items.map((i) => ({ ...i }));
  let orden = Date.now();
  for (const a of acciones) {
    switch (a.tipo) {
      case "agregar": {
        if (!a.nombre || a.cantidad == null) break;
        const igual = buscarIgual(a, lista);
        if (igual) {
          ops.push({ tipo: "item.sumar", datos: { id: igual.id, delta: a.cantidad } });
          igual.cantidad += a.cantidad;
          break;
        }
        const prod = a.producto_catalogo_id ? productos.find((p) => p.id === a.producto_catalogo_id) : undefined;
        const id = uuid();
        const datos = {
          id,
          producto_id: prod?.id ?? null,
          nombre: a.nombre,
          marca: a.marca,
          presentacion: a.presentacion,
          unidad: a.unidad,
          cantidad: a.cantidad,
          observaciones: a.observaciones,
          agregado_por: rol,
          orden: orden++,
        };
        ops.push({ tipo: "item.upsert", datos });
        lista.push({ ...datos, cantidad_comprada: 0, estado: "pendiente", created_at: "", updated_at: "" } as Item);
        break;
      }
      case "sumar":
        if (a.item_id && a.cantidad) ops.push({ tipo: "item.sumar", datos: { id: a.item_id, delta: a.cantidad } });
        break;
      case "restar":
        if (a.item_id && a.cantidad) ops.push({ tipo: "item.sumar", datos: { id: a.item_id, delta: -a.cantidad } });
        break;
      case "cambiar_cantidad":
        if (a.item_id && a.cantidad) ops.push({ tipo: "item.upsert", datos: { id: a.item_id, cantidad: a.cantidad, ...(a.unidad ? { unidad: a.unidad } : {}) } });
        break;
      case "quitar":
        if (a.item_id) ops.push({ tipo: "item.borrar", datos: { id: a.item_id } });
        break;
      case "modificar": {
        if (!a.item_id) break;
        const d: Partial<Item> & { id: string } = { id: a.item_id };
        if (a.marca) d.marca = a.marca;
        if (a.presentacion) d.presentacion = a.presentacion;
        if (a.unidad) d.unidad = a.unidad;
        if (a.observaciones) d.observaciones = a.observaciones;
        if (a.nombre) d.nombre = a.nombre;
        if (a.cantidad) d.cantidad = a.cantidad;
        ops.push({ tipo: "item.upsert", datos: d });
        break;
      }
    }
  }
  return ops;
}
