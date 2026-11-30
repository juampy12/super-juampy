"use client";
// Estado del celular: copia local + cola de cambios pendientes (funciona sin internet)
// + sincronización con el servidor y aviso en tiempo real.

import { useSyncExternalStore } from "react";
import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";
import { calcularCompra, claveProducto, estadoTrasCompra, normalizarUnidad, uuid } from "../calculos";
import type { Estado, Item, Op, Precio, Rol } from "../tipos";

type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type NuevaOp = DistOmit<Op, "id" | "ts">;

export interface EstadoApp {
  base: Estado | null; // último estado del servidor
  datos: Estado | null; // base + cambios pendientes aplicados
  cola: Op[];
  online: boolean;
  sincronizando: boolean;
  sinSesion: boolean;
  cargado: boolean;
  ultimaSync: number | null;
  avisos: { id: string; texto: string; tipo: "ok" | "error" | "info" }[];
}

const K_BASE = "sjc:base:v1";
const K_COLA = "sjc:cola:v1";

let estado: EstadoApp = {
  base: null,
  datos: null,
  cola: [],
  online: true,
  sincronizando: false,
  sinSesion: false,
  cargado: false,
  ultimaSync: null,
  avisos: [],
};

const oyentes = new Set<() => void>();
function emitir() {
  for (const o of oyentes) o();
}
function set(parcial: Partial<EstadoApp>) {
  estado = { ...estado, ...parcial };
  if ("base" in parcial || "cola" in parcial) {
    estado.datos = estado.base ? estado.cola.reduce(aplicarLocal, estado.base) : null;
  }
  emitir();
}

export function useApp<T>(sel: (e: EstadoApp) => T): T {
  return useSyncExternalStore(
    (cb) => {
      oyentes.add(cb);
      return () => oyentes.delete(cb);
    },
    () => sel(estado),
    () => sel(estado),
  );
}
export const leer = () => estado;

// ---------- Avisos ----------

export function avisar(texto: string, tipo: "ok" | "error" | "info" = "info") {
  const id = uuid();
  set({ avisos: [...estado.avisos, { id, texto, tipo }] });
  setTimeout(() => set({ avisos: estado.avisos.filter((a) => a.id !== id) }), tipo === "error" ? 6000 : 3000);
}

// ---------- Persistencia ----------

function guardar() {
  try {
    if (estado.base) localStorage.setItem(K_BASE, JSON.stringify(estado.base));
    localStorage.setItem(K_COLA, JSON.stringify(estado.cola));
  } catch {
    /* almacenamiento lleno o bloqueado */
  }
}

function cargarLocal() {
  try {
    const b = localStorage.getItem(K_BASE);
    const c = localStorage.getItem(K_COLA);
    set({ base: b ? (JSON.parse(b) as Estado) : null, cola: c ? (JSON.parse(c) as Op[]) : [] });
  } catch {
    /* nada */
  }
}

// ---------- Aplicar cambios localmente (misma lógica que el servidor) ----------

function aplicarLocal(e: Estado, op: Op): Estado {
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
          agregado_por: d.agregado_por ?? e.rol,
          orden: d.orden ?? op.ts,
          created_at: ahora,
          updated_at: ahora,
          _local: true,
        };
        return { ...e, items: [...e.items, nuevo] };
      }
      const prev = e.items[i];
      const sig: Item = { ...prev, _local: true, updated_at: ahora };
      for (const k of ["nombre", "marca", "presentacion", "observaciones", "cantidad", "orden", "producto_id"] as const) {
        if (d[k] !== undefined) (sig as unknown as Record<string, unknown>)[k] = d[k];
      }
      if (d.unidad !== undefined) sig.unidad = normalizarUnidad(d.unidad);
      if (d.estado === "sin_stock") sig.estado = "sin_stock";
      else sig.estado = estadoTrasCompra(sig.cantidad, sig.cantidad_comprada);
      const items = [...e.items];
      items[i] = sig;
      return { ...e, items };
    }
    case "item.sumar": {
      const items = e.items.flatMap((x) => {
        if (x.id !== op.datos.id) return [x];
        const c = x.cantidad + op.datos.delta;
        if (c <= 0) return x.cantidad_comprada > 0 ? [{ ...x, cantidad: x.cantidad_comprada, estado: "comprado" as const, _local: true }] : [];
        return [{ ...x, cantidad: c, estado: x.estado === "sin_stock" ? x.estado : estadoTrasCompra(c, x.cantidad_comprada), _local: true }];
      });
      return { ...e, items };
    }
    case "item.borrar":
      return { ...e, items: e.items.filter((x) => x.id !== op.datos.id) };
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
      let jornada = e.jornada;
      if (!jornada) jornada = { id: "local-" + op.id, iniciada_at: ahora, finalizada_at: null, resumen: null };
      const item = d.item_id ? e.items.find((x) => x.id === d.item_id) : undefined;
      const calc = calcularCompra({
        cantidad: d.cantidad,
        unidad: d.unidad,
        unidades_por_bulto: d.unidades_por_bulto,
        precio_unidad_compra: d.precio_unidad_compra,
        descuento_pct: d.descuento_pct,
      });
      const producto_id =
        d.producto_id ??
        item?.producto_id ??
        e.productos.find((p) => claveProducto(p.nombre, p.marca, p.presentacion) === claveProducto(d.nombre, d.marca, d.presentacion))?.id ??
        "local:" + claveProducto(d.nombre, d.marca, d.presentacion);
      const registro: Precio = {
        id: d.id,
        producto_id,
        proveedor_id: d.proveedor_id,
        item_id: d.item_id,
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
      };
      const items = item
        ? e.items.map((x) => {
            if (x.id !== item.id) return x;
            const comprada = x.cantidad_comprada + d.cantidad;
            return { ...x, cantidad_comprada: comprada, estado: estadoTrasCompra(x.cantidad, comprada), _local: true };
          })
        : e.items;
      const productos =
        item && d.unidades_por_bulto
          ? e.productos.map((p) => (p.id === producto_id ? { ...p, unidades_por_bulto: d.unidades_por_bulto } : p))
          : e.productos;
      return { ...e, jornada, items, productos, precios: [registro, ...e.precios] };
    }
    case "precio.anular": {
      const r = e.precios.find((p) => p.id === op.datos.id);
      if (!r || r.anulado) return e;
      const items = e.items.map((x) => {
        if (x.id !== r.item_id) return x;
        const comprada = Math.max(x.cantidad_comprada - r.cantidad, 0);
        return { ...x, cantidad_comprada: comprada, estado: estadoTrasCompra(x.cantidad, comprada), _local: true };
      });
      return { ...e, items, precios: e.precios.map((p) => (p.id === r.id ? { ...p, anulado: true } : p)) };
    }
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
  }
}

// ---------- Red ----------

async function pedir(url: string, init?: RequestInit) {
  const r = await fetch(url, { ...init, credentials: "same-origin", cache: "no-store" });
  if (r.status === 401) {
    set({ sinSesion: true });
    throw new Error("sin-sesion");
  }
  return r;
}

let refrescando: Promise<void> | null = null;
export function refrescar(): Promise<void> {
  if (refrescando) return refrescando;
  refrescando = (async () => {
    try {
      const r = await pedir("/api/estado");
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error ?? "Error del servidor");
      const base = (await r.json()) as Estado;
      set({ base, online: true, sinSesion: false, cargado: true, ultimaSync: Date.now() });
      guardar();
      conectarRealtime(base);
    } catch (e) {
      if ((e as Error).message !== "sin-sesion") set({ online: false, cargado: true });
    } finally {
      refrescando = null;
    }
  })();
  return refrescando;
}

let enviando = false;
let reintento: ReturnType<typeof setTimeout> | null = null;

export async function sincronizar(): Promise<void> {
  if (enviando) return;
  if (estado.cola.length === 0) {
    await refrescar();
    return;
  }
  enviando = true;
  set({ sincronizando: true });
  try {
    const lote = estado.cola.slice(0, 40);
    const r = await pedir("/api/ops", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ops: lote }),
    });
    if (!r.ok) throw new Error("servidor");
    const { resultados } = (await r.json()) as { resultados: { id: string; ok: boolean; error?: string; descartar?: boolean }[] };
    const terminadas = new Set<string>();
    for (const res of resultados) {
      if (res.ok || res.descartar) terminadas.add(res.id);
      if (!res.ok && res.descartar) avisar("No se pudo guardar un cambio: " + (res.error ?? ""), "error");
    }
    // refrescar ANTES de sacar de la cola, para no "parpadear"
    const r2 = await pedir("/api/estado");
    if (r2.ok) {
      const base = (await r2.json()) as Estado;
      set({ base, cola: estado.cola.filter((o) => !terminadas.has(o.id)), online: true, ultimaSync: Date.now() });
      conectarRealtime(base);
    } else {
      set({ cola: estado.cola.filter((o) => !terminadas.has(o.id)) });
    }
    guardar();
    if (estado.cola.length > 0 && terminadas.size > 0) setTimeout(() => void sincronizar(), 50);
    else if (estado.cola.length > 0) programarReintento();
  } catch {
    set({ online: false });
    programarReintento();
  } finally {
    enviando = false;
    set({ sincronizando: false });
  }
}

function programarReintento() {
  if (reintento) clearTimeout(reintento);
  reintento = setTimeout(() => void sincronizar(), 8000);
}

export function encolar(nueva: NuevaOp): string {
  const op = { ...nueva, id: uuid(), ts: Date.now() } as Op;
  set({ cola: [...estado.cola, op] });
  guardar();
  void sincronizar();
  return op.id;
}

export function encolarVarias(nuevas: NuevaOp[]) {
  const ts = Date.now();
  const ops = nuevas.map((n, i) => ({ ...n, id: uuid(), ts: ts + i }) as Op);
  set({ cola: [...estado.cola, ...ops] });
  guardar();
  void sincronizar();
}

// ---------- Tiempo real ----------

let sb: SupabaseClient | null = null;
let canal: RealtimeChannel | null = null;
let topicActual = "";
let debounce: ReturnType<typeof setTimeout> | null = null;

function conectarRealtime(e: Estado) {
  if (!e.realtime || topicActual === e.realtime.topic) return;
  try {
    sb ??= createClient(e.realtime.url, e.realtime.key, { auth: { persistSession: false, autoRefreshToken: false } });
    if (canal) void sb.removeChannel(canal);
    topicActual = e.realtime.topic;
    canal = sb
      .channel(e.realtime.topic)
      .on("broadcast", { event: "cambio" }, () => {
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(() => void sincronizar(), 400);
      })
      .subscribe();
  } catch {
    /* sin tiempo real: queda el refresco periódico */
  }
}

// ---------- Arranque ----------

let iniciado = false;
export function iniciar(rolInicial?: Rol | null) {
  if (iniciado) return;
  iniciado = true;
  cargarLocal();
  if (rolInicial === undefined) {
    /* nada */
  }
  set({ online: navigator.onLine });
  void sincronizar();
  window.addEventListener("online", () => {
    set({ online: true });
    void sincronizar();
  });
  window.addEventListener("offline", () => set({ online: false }));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void sincronizar();
  });
  setInterval(() => {
    if (document.visibilityState === "visible") void sincronizar();
  }, 30000);
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
}

export function borrarDatosLocales() {
  try {
    localStorage.removeItem(K_BASE);
    localStorage.removeItem(K_COLA);
  } catch {}
}
