"use client";
// Quién usa la app y para qué sucursal. Se pregunta CADA VEZ que se entra (no queda fijo en el celular):
// vale mientras la app está abierta, y se vuelve a preguntar si se reabre o si estuvo un rato sin usarse.
import { useSyncExternalStore } from "react";
import { buscarPersona, type Persona } from "../personas";
import { esSucursal, type VistaSucursal } from "../sucursales";

const K = "sjc:sucursal-sesion";
const oyentes = new Set<() => void>();
interface Sesion {
  persona: string | null;
  vista: VistaSucursal | null;
}
let actual: Sesion = { persona: null, vista: null };
let cargada = false;
/** Minutos en segundo plano tras los que se vuelve a preguntar. */
let minutosParaPreguntar = 20;
let ocultaDesde: number | null = null;

function avisar() {
  oyentes.forEach((o) => o());
}

function cargar() {
  if (cargada || typeof window === "undefined") return;
  cargada = true;
  // sobrevive a una recarga de la misma pestaña (ej. actualización de la app), no a cerrarla
  try {
    const g = JSON.parse(sessionStorage.getItem(K) ?? "null") as { v?: string | null; p?: string | null; t: number } | null;
    if (g && Date.now() - g.t < minutosParaPreguntar * 60_000) {
      actual = {
        persona: buscarPersona(g.p) ? (g.p as string) : null,
        vista: g.v && (esSucursal(g.v) || g.v === "ambas") ? (g.v as VistaSucursal) : null,
      };
    }
  } catch {}
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      ocultaDesde = Date.now();
      guardar();
    } else if (ocultaDesde && Date.now() - ocultaDesde > minutosParaPreguntar * 60_000 && (actual.vista || actual.persona)) {
      actual = { persona: null, vista: null };
      ocultaDesde = null;
      guardar();
      avisar();
    }
  });
}

function guardar() {
  try {
    if (actual.vista || actual.persona) sessionStorage.setItem(K, JSON.stringify({ v: actual.vista, p: actual.persona, t: Date.now() }));
    else sessionStorage.removeItem(K);
  } catch {}
}

function cambiar(s: Sesion) {
  actual = s;
  guardar();
  avisar();
}

/** El comprador puede estar horas en los mayoristas: se le pregunta de nuevo recién después de más tiempo. */
export function configurarRetorno(minutos: number) {
  minutosParaPreguntar = minutos;
}

export function elegirSucursal(v: VistaSucursal | null) {
  cargar();
  cambiar({ ...actual, vista: v });
}

/** Elegir quién es: si la persona tiene sucursal fija (Daya, Dani), entra directo a esa sucursal. */
export function elegirPersona(p: Persona | null) {
  cargar();
  cambiar({ persona: p?.id ?? null, vista: p?.sucursal ?? null });
}

export function leerSucursal(): VistaSucursal | null {
  cargar();
  return actual.vista;
}

export function leerPersona(): string | null {
  cargar();
  return actual.persona;
}

function suscribir(cb: () => void) {
  oyentes.add(cb);
  return () => {
    oyentes.delete(cb);
  };
}

export function useSucursal(): VistaSucursal | null {
  return useSyncExternalStore(suscribir, leerSucursal, () => null);
}

export function usePersona(): Persona | null {
  const id = useSyncExternalStore(suscribir, leerPersona, () => null);
  return buscarPersona(id);
}
