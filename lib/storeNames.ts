// Fase 5 — Nombres de sucursal tomados de la base (sin identificadores fijos).

export type StoreLite = { id: string; name: string };

/** "Super Juampy (Av. San Martín)" → "Av. San Martín"; otro nombre queda igual. */
export function shortStoreName(name: string | null | undefined): string {
  const n = (name ?? "").trim();
  const m = n.match(/^super\s+juampy\s*\((.+)\)\s*$/i);
  return m ? m[1].trim() : n;
}

/** Nombre corto por id, o el comienzo del id si la sucursal no está en la lista. */
export function storeLabel(stores: StoreLite[], id: string | null | undefined): string {
  if (!id) return "—";
  const s = stores.find((x) => x.id === id);
  return s ? shortStoreName(s.name) : id.slice(0, 8);
}
