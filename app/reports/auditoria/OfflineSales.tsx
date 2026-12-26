"use client";
import { formatARS } from "@/lib/format";

import { useCallback, useEffect, useState } from "react";
import { useStores } from "@/app/_components/useStores";

// Fase 4 — Ventas offline que hay que conciliar (o ya conciliadas).
// Conciliar no cambia importes ni stock: deja constancia de qué se verificó.

type Sale = {
  id: string; received_at: string; declared_sold_at: string | null; counted_at: string;
  total: number; client_total: number | null; paid: number | null; method: string | null;
  reference_total: number | null; price_difference: number | null; pending_assignment: boolean; review: string | null;
  store_id: string | null; voided: boolean; reasons: string[];
  reviewed_by: string | null; reviewed_at: string | null; note: string | null;
};

export const REASON_LABEL: Record<string, string> = {
  turno_cerrado: "Se cobró en un turno que ya estaba cerrado: no cuenta en ningún turno hasta que elijas dónde va",
  dia_cerrado: "Se cobró en un día que ya tenía cierre: no cuenta en ningún día hasta que elijas dónde va",
  precio_no_verificado: "El precio que cobró la caja no coincide con ninguno que el producto haya tenido",
  sin_hora_de_cobro: "llegó sin la hora de cobro (versión anterior de la app)",
  hora_fuera_de_rango: "Hora de cobro no creíble (más de 7 días o en el futuro)",
  precio_distinto: "El precio cambió mientras la caja estaba sin conexión",
  total_distinto: "El total de la caja no coincide con el del servidor",
  pago_incompleto: "Lo cobrado no cubre el total del servidor",
  producto_inactivo: "Incluye un producto desactivado",
};

const money = (n: number | null) => (n === null ? "—" : formatARS(n));
const dt = (ts: string | null) =>
  ts ? new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts)) : "—";

const ASSIGN_LABEL: Record<string, string> = {
  turno_original: "Al turno en que se cobró",
  recepcion: "A la hora en que llegó",
  ajuste_dia_cerrado: "Ajuste del día ya cerrado (el cierre no se modifica)",
};

export default function OfflineSales() {
  const { stores } = useStores();
  const storeName = (id: string | null) => stores.find((s) => s.id === id)?.short ?? "—";
  const [status, setStatus] = useState<"pendiente" | "conciliada" | "diferencia_precio">("pendiente");
  const [assignBy, setAssignBy] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<Sale[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    setRows(null);
    setError(null);
    fetch(`/api/sales/offline-review?status=${status}`, { cache: "no-store" })
      .then(async (r) => {
        const j = (await r.json().catch(() => ({}))) as { sales?: Sale[]; error?: string };
        if (!r.ok) throw new Error(j.error ?? `Error ${r.status}`);
        setRows(j.sales ?? []);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Error"));
  }, [status]);
  useEffect(load, [load]);

  async function reconcile(s: Sale) {
    const assignment = s.pending_assignment ? assignBy[s.id] ?? "" : "";
    if (s.pending_assignment && !assignment) {
      alert("Elegí primero dónde va esta venta.");
      return;
    }
    const note = window.prompt("¿Qué verificaste? (ej.: «la plata está en la caja, el precio viejo era el correcto»)");
    if (note === null) return;
    setBusy(s.id);
    try {
      const r = await fetch("/api/sales/offline-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sale_id: s.id, note, ...(assignment ? { assignment } : {}) }),
      });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(j.error ?? `Error ${r.status}`);
      load();
    } catch (e) {
      alert(e instanceof Error ? e.message : "Error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="rounded-md border bg-white p-4" data-testid="offline-sales">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Ventas offline a conciliar</h2>
        <div className="flex gap-1 text-sm">
          {(["pendiente", "conciliada", "diferencia_precio"] as const).map((k) => (
            <button key={k} onClick={() => { if (k !== status) { setRows(null); setStatus(k); } }}
              className={`rounded-lg border px-3 py-1 ${status === k ? "bg-neutral-900 text-white" : "bg-white"}`}>
              {k === "pendiente" ? "Pendientes" : k === "conciliada" ? "Conciliadas" : "Diferencias de precio"}
            </button>
          ))}
        </div>
      </div>
      <p className="mb-2 text-xs text-[#5B6470]">
        Ventas cobradas sin conexión que el sistema registró pero que necesitan una revisión: nunca se descartan ni se corrigen solas.
        «Venta» es lo que se cobró; «Referencia hoy» es el mismo carrito a los precios vigentes al sincronizar.
      </p>
      {error && <p className="text-sm text-[#9F1239]">{error}</p>}
      {!rows && !error && <p className="text-sm text-[#5B6470]">Cargando…</p>}
      {rows && rows.length === 0 && (
        <p className="text-sm text-[#5B6470]">
          {status === "pendiente" ? "No hay ventas offline pendientes de conciliar." : status === "conciliada" ? "Todavía no hay ventas conciliadas." : "No hay ventas offline con diferencia de precio."}
        </p>
      )}
      {rows && rows.length > 0 && (
        <div className="max-h-[28rem] overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 border-b bg-white text-left text-xs text-[#5B6470] [&_th]:px-2 [&_th]:py-1.5">
              <tr>
                <th>Cobrada (caja)</th><th>Recibida</th><th>Sucursal</th>
                <th className="text-right">Venta</th><th className="text-right">Referencia hoy</th><th className="text-right">Diferencia</th><th className="text-right">Cobrado</th>
                <th>Motivo</th><th>{status === "conciliada" ? "Conciliación" : ""}</th>
              </tr>
            </thead>
            <tbody className="divide-y [&_td]:px-2 [&_td]:py-1.5 [&_td]:align-top">
              {rows.map((s) => (
                <tr key={s.id} data-testid="offline-sale-row">
                  <td className="whitespace-nowrap">{dt(s.declared_sold_at)}</td>
                  <td className="whitespace-nowrap">{dt(s.received_at)}</td>
                  <td>
                    {storeName(s.store_id)}
                    {s.voided && <span className="ml-1 text-xs text-[#9F1239]">(anulada)</span>}
                    {s.pending_assignment && <div className="mt-0.5 inline-block rounded bg-[#FFF1D6] px-1.5 text-xs text-[#8A5300]" data-testid="pending-assignment">Pendiente de asignación</div>}
                  </td>
                  <td className="whitespace-nowrap text-right font-medium">{money(s.total)}</td>
                  <td className="whitespace-nowrap text-right">{money(s.reference_total)}</td>
                  <td className="whitespace-nowrap text-right">{s.price_difference ? money(s.price_difference) : "—"}</td>
                  <td className="whitespace-nowrap text-right">{money(s.paid)}</td>
                  <td className="min-w-[14rem]">
                    <ul className="list-disc pl-4 text-xs">
                      {s.reasons.map((r) => <li key={r}>{REASON_LABEL[r] ?? r}</li>)}
                    </ul>
                  </td>
                  <td className="min-w-[10rem]">
                    {s.review === "pendiente" ? (
                      <div className="flex flex-col gap-1">
                        {s.pending_assignment && (
                          <select value={assignBy[s.id] ?? ""} onChange={(e) => setAssignBy((m) => ({ ...m, [s.id]: e.target.value }))}
                            className="rounded border px-1 py-0.5 text-xs" data-testid="assignment-select">
                            <option value="">¿Dónde va?</option>
                            {Object.entries(ASSIGN_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                          </select>
                        )}
                        <button disabled={busy === s.id} onClick={() => void reconcile(s)}
                          className="rounded-lg border border-emerald-600 px-3 py-1 text-[#1E7D3A] hover:bg-emerald-50 disabled:opacity-50">
                          Conciliar
                        </button>
                      </div>
                    ) : status === "diferencia_precio" ? (
                      <span className="text-xs text-[#5B6470]">{s.review === "conciliada" ? "conciliada" : "informativa"}</span>
                    ) : (
                      <div className="text-xs">
                        <div>{s.reviewed_by ?? "—"} · {dt(s.reviewed_at)}</div>
                        <div className="text-[#5B6470]">{s.note}</div>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
