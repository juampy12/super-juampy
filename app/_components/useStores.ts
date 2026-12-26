"use client";
// Fase 5 — Sucursales activas leídas de la base (/api/stores), con caché en
// memoria para no repetir la consulta en cada pantalla.
import { useEffect, useState } from "react";
import { shortStoreName, type StoreLite } from "@/lib/storeNames";

export type StoreOption = StoreLite & { short: string };

let cache: StoreOption[] | null = null;
const LOCAL_KEY = "sj_stores_v1";

// Sin conexión: la última lista conocida.
function fromLocal(): StoreOption[] {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    const v = raw ? (JSON.parse(raw) as StoreOption[]) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
let inflight: Promise<StoreOption[]> | null = null;

async function load(): Promise<StoreOption[]> {
  if (cache) return cache;
  if (!inflight) {
    inflight = fetch("/api/stores", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { stores: [] }))
      .then((j: { stores?: StoreLite[] }) => {
        const list = (j.stores ?? []).map((s) => ({ ...s, short: shortStoreName(s.name) }));
        if (list.length === 0) return fromLocal();
        cache = list;
        try { localStorage.setItem(LOCAL_KEY, JSON.stringify(list)); } catch { /* sin almacenamiento */ }
        return list;
      })
      .catch(() => fromLocal())
      .finally(() => { inflight = null; });
  }
  return inflight;
}

export function useStores(): { stores: StoreOption[]; loading: boolean } {
  const [stores, setStores] = useState<StoreOption[]>(cache ?? []);
  const [loading, setLoading] = useState(cache === null);
  useEffect(() => {
    let alive = true;
    void load().then((s) => { if (alive) { setStores(s); setLoading(false); } });
    return () => { alive = false; };
  }, []);
  return { stores, loading };
}
