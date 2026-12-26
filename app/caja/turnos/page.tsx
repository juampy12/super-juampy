"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { getPosEmployee } from "@/lib/posSession";
import { STORES as ALL_STORES } from "@/lib/stores";
import RiskThresholds from "./RiskThresholds";

// Fase 2.2 — Revisión de turnos de caja (supervisor): diferencias, conciliación
// electrónica, cierre administrativo de turnos abiertos y auditoría.

type Lote = { system: number; declared: number | null; diff: number | null };
type Movement = { id: string; kind: string; amount: number; reason: string; created_at: string; employee_name: string | null; authorized_by_name: string | null };
type Shift = {
  id: string;
  status: string | null;
  business_date: string | null;
  register_name: string | null;
  opened_at: string;
  closed_at: string | null;
  opened_by_name: string | null;
  closed_by_name: string | null;
  reviewed_by_name: string | null;
  reconciled_by_name: string | null;
  is_relevo: boolean;
  opening_cash: number;
  cash_sales_net: number;
  cash_in: number;
  cash_out: number;
  expected_cash: number | null;
  counted_cash: number | null;
  cash_diff: number | null;
  diff_kind: string;
  handover_diff: number | null;
  sales_count: number;
  debit: Lote;
  credit: Lote;
  mp: Lote;
  review_status: string | null;
  close_kind: string | null;
  close_note: string | null;
  review_note: string | null;
  reviewed_at: string | null;
  movements: Movement[];
};
type Event = { id: number; event: string; employee_name: string | null; data: Record<string, unknown>; created_at: string };

const STORES = ALL_STORES.map((s) => ({ id: s.id, name: s.short }));
const EVENT_LABEL: Record<string, string> = {
  apertura: "Apertura",
  relevo: "Apertura por relevo",
  retiro: "Retiro",
  ingreso: "Ingreso",
  cierre: "Cierre con conteo",
  cierre_administrativo: "Cierre administrativo (sin conteo)",
  cierre_heredado: "Cierre de turno heredado",
  revision: "Revisión del supervisor",
};

function money(n: number | null | undefined) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return "—";
  const v = Number(n);
  const txt = `$${Math.abs(v).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return v <= -0.005 ? `−${txt}` : txt;
}
function dt(ts: string | null | undefined) {
  if (!ts) return "—";
  return new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts));
}
function isoToday(offsetDays = 0) {
  const d = new Date(Date.now() - 3 * 3600 * 1000 + offsetDays * 86400000);
  return d.toISOString().slice(0, 10);
}

function statusChip(s: Shift) {
  if (s.status === "open") return { text: "ABIERTO", cls: "bg-blue-100 text-blue-800" };
  if (s.diff_kind === "sin_conteo") return { text: "SIN CONTEO", cls: "bg-orange-100 text-orange-800" };
  if (s.diff_kind === "faltante") return { text: `FALTANTE ${money(Math.abs(s.cash_diff ?? 0))}`, cls: "bg-red-100 text-red-800" };
  if (s.diff_kind === "sobrante") return { text: `SOBRANTE ${money(s.cash_diff)}`, cls: "bg-amber-100 text-amber-800" };
  return { text: "CUADRA", cls: "bg-emerald-100 text-emerald-800" };
}

export default function TurnosPage() {
  const [from, setFrom] = useState(isoToday(-7));
  const [to, setTo] = useState(isoToday(0));
  const [storeId, setStoreId] = useState("");
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [loading, setLoading] = useState(false);
  const [openId, setOpenId] = useState("");
  const [events, setEvents] = useState<Record<string, Event[]>>({});
  const [reviewNote, setReviewNote] = useState("");
  const [lote, setLote] = useState({ debit: "", credit: "", mp: "" });
  const [forceReason, setForceReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [onlyPending, setOnlyPending] = useState(false);

  useEffect(() => {
    const emp = getPosEmployee();
    if (!emp || emp.role !== "supervisor") window.location.href = "/caja";
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ view: "list", date_from: from, date_to: to });
      if (storeId) q.set("store_id", storeId);
      const res = await fetch(`/api/cash-shifts?${q}`, { cache: "no-store" });
      const j = (await res.json()) as { error?: string; shifts?: Shift[] };
      if (!res.ok) throw new Error(j?.error ?? "Error");
      setShifts(j.shifts ?? []);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [from, to, storeId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggle(id: string) {
    if (openId === id) return setOpenId("");
    setOpenId(id);
    setReviewNote("");
    setLote({ debit: "", credit: "", mp: "" });
    setForceReason("");
    if (!events[id]) {
      const res = await fetch(`/api/cash-shifts?view=events&shift_id=${id}`, { cache: "no-store" });
      const j = (await res.json().catch(() => ({}))) as { events?: Event[] };
      setEvents((p) => ({ ...p, [id]: j.events ?? [] }));
    }
  }

  async function post(body: Record<string, unknown>, ok: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/cash-shifts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(j?.error ?? "Error");
      toast.success(ok);
      setEvents((p) => {
        const next = { ...p };
        delete next[String(body.shift_id)];
        return next;
      });
      setOpenId("");
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const stats = useMemo(() => ({
    total: shifts.length,
    open: shifts.filter((s) => s.status === "open").length,
    pending: shifts.filter((s) => s.review_status === "pendiente").length,
    noCount: shifts.filter((s) => s.status === "closed" && s.diff_kind === "sin_conteo").length,
    unreconciled: shifts.filter((s) => s.status === "closed" && [s.debit, s.credit, s.mp].some((l) => l.system !== 0 && l.declared === null)).length,
  }), [shifts]);

  const visible = onlyPending ? shifts.filter((s) => s.status === "open" || s.review_status === "pendiente") : shifts;

  return (
    <main className="space-y-4 p-3 sm:p-4">
      <header className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Turnos de caja</h1>
          <p className="text-sm text-neutral-500">Apertura, retiros, conteo y diferencias de cada turno. Revisá y dejá constancia.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-neutral-500">Desde<input type="date" className="block rounded-xl border px-3 py-2 text-sm" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="text-xs text-neutral-500">Hasta<input type="date" className="block rounded-xl border px-3 py-2 text-sm" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <label className="text-xs text-neutral-500">Sucursal
            <select className="block rounded-xl border px-3 py-2 text-sm" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              <option value="">Todas</option>
              {STORES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <button type="button" onClick={() => void load()} className="rounded-xl bg-black px-4 py-2 text-sm font-semibold text-white">{loading ? "Cargando…" : "Actualizar"}</button>
          <Link href="/caja" className="rounded-xl border px-4 py-2 text-sm">Ir a Caja</Link>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {[
          ["Turnos", stats.total],
          ["Abiertos", stats.open],
          ["Por revisar", stats.pending],
          ["Sin conteo", stats.noCount],
          ["Sin conciliar", stats.unreconciled],
        ].map(([l, v]) => (
          <div key={String(l)} className="rounded-2xl border bg-white p-3">
            <div className="text-xs uppercase tracking-wide text-neutral-500">{l}</div>
            <div className="text-2xl font-semibold">{v}</div>
          </div>
        ))}
      </div>

      <RiskThresholds />

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={onlyPending} onChange={(e) => setOnlyPending(e.target.checked)} /> Solo abiertos o por revisar
      </label>

      <div className="space-y-2">
        {visible.length === 0 && !loading && <div className="rounded-2xl border bg-white p-4 text-sm text-neutral-500">No hay turnos en el rango.</div>}
        {visible.map((s) => {
          const chip = statusChip(s);
          const isOpen = openId === s.id;
          const unreconciled = [s.debit, s.credit, s.mp].some((l) => l.system !== 0 && l.declared === null);
          return (
            <article key={s.id} className="rounded-2xl border bg-white shadow-sm" data-testid="shift-row">
              <button type="button" onClick={() => void toggle(s.id)} className="flex w-full flex-wrap items-center justify-between gap-2 p-4 text-left">
                <div>
                  <div className="text-xs text-neutral-500">{s.business_date} · {s.register_name ?? "Caja"}{s.is_relevo ? " · relevo" : ""}</div>
                  <div className="font-medium">{s.opened_by_name ?? "—"} · {dt(s.opened_at)} → {s.closed_at ? dt(s.closed_at) : "abierto"}</div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded-full px-2 py-1 text-xs font-semibold ${chip.cls}`}>{chip.text}</span>
                  {unreconciled && s.status === "closed" && <span className="rounded-full bg-purple-100 px-2 py-1 text-xs font-semibold text-purple-800">SIN CONCILIAR</span>}
                  {s.review_status === "pendiente" && <span className="rounded-full bg-blue-100 px-2 py-1 text-xs font-semibold text-blue-800">POR REVISAR</span>}
                  {s.review_status === "revisado" && <span className="rounded-full bg-neutral-100 px-2 py-1 text-xs font-semibold text-neutral-700">REVISADO</span>}
                </div>
              </button>
              {isOpen && (
                <div className="space-y-4 border-t bg-neutral-50 p-4 text-sm">
                  <div className="grid gap-4 md:grid-cols-2">
                    <table className="w-full">
                      <tbody className="divide-y">
                        <tr><td className="py-1 text-neutral-600">Fondo inicial{s.is_relevo ? " (recibido)" : ""}</td><td className="py-1 text-right">{money(s.opening_cash)}</td></tr>
                        <tr><td className="py-1 text-neutral-600">+ Ventas efectivo neto · {s.sales_count} tickets</td><td className="py-1 text-right">{s.status === "open" ? "—" : money(s.cash_sales_net)}</td></tr>
                        <tr><td className="py-1 text-neutral-600">+ Ingresos</td><td className="py-1 text-right">{money(s.cash_in)}</td></tr>
                        <tr><td className="py-1 text-neutral-600">− Retiros</td><td className="py-1 text-right">{money(s.cash_out)}</td></tr>
                        <tr className="font-semibold"><td className="py-1">= Esperado</td><td className="py-1 text-right">{money(s.expected_cash)}</td></tr>
                        <tr className="font-semibold"><td className="py-1">Contado</td><td className="py-1 text-right">{money(s.counted_cash)}</td></tr>
                        <tr className="font-bold"><td className="py-1">Diferencia</td><td className="py-1 text-right">{money(s.cash_diff)}</td></tr>
                        {s.handover_diff !== null && <tr><td className="py-1 text-neutral-600">Diferencia en el traspaso</td><td className="py-1 text-right">{money(s.handover_diff)}</td></tr>}
                      </tbody>
                    </table>
                    <table className="w-full">
                      <thead><tr className="text-left text-xs text-neutral-500"><th>Medio</th><th className="text-right">Sistema</th><th className="text-right">Lote</th><th className="text-right">Dif.</th></tr></thead>
                      <tbody className="divide-y">
                        {([["Débito", s.debit], ["Crédito", s.credit], ["Mercado Pago", s.mp]] as [string, Lote][]).map(([l, v]) => (
                          <tr key={l}><td className="py-1">{l}</td><td className="py-1 text-right">{money(v.system)}</td><td className="py-1 text-right">{v.declared === null ? <span className="text-purple-700">sin conciliar</span> : money(v.declared)}</td><td className="py-1 text-right">{v.diff === null ? "—" : money(v.diff)}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="text-xs text-neutral-600">
                    Cerró: {s.closed_by_name ?? "—"}{s.close_note ? ` · Nota: ${s.close_note}` : ""}
                    {s.reconciled_by_name ? ` · Lote informado por ${s.reconciled_by_name}` : ""}
                    {s.review_status === "revisado" ? ` · Revisó ${s.reviewed_by_name ?? "—"} (${dt(s.reviewed_at)}): ${s.review_note ?? ""}` : ""}
                  </div>

                  {s.movements.length > 0 && (
                    <div>
                      <div className="mb-1 text-xs font-semibold uppercase text-neutral-500">Retiros e ingresos</div>
                      <ul className="divide-y rounded-xl border bg-white">
                        {s.movements.map((m) => (
                          <li key={m.id} className="flex justify-between px-3 py-2">
                            <span>{m.kind === "retiro" ? "Retiro" : "Ingreso"} · {m.reason} <span className="text-xs text-neutral-500">({dt(m.created_at)} · {m.employee_name ?? "—"}{m.authorized_by_name ? ` · autorizó ${m.authorized_by_name}` : ""})</span></span>
                            <b>{m.kind === "retiro" ? "−" : "+"}{money(m.amount)}</b>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {s.status === "open" ? (
                    <div className="space-y-2 rounded-xl border border-orange-200 bg-orange-50 p-3">
                      <div className="font-medium text-orange-900">Cerrar sin conteo (administrativo)</div>
                      <p className="text-xs text-orange-900">Usalo solo si el cajero no puede cerrar (por ejemplo, se olvidó). El día queda como SIN CONTEO.</p>
                      <input className="w-full rounded-xl border px-3 py-2" placeholder="Motivo" value={forceReason} onChange={(e) => setForceReason(e.target.value)} />
                      <button type="button" disabled={busy || forceReason.trim().length < 3} onClick={() => void post({ action: "force_close", shift_id: s.id, reason: forceReason }, "Turno cerrado sin conteo")}
                        className="rounded-xl bg-orange-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Cerrar sin conteo</button>
                    </div>
                  ) : (
                    <div className="space-y-3 rounded-xl border bg-white p-3" data-testid="review-form">
                      <div className="font-medium">{s.review_status === "revisado" ? "Agregar otra revisión" : "Revisar turno"}</div>
                      {unreconciled && (
                        <div className="grid gap-2 sm:grid-cols-3">
                          {(["debit", "credit", "mp"] as const).map((k) => (s[k].declared === null && s[k].system !== 0) && (
                            <label key={k} className="text-xs text-neutral-600">Lote {k === "debit" ? "débito" : k === "credit" ? "crédito" : "Mercado Pago"}
                              <input inputMode="decimal" className="mt-1 block w-full rounded-xl border px-3 py-2 text-sm" value={lote[k]} onChange={(e) => setLote({ ...lote, [k]: e.target.value })} placeholder={`asentado ${money(s[k].system)}`} />
                            </label>
                          ))}
                        </div>
                      )}
                      <input className="w-full rounded-xl border px-3 py-2" placeholder="Nota de revisión (qué se verificó, explicación de la diferencia)" value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} />
                      <button type="button" disabled={busy || reviewNote.trim().length < 3}
                        onClick={() => void post({ action: "review", shift_id: s.id, note: reviewNote, declared_debit: lote.debit || null, declared_credit: lote.credit || null, declared_mp: lote.mp || null }, "Revisión registrada")}
                        className="rounded-xl bg-black px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Marcar como revisado</button>
                    </div>
                  )}

                  <details>
                    <summary className="cursor-pointer text-xs font-semibold uppercase text-neutral-500">Auditoría ({events[s.id]?.length ?? 0})</summary>
                    <ul className="mt-2 space-y-1 text-xs">
                      {(events[s.id] ?? []).map((e) => (
                        <li key={e.id} className="rounded-lg bg-white p-2">
                          <b>{EVENT_LABEL[e.event] ?? e.event}</b> · {dt(e.created_at)} · {e.employee_name ?? "—"}
                          <div className="break-all text-neutral-500">{Object.entries(e.data ?? {}).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v)}`).join(" · ")}</div>
                        </li>
                      ))}
                    </ul>
                  </details>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </main>
  );
}
