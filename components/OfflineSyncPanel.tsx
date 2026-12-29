"use client";

import { useEffect, useState } from "react";
import { formatARS } from "@/lib/format";
import { getFailedQueue, getQueue, getSyncedLog, type FailedSale, type QueuedSale, type SyncedSale } from "@/lib/offlineQueue";

// Fase 4 — Estado de las ventas guardadas en esta caja: pendientes de enviar,
// ya sincronizadas (últimas 30) y con error. Solo lectura: reintentar o
// descartar una venta con error se sigue haciendo en "Ventas con error".

const REASON: Record<string, string> = {
  turno_cerrado: "turno ya cerrado",
  dia_cerrado: "día ya cerrado",
  hora_fuera_de_rango: "hora no creíble",
  precio_distinto: "precio cambió",
  precio_no_verificado: "precio no verificado",
  sin_hora_de_cobro: "llegó sin la hora de cobro (versión anterior de la app)",
  total_distinto: "total distinto",
  pago_incompleto: "pago menor al total",
  producto_inactivo: "producto desactivado",
};

const money = (n: number) => formatARS(n);
const when = (ms: number) =>
  new Date(ms).toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

export default function OfflineSyncPanel({ refreshKey, onClose, onOpenFailed }: { refreshKey: number; onClose: () => void; onOpenFailed: () => void }) {
  const [pending, setPending] = useState<QueuedSale[]>([]);
  const [synced, setSynced] = useState<SyncedSale[]>([]);
  const [failed, setFailed] = useState<FailedSale[]>([]);

  useEffect(() => {
    const load = () => {
      setPending(getQueue());
      setSynced(getSyncedLog());
      setFailed(getFailedQueue());
    };
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [refreshKey]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" data-testid="offline-panel">
      <div className="max-h-[85vh] w-full max-w-[640px] overflow-y-auto rounded-lg border bg-white p-5 shadow-2xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-semibold">Ventas guardadas en esta caja</h2>
          <button onClick={onClose} className="rounded-lg border px-3 py-1 text-sm">Cerrar</button>
        </div>

        <h3 className="mb-1 text-sm font-semibold text-[#5B3FA0]">Pendientes de enviar ({pending.length})</h3>
        {pending.length === 0 ? (
          <p className="mb-4 text-sm text-neutral-500">No hay ventas esperando conexión.</p>
        ) : (
          <ul className="mb-4 divide-y rounded-lg border text-sm" data-testid="offline-pending">
            {pending.map((s) => (
              <li key={s.id} className="flex items-center justify-between px-3 py-2">
                <span>Cobrada {when(s.queuedAt)}</span>
                <span className="font-medium">{money(s.payload.total)}</span>
                <span className={(s.serverErrors ?? 0) > 0 ? "text-xs font-medium text-red-700" : "text-xs text-neutral-500"} data-testid="offline-pending-state">
                  {(s.serverErrors ?? 0) > 0 ? `el sistema respondió con error (${s.serverErrors}); se reintenta` : s.attempts > 0 ? `${s.attempts} rechazo(s)` : "esperando conexión"}
                </span>
              </li>
            ))}
          </ul>
        )}

        <h3 className="mb-1 text-sm font-semibold text-[#9F1239]">Con error ({failed.length})</h3>
        {failed.length === 0 ? (
          <p className="mb-4 text-sm text-neutral-500">Ninguna.</p>
        ) : (
          <div className="mb-4">
            <ul className="divide-y rounded-lg border text-sm" data-testid="offline-failed">
              {failed.map((s) => (
                <li key={s.id} className="px-3 py-2">
                  <div className="flex justify-between"><span>Cobrada {when(s.queuedAt)}</span><span className="font-medium">{money(s.payload.total)}</span></div>
                  <div className="text-xs text-red-700">{s.lastError}</div>
                </li>
              ))}
            </ul>
            <button onClick={onOpenFailed} className="mt-2 rounded-lg border border-red-300 bg-red-50 px-3 py-1 text-sm text-red-700">
              Revisar ventas con error
            </button>
          </div>
        )}

        <h3 className="mb-1 text-sm font-semibold text-[#1E7D3A]">Enviadas recientemente ({synced.length})</h3>
        {synced.length === 0 ? (
          <p className="text-sm text-neutral-500">Todavía no se sincronizó ninguna venta offline en esta caja.</p>
        ) : (
          <ul className="divide-y rounded-lg border text-sm" data-testid="offline-synced">
            {synced.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-2 px-3 py-2">
                <span>Cobrada {when(s.queuedAt)} · enviada {when(s.syncedAt)}</span>
                <span className="font-medium">{money(s.total)}</span>
                {s.review ? (
                  <span className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-800" title="Un supervisor la tiene que conciliar en Auditoría">
                    a conciliar: {s.reasons.map((r) => REASON[r] ?? r).join(", ")}
                  </span>
                ) : (
                  <span className="text-xs text-emerald-700">registrada</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
