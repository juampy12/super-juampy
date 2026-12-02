"use client";
// Para qué sucursal se está trabajando. Se pregunta CADA VEZ que se entra a la app (no queda fija en el celular):
// vale mientras la app está abierta, y se vuelve a preguntar si se reabre o si estuvo un rato sin usarse.
import { useSyncExternalStore } from "react";
import { esSucursal, type VistaSucursal } from "../sucursales";

const K = "sjc:sucursal-sesion";
const oyentes = new Set<() => void>();
let actual: VistaSucursal | null = null;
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
    const g = JSON.parse(sessionStorage.getItem(K) ?? "null") as { v: string; t: number } | null;
    if (g && (esSucursal(g.v) || g.v === "ambas") && Date.now() - g.t < minutosParaPreguntar * 60_000) actual = g.v as VistaSucursal;
  } catch {}
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      ocultaDesde = Date.now();
      guardar();
    } else if (ocultaDesde && Date.now() - ocultaDesde > minutosParaPreguntar * 60_000 && actual) {
      actual = null;
      ocultaDesde = null;
      guardar();
      avisar();
    }
  });
}

function guardar() {
  try {
    if (actual) sessionStorage.setItem(K, JSON.stringify({ v: actual, t: Date.now() }));
    else sessionStorage.removeItem(K);
  } catch {}
}

/** El comprador puede estar horas en los mayoristas: se le pregunta de nuevo recién después de más tiempo. */
export function configurarRetorno(minutos: number) {
  minutosParaPreguntar = minutos;
}

export function elegirSucursal(v: VistaSucursal | null) {
  actual = v;
  guardar();
  avisar();
}

export function leerSucursal(): VistaSucursal | null {
  cargar();
  return actual;
}

export function useSucursal(): VistaSucursal | null {
  return useSyncExternalStore(
    (cb) => {
      oyentes.add(cb);
      return () => oyentes.delete(cb);
    },
    leerSucursal,
    () => null,
  );
}
