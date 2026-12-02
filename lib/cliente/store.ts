"use client";
// Estado del celular: copia local + cola de cambios pendientes (funciona sin internet)
// + sincronización con el servidor y aviso en tiempo real.

import { leerPersona } from "./sucursal";
import { useSyncExternalStore } from "react";
import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";
import { aplicarLocal, describirOp } from "../aplicar";
import { uuid } from "../calculos";
import type { Estado, Op } from "../tipos";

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
  /** Cambios que el servidor rechazó: quedan visibles hasta que se reintenten o se descarten. */
  errores: ErrorPendiente[];
}

export interface ErrorPendiente {
  op: Op;
  mensaje: string;
  descripcion: string;
  ts: number;
}

const K_BASE = "sjc:base:v1";
const K_COLA = "sjc:cola:v1";
const K_ERRORES = "sjc:errores:v1";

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
  errores: [],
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
    localStorage.setItem(K_ERRORES, JSON.stringify(estado.errores));
  } catch {
    /* almacenamiento lleno o bloqueado */
  }
}

function cargarLocal() {
  try {
    const b = localStorage.getItem(K_BASE);
    const c = localStorage.getItem(K_COLA);
    const er = localStorage.getItem(K_ERRORES);
    const base = b ? (JSON.parse(b) as Estado) : null;
    if (base && !base.consultas) base.consultas = [];
    set({ base, cola: c ? (JSON.parse(c) as Op[]) : [], errores: er ? (JSON.parse(er) as ErrorPendiente[]) : [] });
  } catch {
    /* nada */
  }
}

// ---------- Red ----------

async function pedir(url: string, init?: RequestInit) {
  const r = await fetch(url, { ...init, credentials: "same-origin", cache: "no-store" });
  if (r.status === 401) {
    // sesión vencida o cerrada: no dejar los precios a la vista; si hay cambios sin enviar se conservan
    if (estado.cola.length === 0) {
      try {
        localStorage.removeItem(K_BASE);
      } catch {}
      set({ sinSesion: true, base: null });
    } else set({ sinSesion: true });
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
    const nuevosErrores: ErrorPendiente[] = [];
    for (const res of resultados) {
      if (res.ok || res.descartar) terminadas.add(res.id);
      if (!res.ok && res.descartar) {
        const op = lote.find((o) => o.id === res.id);
        if (op) nuevosErrores.push({ op, mensaje: res.error ?? "Error", descripcion: describirOp(op, estado.datos), ts: Date.now() });
      }
    }
    if (nuevosErrores.length) set({ errores: [...estado.errores, ...nuevosErrores] });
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
  const op = { ...nueva, id: uuid(), ts: Date.now(), por: leerPersona() } as Op;
  set({ cola: [...estado.cola, op] });
  guardar();
  void sincronizar();
  return op.id;
}

export function encolarVarias(nuevas: NuevaOp[]) {
  const ts = Date.now();
  const por = leerPersona();
  const ops = nuevas.map((n, i) => ({ ...n, id: uuid(), ts: ts + i, por }) as Op);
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
export function iniciar() {
  if (iniciado) return;
  iniciado = true;
  cargarLocal();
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

/** Vuelve a mandar un cambio que había fallado (mismo id: el servidor no lo duplica). */
export function reintentarError(opId: string) {
  const e = estado.errores.find((x) => x.op.id === opId);
  if (!e) return;
  set({ errores: estado.errores.filter((x) => x.op.id !== opId), cola: [...estado.cola, e.op] });
  guardar();
  void sincronizar();
}

export function descartarError(opId: string) {
  set({ errores: estado.errores.filter((x) => x.op.id !== opId) });
  guardar();
}

/** Al salir: borra la copia local (precios, lista) de este celular. */
export function borrarDatosLocales() {
  try {
    localStorage.removeItem(K_BASE);
    localStorage.removeItem(K_COLA);
    localStorage.removeItem(K_ERRORES);
    localStorage.removeItem("sjc:proveedor-activo");
  } catch {}
}
