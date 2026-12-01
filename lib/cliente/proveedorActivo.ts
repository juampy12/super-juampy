"use client";
// Mayorista donde está comprando ahora el comprador. Queda fijo (en este celular) hasta que lo cambie
// o se finalice la jornada, y se usa por defecto al registrar compras y precios.
import { useSyncExternalStore } from "react";

const K = "sjc:proveedor-activo";
const oyentes = new Set<() => void>();

function leerId(): string | null {
  try {
    return localStorage.getItem(K);
  } catch {
    return null;
  }
}

export function setProveedorActivo(id: string | null) {
  try {
    if (id) localStorage.setItem(K, id);
    else localStorage.removeItem(K);
  } catch {}
  oyentes.forEach((o) => o());
}

export function useProveedorActivo(): string | null {
  return useSyncExternalStore(
    (cb) => {
      oyentes.add(cb);
      return () => oyentes.delete(cb);
    },
    leerId,
    () => null,
  );
}
