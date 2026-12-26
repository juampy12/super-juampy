// Fase 4.1 — Venta en proceso de confirmación.
//
// Antes de mandar una venta al servidor se guarda acá (carrito, pago y clave
// de idempotencia). Si la página se recarga, se cierra o se corta la conexión
// mientras dice «Confirmando…», al volver se sabe que hay una venta con
// resultado desconocido: se consulta al servidor con la MISMA clave y se
// reintenta o se pasa a la cola offline con esa misma clave. Nunca se genera
// otra clave para esa venta, así que no se puede duplicar.
// Se borra solo cuando la venta quedó registrada, quedó guardada en la cola
// offline, o el servidor la rechazó de forma definitiva.

export type PendingConfirm = {
  key: string;
  startedAt: number;
  payload: {
    items: unknown[];
    total: number;
    payment: unknown;
    store_id: string;
    register_id: string | null;
  };
};

const KEY = "pos_pending_confirm_v1";

export function getPendingConfirm(): PendingConfirm | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as PendingConfirm;
    return v && typeof v.key === "string" && v.payload ? v : null;
  } catch {
    return null;
  }
}

/** Devuelve false si el navegador no pudo guardarla (no se debe confirmar así). */
export function setPendingConfirm(p: PendingConfirm): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
    return true;
  } catch {
    return false;
  }
}

export function clearPendingConfirm(key?: string) {
  try {
    const cur = getPendingConfirm();
    if (!key || !cur || cur.key === key) localStorage.removeItem(KEY);
  } catch {
    // nada
  }
}
