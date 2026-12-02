// Convierte lo que entendió la IA en cambios sobre la lista, sin mezclar unidades distintas.
import { etiquetaUnidad, nombreCompleto, normalizarUnidad, uuid } from "../calculos";
import type { Accion, OpcionDuda } from "../dictado";
import { mismaUnidad, renglonCompatible, renglonesOtraUnidad, textoCantidad } from "../lista";
import type { Item, Producto, Rol, Sucursal } from "../tipos";
import type { NuevaOp } from "./store";

export interface AccionRevisada extends Accion {
  _key: string;
  _resuelta: boolean; // ya no tiene dudas pendientes
  /** Conflicto que no se puede resolver solo (ej. unidades distintas): el usuario puede descartarlo. */
  _conflicto?: string | null;
}

/**
 * Prepara las acciones para revisión. Detecta pedidos en una unidad distinta a la del renglón:
 * - "agregame 3 botellas más de Coca" con Coca anotada en cajas => se anota aparte (3 botellas), no se suman.
 * - restar / cambiar cantidad en otra unidad => se avisa, nunca se convierte sin equivalencia.
 */
export function prepararAcciones(acciones: Accion[], items: Item[] = []): AccionRevisada[] {
  return acciones.map((a) => {
    const r: AccionRevisada = { ...a, unidad: normalizarUnidad(a.unidad), _key: uuid(), _resuelta: !a.duda, _conflicto: null };
    const it = r.item_id ? items.find((i) => i.id === r.item_id) : undefined;
    if (!it || mismaUnidad(it, r.unidad)) return r;
    if (r.tipo === "sumar") {
      return { ...r, tipo: "agregar", item_id: null, producto_catalogo_id: it.producto_id, nombre: it.nombre, marca: r.marca ?? it.marca, presentacion: r.presentacion ?? it.presentacion };
    }
    if (r.tipo === "restar" || r.tipo === "cambiar_cantidad") {
      return {
        ...r,
        _resuelta: false,
        duda: null,
        opciones: [],
        _conflicto: `${nombreCompleto(it)} está anotado en ${etiquetaUnidad(it.unidad)} y dijiste ${etiquetaUnidad(r.unidad)}. No lo cambio para no mezclar unidades: corregilo a mano o sacá este cambio con ✕.`,
      };
    }
    return r;
  });
}

/** Aplica la opción elegida a la acción con duda. */
export function elegirOpcion(a: AccionRevisada, o: OpcionDuda, items: Item[]): AccionRevisada {
  const sig: AccionRevisada = { ...a, duda: null, opciones: [], _resuelta: true };
  if (a.tipo !== "agregar" && !a.item_id) {
    const it = items.find((i) => i.nombre === o.nombre && (i.marca ?? null) === (o.marca ?? null) && (i.presentacion ?? null) === (o.presentacion ?? null));
    if (it) sig.item_id = it.id;
    else return { ...a, _resuelta: false };
  } else {
    sig.producto_catalogo_id = o.producto_catalogo_id ?? sig.producto_catalogo_id;
    sig.nombre = o.nombre ?? sig.nombre;
    sig.marca = o.marca ?? sig.marca;
    sig.presentacion = o.presentacion ?? sig.presentacion;
    sig.unidad = normalizarUnidad(o.unidad) ?? sig.unidad;
    if (o.cantidad) sig.cantidad = o.cantidad;
  }
  if (sig.cantidad == null && sig.tipo !== "quitar" && sig.tipo !== "modificar") {
    sig.duda = "¿Cuánto?";
    sig._resuelta = false;
  }
  return sig;
}

export function describir(a: Accion, items: Item[]): { icono: string; texto: string; detalle?: string } {
  const it = a.item_id ? items.find((i) => i.id === a.item_id) : undefined;
  const nombreIt = it ? nombreCompleto(it) : nombreCompleto({ nombre: a.nombre ?? "?", marca: a.marca, presentacion: a.presentacion });
  const cant = (c: number | null, u: string | null) => (c == null ? "" : textoCantidad(c, u));
  switch (a.tipo) {
    case "agregar": {
      const pedido = { producto_id: a.producto_catalogo_id, nombre: a.nombre ?? "", marca: a.marca, presentacion: a.presentacion, unidad: a.unidad, unidades_por_bulto: a.unidades_por_bulto };
      const igual = a.nombre ? renglonCompatible(items, pedido) : undefined;
      const otras = a.nombre && !igual ? renglonesOtraUnidad(items, pedido) : [];
      const det = igual
        ? `Ya estaba anotado (${cant(igual.cantidad, igual.unidad)}): se suma${a.cantidad != null ? ` → ${cant(igual.cantidad + a.cantidad, igual.unidad)}` : ""}`
        : otras.length
          ? `Ya hay ${otras.map((o) => cant(o.cantidad, o.unidad)).join(" y ")}: se anota aparte${a.unidad ? ` en ${etiquetaUnidad(a.unidad)}` : ""}`
          : undefined;
      return {
        icono: "➕",
        texto: `${a.cantidad == null ? "" : textoCantidad(a.cantidad, a.unidad, a.unidades_por_bulto)} ${nombreCompleto({ nombre: a.nombre ?? "?", marca: a.marca, presentacion: a.presentacion })}`.trim(),
        detalle: [det, a.observaciones].filter(Boolean).join(" · ") || undefined,
      };
    }
    case "sumar":
      return { icono: "➕", texto: `${cant(a.cantidad, it?.unidad ?? a.unidad)} más de ${nombreIt}`, detalle: it && a.cantidad ? `Queda en ${cant(it.cantidad + a.cantidad, it.unidad)}` : undefined };
    case "restar":
      return {
        icono: "➖",
        texto: `${cant(a.cantidad, it?.unidad ?? a.unidad)} menos de ${nombreIt}`,
        detalle: it && a.cantidad ? (it.cantidad - a.cantidad <= 0 ? "Se saca de la lista" : `Queda en ${cant(it.cantidad - a.cantidad, it.unidad)}`) : undefined,
      };
    case "cambiar_cantidad":
      return { icono: "✏️", texto: `${nombreIt}: ${it ? cant(it.cantidad, it.unidad) : "?"} → ${cant(a.cantidad, it?.unidad ?? a.unidad)}` };
    case "quitar":
      return { icono: "🗑️", texto: `Sacar ${nombreIt}` };
    case "modificar": {
      const cambios = [
        a.marca && `marca ${a.marca}`,
        a.presentacion && `presentación ${a.presentacion}`,
        a.observaciones && `nota: ${a.observaciones}`,
        a.unidades_por_bulto && `de ${a.unidades_por_bulto} unidades`,
        a.nombre && it && a.nombre !== it.nombre && `nombre ${a.nombre}`,
        a.unidad && a.cantidad && it && !mismaUnidad(it, a.unidad) && `pasa a ${cant(a.cantidad, a.unidad)}`,
      ].filter(Boolean);
      return { icono: "✏️", texto: `${nombreIt}: ${cambios.join(", ") || "sin cambios"}` };
    }
  }
}

/**
 * Convierte las acciones confirmadas en cambios de la lista.
 * `items` tiene que ser SOLO la lista de la sucursal para la que se dicta; lo nuevo se anota para `sucursal`.
 */
export function aOperaciones(acciones: (AccionRevisada | Accion)[], items: Item[], productos: Producto[], rol: Rol, sucursal: Sucursal | null = null): NuevaOp[] {
  const ops: NuevaOp[] = [];
  // copia para que dos "agregar" del mismo producto y unidad se sumen entre sí
  const lista = items.map((i) => ({ ...i }));
  let orden = Date.now();
  for (const a of acciones) {
    if ((a as AccionRevisada)._conflicto) continue;
    const it = a.item_id ? lista.find((i) => i.id === a.item_id) : undefined;
    switch (a.tipo) {
      case "agregar": {
        if (!a.nombre || a.cantidad == null) break;
        const unidad = normalizarUnidad(a.unidad);
        const upb = a.unidades_por_bulto ?? null;
        // solo se suma a renglones de la MISMA sucursal (los viejos sin sucursal no se tocan)
        const candidatos = sucursal ? lista.filter((i) => i.sucursal === sucursal) : lista;
        const igual = renglonCompatible(candidatos, { producto_id: a.producto_catalogo_id, nombre: a.nombre, marca: a.marca, presentacion: a.presentacion, unidad, unidades_por_bulto: upb });
        if (igual) {
          ops.push({ tipo: "item.sumar", datos: { id: igual.id, delta: a.cantidad, unidad: igual.unidad } });
          igual.cantidad += a.cantidad;
          break;
        }
        const prod = a.producto_catalogo_id ? productos.find((p) => p.id === a.producto_catalogo_id) : undefined;
        const datos = {
          id: uuid(),
          producto_id: prod?.id ?? null,
          nombre: a.nombre,
          marca: a.marca,
          presentacion: a.presentacion,
          unidad,
          cantidad: a.cantidad,
          observaciones: a.observaciones,
          agregado_por: rol,
          orden: orden++,
          sucursal,
          unidades_por_bulto: upb,
        };
        ops.push({ tipo: "item.upsert", datos });
        lista.push({ ...datos, cantidad_comprada: 0, estado: "pendiente", created_at: "", updated_at: "" } as Item);
        break;
      }
      case "sumar":
      case "restar": {
        if (!it || !a.cantidad || !mismaUnidad(it, a.unidad)) break;
        const delta = a.tipo === "sumar" ? a.cantidad : -a.cantidad;
        ops.push({ tipo: "item.sumar", datos: { id: it.id, delta, unidad: it.unidad } });
        it.cantidad += delta;
        break;
      }
      case "cambiar_cantidad":
        if (it && a.cantidad && mismaUnidad(it, a.unidad)) {
          ops.push({ tipo: "item.upsert", datos: { id: it.id, cantidad: a.cantidad } });
          it.cantidad = a.cantidad;
        }
        break;
      case "quitar":
        if (it) ops.push({ tipo: "item.borrar", datos: { id: it.id } });
        break;
      case "modificar": {
        if (!it) break;
        const d: Partial<Item> & { id: string } = { id: it.id };
        if (a.marca) d.marca = a.marca;
        if (a.presentacion) d.presentacion = a.presentacion;
        if (a.observaciones) d.observaciones = a.observaciones;
        if (a.unidades_por_bulto && a.unidades_por_bulto !== it.unidades_por_bulto) d.unidades_por_bulto = a.unidades_por_bulto;
        if (a.nombre && a.nombre !== it.nombre) d.nombre = a.nombre;
        // la unidad solo cambia si viene con su cantidad en la misma frase ("poneme 3 bultos en vez de cajas")
        if (a.unidad && a.cantidad && !mismaUnidad(it, a.unidad)) {
          d.unidad = a.unidad;
          d.cantidad = a.cantidad;
        }
        if (Object.keys(d).length > 1) ops.push({ tipo: "item.upsert", datos: d });
        break;
      }
    }
  }
  return ops;
}
