"use client";

import { useCallback, useEffect, useState } from "react";
import { STORES } from "@/lib/stores";

// Fase 4 — Ventas offline que hay que conciliar (o ya conciliadas).
// Conciliar no cambia importes ni stock: deja constancia de qué se verificó.

type Sale = {
  id: string; received_at: string; declared_sold_at: string | null; counted_at: string;
  total: number; client_total: number | null; paid: number | null; method: string | null;
  store_id: string | null; voided: boolean; reasons: string[];
  reviewed_by: string | null; reviewed_at: string | null; note: string | null;
};

export const REASON_LABEL: Record<string, string> = {
  turno_cerrado: "Se cobró en un turno que ya estaba cerrado (se cuenta a la hora en que llegó hasta que un supervisor decida)",
  dia_cerrado: "Se cobró en un día que ya tenía cierre",
  hora_fuera_de_rango: "Hora de cobro no creíble (más de 7 días o en el futuro)",
  precio_distinto: "El precio cambió mientras la caja estaba sin conexión",
  total_distinto: "El total de la caja no coincide con el del servidor",
  pago_incompleto: "Lo cobrado no cubre el total del servidor",
  producto_inactivo: "Incluye un producto desactivado",
};

const money = (n: number | null) => (n === null ? "—" : `$${n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const dt = (ts: string | null) =>
  ts ? new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts)) : "—";
const storeName = (id: string | null) => STORES.find((s) => s.id === id)?.name ?? "—";

export default function OfflineSales() {
  const [status, setStatus] = useState<"pendiente" | "conciliada">("pendiente");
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
    const note = window.prompt("¿Qué verificaste? (ej.: «la plata está en la caja, el precio viejo era el correcto»)");
    if (note === null) return;
    // Venta que el sistema dejó fuera de su turno porque ya estaba cerrado: el
    // supervisor decide si se cuenta en el turno en que se cobró.
    const assign = s.reasons.includes("turno_cerrado")
      ? window.confirm(
          "Esta venta se cobró en un turno que ya estaba cerrado y hoy se cuenta a la hora en que llegó.\n\n" +
            "¿La asignás al turno en que se cobró? (Aceptar = sí, Cancelar = dejarla donde está)",
        )
      : false;
    setBusy(s.id);
    try {
      const r = await fetch("/api/sales/offline-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sale_id: s.id, note, assign_to_shift: assign }),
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
    <section className="rounded-xl border bg-white p-4" data-testid="offline-sales">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Ventas offline a conciliar</h2>
        <div className="flex gap-1 text-sm">
          {(["pendiente", "conciliada"] as const).map((k) => (
            <button key={k} onClick={() => { if (k !== status) { setRows(null); setStatus(k); } }}
              className={`rounded-lg border px-3 py-1 ${status === k ? "bg-neutral-900 text-white" : "bg-white"}`}>
              {k === "pendiente" ? "Pendientes" : "Conciliadas"}
            </button>
          ))}
        </div>
      </div>
      <p className="mb-2 text-xs text-neutral-500">
        Ventas cobradas sin conexión que el sistema registró pero que necesitan una revisión: nunca se descartan ni se corrigen solas.
      </p>
      {error && <p className="text-sm text-red-700">{error}</p>}
      {!rows && !error && <p className="text-sm text-neutral-500">Cargando…</p>}
      {rows && rows.length === 0 && (
        <p className="text-sm text-neutral-500">{status === "pendiente" ? "No hay ventas offline pendientes de conciliar." : "Todavía no hay ventas conciliadas."}</p>
      )}
      {rows && rows.length > 0 && (
        <div className="max-h-[28rem] overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 border-b bg-white text-left text-xs text-neutral-500 [&_th]:px-2 [&_th]:py-1.5">
              <tr>
                <th>Cobrada (caja)</th><th>Recibida</th><th>Sucursal</th>
                <th className="text-right">Total servidor</th><th className="text-right">Total caja</th><th className="text-right">Cobrado</th>
                <th>Motivo</th><th>{status === "pendiente" ? "" : "Conciliación"}</th>
              </tr>
            </thead>
            <tbody className="divide-y [&_td]:px-2 [&_td]:py-1.5 [&_td]:align-top">
              {rows.map((s) => (
                <tr key={s.id} data-testid="offline-sale-row">
                  <td className="whitespace-nowrap">{dt(s.declared_sold_at)}</td>
                  <td className="whitespace-nowrap">{dt(s.received_at)}</td>
                  <td>{storeName(s.store_id)}{s.voided && <span className="ml-1 text-xs text-red-700">(anulada)</span>}</td>
                  <td className="whitespace-nowrap text-right">{money(s.total)}</td>
                  <td className="whitespace-nowrap text-right">{money(s.client_total)}</td>
                  <td className="whitespace-nowrap text-right">{money(s.paid)}</td>
                  <td className="min-w-[14rem]">
                    <ul className="list-disc pl-4 text-xs">
                      {s.reasons.map((r) => <li key={r}>{REASON_LABEL[r] ?? r}</li>)}
                    </ul>
                  </td>
                  <td className="min-w-[10rem]">
                    {status === "pendiente" ? (
                      <button disabled={busy === s.id} onClick={() => void reconcile(s)}
                        className="rounded-lg border border-emerald-600 px-3 py-1 text-emerald-700 hover:bg-emerald-50 disabled:opacity-50">
                        Conciliar
                      </button>
                    ) : (
                      <div className="text-xs">
                        <div>{s.reviewed_by ?? "—"} · {dt(s.reviewed_at)}</div>
                        <div className="text-neutral-600">{s.note}</div>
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
