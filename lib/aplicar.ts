// Aplica una operación sobre el estado local del celular (la misma lógica que hace el servidor),
// para que la pantalla muestre el cambio al instante aunque no haya internet. Puro y testeable.

import { calcularCompra, cantidadDescontada, claveProducto, estadoTrasCompra, normalizarUnidad } from "./calculos";
import { buscarPersona, COMPRADOR } from "./personas";
import type { Estado, Item, Op, Precio } from "./tipos";

/** Nombre de quien hizo el cambio, para mostrarlo al instante (el servidor lo vuelve a validar). */
function autor(e: Estado, op: Op): string | null {
  if (e.rol === "comprador") return COMPRADOR.nombre;
  return buscarPersona(op.por)?.nombre ?? null;
}

/** Marca de "guardado solo en este celular, falta enviar" */
export type ConLocal<T> = T & { _local?: boolean };

function idProducto(e: Estado, d: { producto_id: string | null; nombre: string; marca: string | null; presentacion: string | null }, item?: Item) {
  return (
    d.producto_id ??
    item?.producto_id ??
    e.productos.find((p) => claveProducto(p.nombre, p.marca, p.presentacion) === claveProducto(d.nombre, d.marca, d.presentacion))?.id ??
    "local:" + claveProducto(d.nombre, d.marca, d.presentacion)
  );
}

export function aplicarLocal(e: Estado, op: Op): Estado {
  const ahora = new Date(op.ts).toISOString();
  switch (op.tipo) {
    case "item.upsert": {
      const d = op.datos;
      const i = e.items.findIndex((x) => x.id === d.id);
      if (i === -1) {
        if (!d.nombre) return e;
        const nuevo: Item = {
          id: d.id,
          producto_id: d.producto_id ?? null,
          nombre: d.nombre,
          marca: d.marca ?? null,
          presentacion: d.presentacion ?? null,
          unidad: normalizarUnidad(d.unidad),
          cantidad: d.cantidad ?? 1,
          cantidad_comprada: 0,
          observaciones: d.observaciones ?? null,
          estado: d.estado === "sin_stock" ? "sin_stock" : "pendiente",
          agregado_por: e.rol,
          orden: d.orden ?? op.ts,
          sucursal: d.sucursal ?? null,
          unidades_por_bulto: d.unidades_por_bulto ?? null,
          anotado_por: autor(e, op),
          cambiado_por: null,
          created_at: ahora,
          updated_at: ahora,
          _local: true,
        };
        return { ...e, items: [...e.items, nuevo] };
      }
      const prev = e.items[i];
      const sig: Item = { ...prev, _local: true, updated_at: ahora, cambiado_por: autor(e, op) ?? prev.cambiado_por ?? null };
      for (const k of ["nombre", "marca", "presentacion", "observaciones", "cantidad", "orden", "producto_id", "sucursal", "unidades_por_bulto"] as const) {
        if (d[k] !== undefined) (sig as unknown as Record<string, unknown>)[k] = d[k];
      }
      if (d.unidad !== undefined) sig.unidad = normalizarUnidad(d.unidad);
      if (d.estado === "sin_stock" && e.rol === "comprador") sig.estado = "sin_stock";
      else if (d.estado === "pendiente" || d.cantidad !== undefined) sig.estado = estadoTrasCompra(sig.cantidad, sig.cantidad_comprada);
      const items = [...e.items];
      items[i] = sig;
      return { ...e, items };
    }
    case "item.sumar": {
      const items = e.items.flatMap((x) => {
        if (x.id !== op.datos.id) return [x];
        // nunca sumar en otra unidad (mismo control que el servidor)
        const u = normalizarUnidad(op.datos.unidad);
        const ux = normalizarUnidad(x.unidad);
        if (u && ux && u !== ux) return [x];
        const c = x.cantidad + op.datos.delta;
        if (c <= 0) return x.cantidad_comprada > 0 ? [{ ...x, cantidad: x.cantidad_comprada, estado: "comprado" as const, _local: true }] : [];
        return [{ ...x, cantidad: c, estado: x.estado === "sin_stock" ? x.estado : estadoTrasCompra(c, x.cantidad_comprada), cambiado_por: autor(e, op) ?? x.cambiado_por ?? null, _local: true }];
      });
      return { ...e, items };
    }
    case "item.borrar": {
      const it = e.items.find((x) => x.id === op.datos.id);
      if (it && it.cantidad_comprada > 0 && e.rol !== "comprador") return e;
      return { ...e, items: e.items.filter((x) => x.id !== op.datos.id) };
    }
    case "proveedor.upsert": {
      const d = op.datos;
      const existe = e.proveedores.some((p) => p.id === d.id);
      const proveedores = existe
        ? e.proveedores.map((p) => (p.id === d.id ? { ...p, nombre: d.nombre, telefono: d.telefono ?? p.telefono, notas: d.notas ?? p.notas } : p))
        : [...e.proveedores, { id: d.id, nombre: d.nombre, telefono: d.telefono ?? null, notas: d.notas ?? null, activo: true }];
      return { ...e, proveedores: proveedores.sort((a, b) => a.nombre.localeCompare(b.nombre)) };
    }
    case "precio.registrar": {
      const d = op.datos;
      if (e.precios.some((p) => p.id === d.id)) return e;
      const jornada = e.jornada ?? { id: "local-" + op.id, iniciada_at: ahora, finalizada_at: null, resumen: null };
      const item = d.item_id ? e.items.find((x) => x.id === d.item_id) : undefined;
      const calc = calcularCompra(d);
      const producto_id = idProducto(e, d, item);
      const registro: ConLocal<Precio> = {
        id: d.id,
        producto_id,
        proveedor_id: d.proveedor_id,
        item_id: item ? d.item_id : null,
        jornada_id: jornada.id,
        fecha: d.fecha,
        cantidad: d.cantidad,
        unidad: normalizarUnidad(d.unidad),
        unidades_por_bulto: d.unidades_por_bulto,
        precio_unidad_compra: d.precio_unidad_compra,
        descuento_pct: d.descuento_pct,
        precio_neto: calc.precio_neto,
        importe_total: calc.importe_total,
        costo_unitario: calc.costo_unitario,
        anulado: false,
        cantidad_lista: item ? (d.cantidad_lista ?? 0) : 0,
        tipo: "compra",
        sucursal: item?.sucursal ?? null,
        grupo_id: d.grupo_id ?? null,
        _local: true,
      };
      const descuenta = registro.cantidad_lista ?? 0;
      const items =
        item && descuenta > 0
          ? e.items.map((x) => {
              if (x.id !== item.id) return x;
              const comprada = x.cantidad_comprada + descuenta;
              return { ...x, cantidad_comprada: comprada, estado: estadoTrasCompra(x.cantidad, comprada), _local: true };
            })
          : e.items;
      return { ...e, jornada, items, precios: [registro, ...e.precios] };
    }
    case "precio.anular": {
      const r = e.precios.find((p) => p.id === op.datos.id);
      if (!r || r.anulado) return e;
      const descuenta = cantidadDescontada(r);
      const items = e.items.map((x) => {
        if (x.id !== r.item_id || descuenta <= 0) return x;
        const comprada = Math.max(x.cantidad_comprada - descuenta, 0);
        return { ...x, cantidad_comprada: comprada, estado: estadoTrasCompra(x.cantidad, comprada), _local: true };
      });
      return { ...e, items, precios: e.precios.map((p) => (p.id === r.id ? { ...p, anulado: true, _local: true } : p)) };
    }
    case "consulta.registrar": {
      const d = op.datos;
      const consultas = e.consultas ?? [];
      if (consultas.some((p) => p.id === d.id)) return e;
      const item = d.item_id ? e.items.find((x) => x.id === d.item_id) : undefined;
      const calc = calcularCompra({ ...d, cantidad: 1 });
      const registro: ConLocal<Precio> = {
        id: d.id,
        producto_id: idProducto(e, d, item),
        proveedor_id: d.proveedor_id,
        item_id: item ? d.item_id : null,
        jornada_id: null,
        fecha: d.fecha,
        cantidad: 1,
        unidad: normalizarUnidad(d.unidad),
        unidades_por_bulto: d.unidades_por_bulto,
        precio_unidad_compra: d.precio_unidad_compra,
        descuento_pct: d.descuento_pct,
        precio_neto: calc.precio_neto,
        importe_total: 0,
        costo_unitario: calc.costo_unitario,
        anulado: false,
        cantidad_lista: 0,
        tipo: "consulta",
        notas: d.notas,
        _local: true,
      };
      return { ...e, consultas: [registro, ...consultas] };
    }
    case "consulta.anular":
      return { ...e, consultas: (e.consultas ?? []).map((p) => (p.id === op.datos.id ? { ...p, anulado: true } : p)) };
    case "jornada.iniciar":
      return e.jornada ? e : { ...e, jornada: { id: op.datos.id, iniciada_at: ahora, finalizada_at: null, resumen: null } };
    case "jornada.finalizar": {
      const items = e.items
        .filter((x) => x.estado !== "comprado")
        .map((x) =>
          x.estado === "parcial"
            ? { ...x, cantidad: x.cantidad - x.cantidad_comprada, cantidad_comprada: 0, estado: "pendiente" as const }
            : x.estado === "sin_stock"
              ? { ...x, estado: "pendiente" as const }
              : x,
        );
      return { ...e, jornada: null, items };
    }
    default:
      return e;
  }
}

/** Descripción corta de una operación, para mostrar errores pendientes. */
export function describirOp(op: Op, e: Estado | null): string {
  const item = (id: string) => e?.items.find((i) => i.id === id);
  const nombre = (id: string) => {
    const i = item(id);
    return i ? [i.nombre, i.marca, i.presentacion].filter(Boolean).join(" ") : "un producto";
  };
  switch (op.tipo) {
    case "item.upsert":
      return op.datos.nombre && !item(op.datos.id) ? `Agregar ${op.datos.nombre}` : `Cambiar ${nombre(op.datos.id)}`;
    case "item.sumar":
      return `${op.datos.delta > 0 ? "Sumar" : "Restar"} ${Math.abs(op.datos.delta)} a ${nombre(op.datos.id)}`;
    case "item.borrar":
      return `Sacar ${nombre(op.datos.id)}`;
    case "proveedor.upsert":
      return `Proveedor ${op.datos.nombre}`;
    case "precio.registrar":
      return `Compra de ${op.datos.nombre} en ${op.datos.proveedor_nombre} ($${op.datos.precio_unidad_compra})`;
    case "precio.anular":
      return "Anular una compra";
    case "consulta.registrar":
      return `Precio consultado de ${op.datos.nombre} en ${op.datos.proveedor_nombre}`;
    case "consulta.anular":
      return "Anular un precio consultado";
    case "jornada.iniciar":
      return "Iniciar jornada";
    case "jornada.finalizar":
      return "Finalizar jornada";
  }
}
