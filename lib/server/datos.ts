import "server-only";
import { z } from "zod";
import {
  calcularCompra,
  claveProducto,
  claveProveedor,
  normalizarUnidad,
  resumirJornada,
} from "../calculos";
import { textoCantidad } from "../lista";
import { autorValido } from "../personas";
import { nombreSucursal } from "../sucursales";
import type { Estado, Item, Jornada, Movimiento, Op, Precio, Producto, Proveedor, Rol } from "../tipos";
import { db, datosRealtime } from "./supabase";

const COLS_PRODUCTO = "id,nombre,marca,presentacion,unidad_compra,unidades_por_bulto,veces_pedido,ultimo_pedido_at";
const COLS_ITEM =
  "id,producto_id,nombre,marca,presentacion,unidad,cantidad,cantidad_comprada,observaciones,estado,agregado_por,orden,sucursal,unidades_por_bulto,anotado_por,cambiado_por,created_at,updated_at";
const COLS_PRECIO =
  "id,producto_id,proveedor_id,item_id,jornada_id,fecha,cantidad,unidad,unidades_por_bulto,precio_unidad_compra,descuento_pct,precio_neto,importe_total,costo_unitario,anulado,cantidad_lista,sucursal,grupo_id";
const COLS_CONSULTA =
  "id,producto_id,proveedor_id,item_id,fecha,unidad,unidades_por_bulto,precio_unidad_compra,descuento_pct,precio_neto,costo_unitario,anulado,notas";

function num<T extends Record<string, unknown>>(r: T, campos: (keyof T)[]): T {
  const o = { ...r };
  for (const c of campos) if (o[c] !== null && o[c] !== undefined) (o as Record<string, unknown>)[c as string] = Number(o[c]);
  return o;
}

export const normItem = (r: Record<string, unknown>) => num(r, ["cantidad", "cantidad_comprada", "orden", "unidades_por_bulto"]) as unknown as Item;
export const normProducto = (r: Record<string, unknown>) => num(r, ["unidades_por_bulto", "veces_pedido"]) as unknown as Producto;
export const normPrecio = (r: Record<string, unknown>) =>
  ({
    ...num(r, ["cantidad", "unidades_por_bulto", "precio_unidad_compra", "descuento_pct", "precio_neto", "importe_total", "costo_unitario", "cantidad_lista"]),
    tipo: "compra",
  }) as unknown as Precio;
export const normConsulta = (r: Record<string, unknown>) =>
  ({
    ...num(r, ["unidades_por_bulto", "precio_unidad_compra", "descuento_pct", "precio_neto", "costo_unitario"]),
    jornada_id: null,
    cantidad: 1,
    importe_total: 0,
    cantidad_lista: 0,
    tipo: "consulta",
  }) as unknown as Precio;

function chequear<T>(res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data;
}

// ---------- Lectura ----------

export async function cargarEstado(rol: Rol): Promise<Estado> {
  const s = db();
  const [items, productos, jornada] = await Promise.all([
    s.from("compras_items").select(COLS_ITEM).is("archivado_at", null).order("orden").order("created_at"),
    s.from("compras_productos").select(COLS_PRODUCTO).order("veces_pedido", { ascending: false }).limit(2000),
    s.from("compras_jornadas").select("id,iniciada_at,finalizada_at,resumen").is("finalizada_at", null).maybeSingle(),
  ]);

  let proveedores: Proveedor[] = [];
  let precios: Precio[] = [];
  let consultas: Precio[] = [];
  if (rol === "comprador") {
    const [pv, pr, cs] = await Promise.all([
      s.from("compras_proveedores").select("id,nombre,telefono,notas,activo").order("nombre"),
      // incluye anuladas de la jornada abierta para poder mostrarlas tachadas; el resto solo válidas
      s.from("compras_precios").select(COLS_PRECIO).eq("anulado", false).order("fecha", { ascending: false }).limit(5000),
      s.from("compras_consultas").select(COLS_CONSULTA).eq("anulado", false).order("fecha", { ascending: false }).limit(2000),
    ]);
    proveedores = chequear(pv) as Proveedor[];
    precios = (chequear(pr) ?? []).map(normPrecio);
    consultas = (chequear(cs) ?? []).map(normConsulta);
  }

  return {
    rol,
    items: (chequear(items) ?? []).map(normItem),
    productos: (chequear(productos) ?? []).map(normProducto),
    proveedores,
    precios,
    consultas,
    jornada: (chequear(jornada) as Jornada | null) ?? null,
    servidor_at: new Date().toISOString(),
    realtime: datosRealtime(),
  };
}

// ---------- Resolución de catálogo ----------

async function resolverProducto(d: {
  producto_id?: string | null;
  nombre: string;
  marca?: string | null;
  presentacion?: string | null;
  unidad?: string | null;
  unidades_por_bulto?: number | null;
}): Promise<string> {
  const s = db();
  if (d.producto_id) {
    const r = await s.from("compras_productos").select("id").eq("id", d.producto_id).maybeSingle();
    if (r.data) return r.data.id as string;
  }
  const clave = claveProducto(d.nombre, d.marca, d.presentacion);
  const existente = await s.from("compras_productos").select("id").eq("clave", clave).maybeSingle();
  if (existente.data) return existente.data.id as string;
  const nuevo = await s
    .from("compras_productos")
    .upsert(
      {
        nombre: d.nombre.trim(),
        marca: d.marca?.trim() || null,
        presentacion: d.presentacion?.trim() || null,
        unidad_compra: normalizarUnidad(d.unidad),
        unidades_por_bulto: d.unidades_por_bulto ?? null,
        clave,
      },
      { onConflict: "clave", ignoreDuplicates: true },
    )
    .select("id")
    .maybeSingle();
  if (nuevo.data) return nuevo.data.id as string;
  const otra = await s.from("compras_productos").select("id").eq("clave", clave).single();
  return (chequear(otra) as { id: string }).id;
}

async function resolverProveedor(id: string, nombre: string): Promise<string> {
  const s = db();
  const porId = await s.from("compras_proveedores").select("id").eq("id", id).maybeSingle();
  if (porId.data) return porId.data.id as string;
  const clave = claveProveedor(nombre);
  const porClave = await s.from("compras_proveedores").select("id").eq("clave", clave).maybeSingle();
  if (porClave.data) return porClave.data.id as string;
  const ins = await s.from("compras_proveedores").insert({ id, nombre: nombre.trim(), clave }).select("id").single();
  if (ins.error) {
    const otra = await s.from("compras_proveedores").select("id").eq("clave", clave).single();
    return (chequear(otra) as { id: string }).id;
  }
  return ins.data.id as string;
}

// ---------- Validación de operaciones ----------

const txt = (max = 200) => z.string().trim().max(max);
const txtN = (max = 200) => txt(max).nullable().optional();
const uuidZ = z.string().uuid();

const itemDatos = z.object({
  id: uuidZ,
  producto_id: uuidZ.nullable().optional(),
  nombre: txt(120).min(1).optional(),
  marca: txtN(80),
  presentacion: txtN(80),
  unidad: txtN(40),
  cantidad: z.number().positive().max(100000).optional(),
  observaciones: txtN(300),
  estado: z.enum(["pendiente", "sin_stock"]).optional(),
  agregado_por: z.enum(["dueno", "comprador"]).nullable().optional(),
  orden: z.number().optional(),
  sucursal: z.enum(["san_martin", "alberdi"]).nullable().optional(),
  unidades_por_bulto: z.number().positive().max(10000).nullable().optional(),
});

const opSchema = z.discriminatedUnion("tipo", [
  z.object({ id: uuidZ, ts: z.number(), tipo: z.literal("item.upsert"), datos: itemDatos }),
  z.object({
    id: uuidZ, ts: z.number(), tipo: z.literal("item.sumar"),
    datos: z.object({ id: uuidZ, delta: z.number().min(-100000).max(100000), unidad: txtN(40) }),
  }),
  z.object({ id: uuidZ, ts: z.number(), tipo: z.literal("item.borrar"), datos: z.object({ id: uuidZ }) }),
  z.object({
    id: uuidZ, ts: z.number(), tipo: z.literal("proveedor.upsert"),
    datos: z.object({ id: uuidZ, nombre: txt(80).min(1), telefono: txtN(40), notas: txtN(300) }),
  }),
  z.object({
    id: uuidZ, ts: z.number(), tipo: z.literal("precio.registrar"),
    datos: z.object({
      id: uuidZ,
      item_id: uuidZ.nullable(),
      producto_id: uuidZ.nullable(),
      nombre: txt(120).min(1),
      marca: txtN(80),
      presentacion: txtN(80),
      proveedor_id: uuidZ,
      proveedor_nombre: txt(80).min(1),
      cantidad: z.number().positive().max(100000),
      unidad: txtN(40),
      unidades_por_bulto: z.number().positive().max(10000).nullable(),
      precio_unidad_compra: z.number().min(0).max(1e10),
      descuento_pct: z.number().min(0).max(100),
      fecha: z.string().datetime({ offset: true }),
      cantidad_lista: z.number().min(0).max(100000).nullable().optional(),
      grupo_id: uuidZ.nullable().optional(),
    }),
  }),
  z.object({
    id: uuidZ, ts: z.number(), tipo: z.literal("consulta.registrar"),
    datos: z.object({
      id: uuidZ,
      item_id: uuidZ.nullable(),
      producto_id: uuidZ.nullable(),
      nombre: txt(120).min(1),
      marca: txtN(80),
      presentacion: txtN(80),
      proveedor_id: uuidZ,
      proveedor_nombre: txt(80).min(1),
      unidad: txtN(40),
      unidades_por_bulto: z.number().positive().max(10000).nullable(),
      precio_unidad_compra: z.number().min(0).max(1e10),
      descuento_pct: z.number().min(0).max(100),
      fecha: z.string().datetime({ offset: true }),
      notas: txtN(300),
    }),
  }),
  z.object({ id: uuidZ, ts: z.number(), tipo: z.literal("consulta.anular"), datos: z.object({ id: uuidZ }) }),
  z.object({ id: uuidZ, ts: z.number(), tipo: z.literal("precio.anular"), datos: z.object({ id: uuidZ }) }),
  z.object({ id: uuidZ, ts: z.number(), tipo: z.literal("jornada.iniciar"), datos: z.object({ id: uuidZ }) }),
  z.object({ id: uuidZ, ts: z.number(), tipo: z.literal("jornada.finalizar"), datos: z.object({ id: uuidZ }) }),
]);

// El dueño solo maneja la lista. Precios, proveedores, jornadas y consultas son del comprador.
const PERMISOS_DUENO = new Set(["item.upsert", "item.sumar", "item.borrar"]);

export interface ResultadoOp {
  id: string;
  ok: boolean;
  error?: string;
  /** error definitivo: el cliente debe descartar la operación */
  descartar?: boolean;
}

export async function aplicarOps(rol: Rol, crudas: unknown[]): Promise<ResultadoOp[]> {
  const resultados: ResultadoOp[] = [];
  for (const cruda of crudas.slice(0, 200)) {
    const parsed = opSchema.safeParse(cruda);
    const id = (cruda as { id?: string })?.id ?? "?";
    if (!parsed.success) {
      resultados.push({ id, ok: false, descartar: true, error: "Dato inválido: " + parsed.error.issues[0]?.message });
      continue;
    }
    const op = parsed.data as Op;
    if (rol === "dueno" && !PERMISOS_DUENO.has(op.tipo)) {
      resultados.push({ id, ok: false, descartar: true, error: "Sin permiso" });
      continue;
    }
    try {
      await aplicarOp(rol, op, autorValido(rol, (cruda as { por?: unknown })?.por));
      resultados.push({ id, ok: true });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // Errores de datos (constraint, check) se descartan; errores de red se reintentan.
      const definitivo = /violates|invalid|inválid|no se|not found|null value|distinta|permiso|ya existe/i.test(msg);
      resultados.push({ id, ok: false, error: msg, descartar: definitivo });
      if (!definitivo) break; // mantener el orden: no seguir si falló algo transitorio
    }
  }
  return resultados;
}

/** Deja asentado quién hizo qué en la lista. Nunca hace fallar el cambio en sí. */
async function registrarMovimiento(op: Op, rol: Rol, por: string | null, accion: string, item: Pick<Item, "id" | "sucursal"> | null, detalle: string) {
  try {
    await db()
      .from("compras_movimientos")
      .upsert({ id: op.id, fecha: new Date(op.ts).toISOString(), por, rol, accion, item_id: item?.id ?? null, sucursal: item?.sucursal ?? null, detalle }, { onConflict: "id", ignoreDuplicates: true });
  } catch (e) {
    console.error("[movimientos]", e);
  }
}

const nombreItem = (i: Pick<Item, "nombre" | "marca" | "presentacion">) => [i.nombre, i.marca && !i.nombre.toLowerCase().includes(i.marca.toLowerCase()) ? i.marca : null, i.presentacion].filter(Boolean).join(" ");

async function aplicarOp(rol: Rol, op: Op, por: string | null = null) {
  const s = db();
  switch (op.tipo) {
    case "item.upsert": {
      const d = op.datos;
      const actual = await s.from("compras_items").select(COLS_ITEM).eq("id", d.id).maybeSingle();
      const previo = actual.data ? normItem(actual.data) : null;
      if (!previo) {
        if (!d.nombre) throw new Error("Producto sin nombre: no se puede agregar");
        const producto_id = await resolverProducto({
          producto_id: d.producto_id,
          nombre: d.nombre,
          marca: d.marca,
          presentacion: d.presentacion,
          unidad: d.unidad,
          unidades_por_bulto: d.unidades_por_bulto ?? null,
        });
        chequear(
          await s.from("compras_items").upsert(
            {
              id: d.id,
              producto_id,
              nombre: d.nombre,
              marca: d.marca ?? null,
              presentacion: d.presentacion ?? null,
              unidad: normalizarUnidad(d.unidad),
              cantidad: d.cantidad ?? 1,
              observaciones: d.observaciones ?? null,
              estado: rol === "comprador" && d.estado === "sin_stock" ? "sin_stock" : "pendiente",
              agregado_por: rol, // nunca se confía en lo que manda el celular
              orden: d.orden ?? Date.now(),
              sucursal: d.sucursal ?? null,
              unidades_por_bulto: d.unidades_por_bulto ?? null,
              anotado_por: por,
            },
            { onConflict: "id", ignoreDuplicates: true },
          ),
        );
        await registrarMovimiento(op, rol, por, "agrego", { id: d.id, sucursal: d.sucursal ?? null }, `Anotó ${textoCantidad(d.cantidad ?? 1, normalizarUnidad(d.unidad), d.unidades_por_bulto)} ${nombreItem({ nombre: d.nombre, marca: d.marca ?? null, presentacion: d.presentacion ?? null })}`);
        const prod = await s.from("compras_productos").select("veces_pedido").eq("id", producto_id).single();
        if (prod.data) {
          await s
            .from("compras_productos")
            .update({ veces_pedido: Number(prod.data.veces_pedido ?? 0) + 1, ultimo_pedido_at: new Date().toISOString() })
            .eq("id", producto_id);
        }
        return;
      }
      const cambios: Record<string, unknown> = {};
      for (const k of ["nombre", "marca", "presentacion", "observaciones", "cantidad", "orden", "sucursal", "unidades_por_bulto"] as const) {
        if (d[k] !== undefined) cambios[k] = d[k];
      }
      if (d.unidad !== undefined) cambios.unidad = normalizarUnidad(d.unidad);
      if (d.estado !== undefined && rol === "comprador") {
        cambios.estado =
          d.estado === "sin_stock" ? "sin_stock" : previo.cantidad_comprada > 0 ? (previo.cantidad_comprada >= (d.cantidad ?? previo.cantidad) ? "comprado" : "parcial") : "pendiente";
      } else if (d.cantidad !== undefined && previo.cantidad_comprada > 0) {
        cambios.estado = previo.cantidad_comprada >= d.cantidad ? "comprado" : "parcial";
      }
      const identidadCambio =
        (d.nombre !== undefined && d.nombre !== previo.nombre) ||
        (d.marca !== undefined && (d.marca ?? null) !== previo.marca) ||
        (d.presentacion !== undefined && (d.presentacion ?? null) !== previo.presentacion) ||
        (d.producto_id !== undefined && d.producto_id !== previo.producto_id);
      if (identidadCambio) {
        cambios.producto_id = await resolverProducto({
          producto_id: d.producto_id ?? null,
          nombre: (d.nombre ?? previo.nombre) as string,
          marca: d.marca !== undefined ? d.marca : previo.marca,
          presentacion: d.presentacion !== undefined ? d.presentacion : previo.presentacion,
          unidad: d.unidad !== undefined ? d.unidad : previo.unidad,
        });
      }
      if (Object.keys(cambios).length) {
        chequear(await s.from("compras_items").update({ ...cambios, cambiado_por: por }).eq("id", d.id));
        const partes: string[] = [];
        if (cambios.cantidad !== undefined && cambios.cantidad !== previo.cantidad) partes.push(`cantidad ${textoCantidad(previo.cantidad, previo.unidad)} → ${textoCantidad(cambios.cantidad as number, (cambios.unidad as string | null) ?? previo.unidad)}`);
        else if (cambios.unidad !== undefined && cambios.unidad !== previo.unidad) partes.push(`unidad → ${cambios.unidad ?? "sin unidad"}`);
        if (cambios.sucursal !== undefined && cambios.sucursal !== previo.sucursal) partes.push(`pasó a ${nombreSucursal(cambios.sucursal as Item["sucursal"])}`);
        if (cambios.estado === "sin_stock" && previo.estado !== "sin_stock") partes.push("no había stock");
        if (previo.estado === "sin_stock" && cambios.estado && cambios.estado !== "sin_stock") partes.push("vuelve a pendientes");
        for (const k of ["nombre", "marca", "presentacion", "observaciones"] as const) {
          if (cambios[k] !== undefined && cambios[k] !== previo[k]) partes.push(`${k === "presentacion" ? "tamaño" : k === "observaciones" ? "nota" : k} → ${cambios[k] ?? "(vacío)"}`);
        }
        if (cambios.unidades_por_bulto !== undefined && cambios.unidades_por_bulto !== previo.unidades_por_bulto) partes.push(`unidades por ${previo.unidad ?? "bulto"} → ${cambios.unidades_por_bulto ?? "sin dato"}`);
        if (partes.length) await registrarMovimiento(op, rol, por, "cambio", { id: d.id, sucursal: (cambios.sucursal as Item["sucursal"]) ?? previo.sucursal }, `Cambió ${nombreItem(previo)}: ${partes.join(", ")}`);
      }
      return;
    }
    case "item.sumar": {
      // idempotente (op.id) y sin mezclar unidades
      const antes = await s.from("compras_items").select(COLS_ITEM).eq("id", op.datos.id).maybeSingle();
      const r = chequear(await s.rpc("compras_item_sumar", { p_id: op.datos.id, p_delta: op.datos.delta, p_op_id: op.id, p_unidad: normalizarUnidad(op.datos.unidad) }));
      if (r === "ok" && antes.data) {
        const it = normItem(antes.data);
        await s.from("compras_items").update({ cambiado_por: por }).eq("id", it.id);
        const d = op.datos.delta;
        await registrarMovimiento(op, rol, por, d > 0 ? "sumo" : "resto", it, `${d > 0 ? "Sumó" : "Restó"} ${textoCantidad(Math.abs(d), it.unidad)} ${d > 0 ? "a" : "de"} ${nombreItem(it)} (queda en ${textoCantidad(Math.max(it.cantidad + d, 0), it.unidad)})`);
      }
      return;
    }
    case "item.borrar": {
      const r = await s.from("compras_items").select(COLS_ITEM).eq("id", op.datos.id).maybeSingle();
      if (!r.data) return;
      const it = normItem(r.data);
      const detalle = `Sacó ${textoCantidad(it.cantidad, it.unidad, it.unidades_por_bulto)} ${nombreItem(it)} de la lista`;
      if (Number(r.data.cantidad_comprada) > 0) {
        if (rol === "dueno") throw new Error("Ya se compró una parte: no se puede borrar");
        // el comprador lo saca de la lista sin perder el historial
        chequear(await s.from("compras_items").update({ archivado_at: new Date().toISOString(), cambiado_por: por }).eq("id", op.datos.id));
        await registrarMovimiento(op, rol, por, "saco", it, detalle);
        return;
      }
      chequear(await s.from("compras_items").delete().eq("id", op.datos.id));
      await registrarMovimiento(op, rol, por, "saco", it, detalle);
      return;
    }
    case "proveedor.upsert": {
      const d = op.datos;
      const clave = claveProveedor(d.nombre);
      const existente = await s.from("compras_proveedores").select("id").eq("id", d.id).maybeSingle();
      if (existente.data) {
        const choque = await s.from("compras_proveedores").select("id").eq("clave", clave).neq("id", d.id).maybeSingle();
        if (choque.data) throw new Error("Ya existe otro proveedor con ese nombre: no se puede renombrar");
        chequear(
          await s.from("compras_proveedores").update({ nombre: d.nombre, clave, telefono: d.telefono ?? null, notas: d.notas ?? null }).eq("id", d.id),
        );
      } else {
        await resolverProveedor(d.id, d.nombre);
      }
      return;
    }
    case "precio.registrar": {
      const d = op.datos;
      const producto_id = await resolverProducto({
        producto_id: d.producto_id,
        nombre: d.nombre,
        marca: d.marca,
        presentacion: d.presentacion,
        unidad: d.unidad,
        unidades_por_bulto: d.unidades_por_bulto,
      });
      const proveedor_id = await resolverProveedor(d.proveedor_id, d.proveedor_nombre);
      const unidad = normalizarUnidad(d.unidad);
      const calc = calcularCompra({
        cantidad: d.cantidad,
        unidad,
        unidades_por_bulto: d.unidades_por_bulto,
        precio_unidad_compra: d.precio_unidad_compra,
        descuento_pct: d.descuento_pct,
      });
      let item_id = d.item_id;
      let cantidad_lista: number = 0;
      if (item_id) {
        const it = await s.from("compras_items").select("id,unidad").eq("id", item_id).maybeSingle();
        if (!it.data) item_id = null;
        else if (d.cantidad_lista !== undefined) cantidad_lista = d.cantidad_lista ?? 0; // null = no descontar
        else cantidad_lista = normalizarUnidad(it.data.unidad as string | null) === unidad || !it.data.unidad ? d.cantidad : 0; // celulares viejos
      }
      chequear(
        await s.rpc("compras_registrar_precio", {
          p: {
            id: d.id,
            producto_id,
            proveedor_id,
            item_id,
            fecha: d.fecha,
            cantidad: d.cantidad,
            unidad,
            unidades_por_bulto: d.unidades_por_bulto,
            precio_unidad_compra: d.precio_unidad_compra,
            descuento_pct: d.descuento_pct,
            precio_neto: calc.precio_neto,
            importe_total: calc.importe_total,
            costo_unitario: calc.costo_unitario,
            cantidad_lista,
            grupo_id: d.grupo_id ?? null,
          },
        }),
      );
      return;
    }
    case "consulta.registrar": {
      const d = op.datos;
      const producto_id = await resolverProducto({ producto_id: d.producto_id, nombre: d.nombre, marca: d.marca, presentacion: d.presentacion, unidad: d.unidad, unidades_por_bulto: d.unidades_por_bulto });
      const proveedor_id = await resolverProveedor(d.proveedor_id, d.proveedor_nombre);
      const unidad = normalizarUnidad(d.unidad);
      const calc = calcularCompra({ cantidad: 1, unidad, unidades_por_bulto: d.unidades_por_bulto, precio_unidad_compra: d.precio_unidad_compra, descuento_pct: d.descuento_pct });
      let item_id = d.item_id;
      if (item_id) {
        const it = await s.from("compras_items").select("id").eq("id", item_id).maybeSingle();
        if (!it.data) item_id = null;
      }
      chequear(
        await s.from("compras_consultas").upsert(
          {
            id: d.id, producto_id, proveedor_id, item_id, fecha: d.fecha, unidad, unidades_por_bulto: d.unidades_por_bulto,
            precio_unidad_compra: d.precio_unidad_compra, descuento_pct: d.descuento_pct, precio_neto: calc.precio_neto,
            costo_unitario: calc.costo_unitario, notas: d.notas ?? null,
          },
          { onConflict: "id", ignoreDuplicates: true },
        ),
      );
      return;
    }
    case "consulta.anular": {
      chequear(await s.from("compras_consultas").update({ anulado: true, anulado_at: new Date().toISOString() }).eq("id", op.datos.id));
      return;
    }
    case "precio.anular": {
      chequear(await s.rpc("compras_anular_precio", { p_id: op.datos.id }));
      return;
    }
    case "jornada.iniciar": {
      const abierta = await s.from("compras_jornadas").select("id").is("finalizada_at", null).maybeSingle();
      if (abierta.data) return;
      const r = await s.from("compras_jornadas").insert({ id: op.datos.id });
      if (r.error && !/duplicate|unique/i.test(r.error.message)) throw new Error(r.error.message);
      return;
    }
    case "jornada.finalizar": {
      const j = await s.from("compras_jornadas").select("id,iniciada_at,finalizada_at").is("finalizada_at", null).maybeSingle();
      if (!j.data) return; // ya cerrada
      const resumen = await armarResumen(j.data.id as string, j.data.iniciada_at as string);
      chequear(await s.rpc("compras_cerrar_jornada", { p_id: j.data.id, p_resumen: resumen }));
      return;
    }
  }
}

export async function armarResumen(jornada_id: string, iniciada_at: string) {
  const s = db();
  const deJornada = (chequear(await s.from("compras_precios").select(COLS_PRECIO).eq("jornada_id", jornada_id).eq("anulado", false)) ?? []).map(normPrecio);
  const productoIds = [...new Set(deJornada.map((p) => p.producto_id))];
  const previos = productoIds.length
    ? (chequear(
        await s.from("compras_precios").select(COLS_PRECIO).in("producto_id", productoIds).eq("anulado", false).neq("jornada_id", jornada_id).order("fecha", { ascending: false }).limit(5000),
      ) ?? []).map(normPrecio)
    : [];
  // precios previos sin jornada (null) no los trae .neq: se suman aparte
  const sinJornada = productoIds.length
    ? (chequear(await s.from("compras_precios").select(COLS_PRECIO).in("producto_id", productoIds).eq("anulado", false).is("jornada_id", null).limit(5000)) ?? []).map(normPrecio)
    : [];
  const consultas = productoIds.length
    ? (chequear(await s.from("compras_consultas").select(COLS_CONSULTA).in("producto_id", productoIds).eq("anulado", false).limit(5000)) ?? []).map(normConsulta)
    : [];
  const [provs, prods, items] = await Promise.all([
    s.from("compras_proveedores").select("id,nombre,telefono,notas,activo"),
    productoIds.length ? s.from("compras_productos").select("id,nombre,marca,presentacion").in("id", productoIds) : Promise.resolve({ data: [], error: null }),
    s.from("compras_items").select(COLS_ITEM).is("archivado_at", null),
  ]);
  const nombres = new Map<string, string>(
    (chequear(prods) as { id: string; nombre: string; marca: string | null; presentacion: string | null }[]).map((p) => [
      p.id,
      [p.nombre, p.marca, p.presentacion].filter(Boolean).join(" "),
    ]),
  );
  return resumirJornada({
    jornada_id,
    fecha: iniciada_at,
    precios: [...deJornada, ...previos, ...sinJornada],
    consultas,
    proveedores: chequear(provs) as Proveedor[],
    nombres,
    items: (chequear(items) ?? []).map(normItem),
  });
}

// ---------- Consultas para pantallas del comprador ----------

export async function historialDeProducto(producto_id: string) {
  const s = db();
  const [r, c] = await Promise.all([
    s.from("compras_precios").select(COLS_PRECIO).eq("producto_id", producto_id).order("fecha", { ascending: false }).limit(1000),
    s.from("compras_consultas").select(COLS_CONSULTA).eq("producto_id", producto_id).order("fecha", { ascending: false }).limit(500),
  ]);
  return { precios: (chequear(r) ?? []).map(normPrecio), consultas: (chequear(c) ?? []).map(normConsulta) };
}

export async function preciosEnRango(desde: string, hasta: string, proveedor_id?: string | null) {
  const s = db();
  let q = s.from("compras_precios").select(COLS_PRECIO).gte("fecha", desde).lt("fecha", hasta).eq("anulado", false).order("fecha", { ascending: false }).limit(10000);
  if (proveedor_id) q = q.eq("proveedor_id", proveedor_id);
  return (chequear(await q) ?? []).map(normPrecio);
}

export async function listarMovimientos(limite = 300): Promise<Movimiento[]> {
  const r = await db().from("compras_movimientos").select("id,fecha,por,accion,sucursal,detalle").order("fecha", { ascending: false }).limit(limite);
  return chequear(r) as Movimiento[];
}

export async function listarJornadas() {
  const s = db();
  const r = await s.from("compras_jornadas").select("id,iniciada_at,finalizada_at,resumen").not("finalizada_at", "is", null).order("iniciada_at", { ascending: false }).limit(200);
  return chequear(r) as Jornada[];
}

export async function todosLosPrecios() {
  const s = db();
  const filas: Precio[] = [];
  for (let desde = 0; desde < 200000; desde += 1000) {
    const r = await s.from("compras_precios").select(COLS_PRECIO).order("fecha", { ascending: false }).range(desde, desde + 999);
    const lote = (chequear(r) ?? []).map(normPrecio);
    filas.push(...lote);
    if (lote.length < 1000) break;
  }
  return filas;
}

export async function todasLasConsultas(desde?: string | null, hasta?: string | null) {
  const s = db();
  let q = s.from("compras_consultas").select(COLS_CONSULTA).order("fecha", { ascending: false }).limit(20000);
  if (desde && hasta) q = q.gte("fecha", desde).lt("fecha", hasta);
  return (chequear(await q) ?? []).map(normConsulta);
}

export async function catalogoParaDictado(limite = 400) {
  const s = db();
  const r = await s.from("compras_productos").select(COLS_PRODUCTO).order("veces_pedido", { ascending: false }).limit(limite);
  return (chequear(r) ?? []).map(normProducto);
}

export async function productosYProveedores() {
  const s = db();
  const [p, v] = await Promise.all([
    s.from("compras_productos").select("id,nombre,marca,presentacion"),
    s.from("compras_proveedores").select("id,nombre"),
  ]);
  return {
    productos: chequear(p) as { id: string; nombre: string; marca: string | null; presentacion: string | null }[],
    proveedores: chequear(v) as { id: string; nombre: string }[],
  };
}
