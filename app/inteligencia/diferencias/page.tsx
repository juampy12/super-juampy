"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { getPosEmployee } from "@/lib/posSession";
import { riskBadge, TONE_CLASSES } from "@/lib/cashShift";

type Store = { id: string; name: string };

type Row = {
  day: string;
  store_id: string;
  store_name: string | null;
  register_id: string;
  register_name: string | null;

  expected_cash: number;
  expected_debit: number;
  expected_credit: number;
  expected_mp: number;
  expected_cuenta_corriente: number;
  expected_mixto: number;

  declared_cash: number | null;
  declared_debit: number | null;
  declared_credit: number | null;
  declared_mp: number | null;
  declared_cuenta_corriente: number | null;
  declared_mixto: number | null;

  diff_cash: number | null;
  diff_debit: number | null;
  diff_credit: number | null;
  diff_mp: number | null;
  diff_cuenta_corriente: number | null;
  diff_mixto: number | null;

  diff_total: number | null;
  abs_diff_total: number | null;

  // pendiente | sin_conteo | sin_conciliar | bajo | medio | alto (ver riskBadge)
  risk_level: string;
  reasons: string[] | null;
};

function isoDate(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

function money(n: number | null | undefined) {
  if (n == null || Number.isNaN(Number(n))) return "—";
  return `$${Number(n).toFixed(2)}`;
}

// Fase 2.2: solo "bajo" es OK; sin conteo, sin conciliar o un nivel desconocido nunca.
function badge(level: string, absDiff?: number | null) {
  const b = riskBadge(level, absDiff);
  return { text: b.text, cls: TONE_CLASSES[b.tone] ?? TONE_CLASSES.orange, ok: b.ok };
}

// Fase 2.2: si las diferencias de distintos medios se compensan (total 0 pero
// suma de absolutos > 0), nunca se muestra "CUADRA".
function diffText(total: number | null, absTotal: number | null) {
  if (total == null) return "—";
  const abs = Number(absTotal ?? 0);
  if (Math.abs(total) < 0.01) return abs >= 0.01 ? `DIF. ${money(abs)} (se compensan)` : "CUADRA";
  return total < 0 ? `FALTA ${money(Math.abs(total))}` : `SOBRA ${money(total)}`;
}

// Sin comparación posible: no hay turnos cerrados con conteo.
const NO_COMPARISON = new Set(["pendiente", "sin_conteo"]);

export default function InteligenciaDiferenciasPage() {
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const [stores, setStores] = useState<Store[]>([]);
  const [storeId, setStoreId] = useState<string>("");

  const [dateFrom, setDateFrom] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return isoDate(d);
  });
  const [dateTo, setDateTo] = useState<string>(() => isoDate(new Date()));

  const [rows, setRows] = useState<Row[]>([]);
  const [openKey, setOpenKey] = useState<string>("");

  // 🔐 supervisor only
  useEffect(() => {
    const emp = getPosEmployee();
    if (!emp || emp.role !== "supervisor") {
      window.location.href = "/ventas";
      return;
    }
  }, []);

  useEffect(() => {
    fetch("/api/stores")
      .then((r) => r.json())
      .then((j) => setStores(j.stores ?? []))
      .catch(console.error);
  }, []);

  async function load() {
    setErr(null);
    setLoading(true);
    try {
      const res = await fetch("/api/intelligence/register-diff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date_from: dateFrom,
          date_to: dateTo,
          store_id: storeId || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? "Error");
      setRows(json?.rows ?? []);
    } catch (e: any) {
      setErr(e?.message ?? "Error");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stats = useMemo(() => {
    const pendiente = rows.filter((r) => NO_COMPARISON.has(r.risk_level)).length;
    const alto = rows.filter((r) => r.risk_level === "alto").length;
    const medio = rows.filter((r) => r.risk_level === "medio" || r.risk_level === "sin_conciliar").length;
    const ok = rows.filter((r) => badge(r.risk_level, r.abs_diff_total).ok).length;
    return { total: rows.length, pendiente, alto, medio, ok };
  }, [rows]);

  const sorted = useMemo(() => {
    // PENDIENTE primero, después ALTO/MEDIO por mayor abs diff
    return [...rows].sort((a, b) => {
      const rank = (x: Row) =>
        NO_COMPARISON.has(x.risk_level) ? 0 : x.risk_level === "alto" ? 1 : x.risk_level === "medio" ? 2 : x.risk_level === "bajo" ? 4 : 3;
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      const da = a.abs_diff_total ?? -1;
      const db = b.abs_diff_total ?? -1;
      return db - da;
    });
  }, [rows]);

  return (
    <div className="space-y-4 overflow-x-hidden p-3 sm:p-4">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-3">
          <h1 className="text-xl font-bold sm:text-2xl">Inteligencia · Diferencias de caja</h1>
          <p className="max-w-2xl text-sm text-neutral-600">
            Compara lo <b>esperado</b> (ventas, retiros e ingresos) con lo <b>contado</b> al cerrar cada turno, por día y caja.
            <br />
            <b>PENDIENTE</b>: caja sin abrir o turno sin cerrar. <b>SIN CONTEO</b>: turno cerrado sin contar el efectivo.
            <b> POR CONCILIAR</b>: falta el cierre de lote de tarjetas o Mercado Pago. Solo <b>OK</b> significa que se verificó.
          </p>
        </div>
      </div>

      <div className="grid gap-4 rounded-3xl border border-neutral-200 bg-white p-4 shadow-sm sm:grid-cols-[minmax(180px,220px)_minmax(180px,220px)_minmax(220px,260px)_minmax(180px,220px)] items-end">
        <div className="space-y-2">
          <div className="text-xs font-medium uppercase tracking-[0.15em] text-neutral-500">Desde</div>
          <input
            className="w-full rounded-2xl border border-neutral-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-black focus:ring-2 focus:ring-black/10"
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
          />
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium uppercase tracking-[0.15em] text-neutral-500">Hasta</div>
          <input
            className="w-full rounded-2xl border border-neutral-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-black focus:ring-2 focus:ring-black/10"
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
          />
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium uppercase tracking-[0.15em] text-neutral-500">Sucursal</div>
          <select
            className="w-full rounded-2xl border border-neutral-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-black focus:ring-2 focus:ring-black/10"
            value={storeId}
            onChange={(e) => setStoreId(e.target.value)}
          >
            <option value="">Todas</option>
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-end">
          <button
            onClick={load}
            className="w-full rounded-2xl bg-black px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-black/90 disabled:cursor-not-allowed disabled:opacity-60"
            disabled={loading}
          >
            {loading ? "Cargando..." : "Actualizar"}
          </button>
        </div>
      </div>

      {err && <div className="border border-red-300 bg-red-50 text-red-700 rounded p-3">{err}</div>}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className="rounded-3xl border border-neutral-200 bg-white px-4 py-4 shadow-sm">
          <div className="text-xs uppercase tracking-[0.18em] text-neutral-500">Total</div>
          <div className="mt-2 text-3xl font-semibold text-black">{stats.total}</div>
        </div>
        <div className="rounded-3xl border border-neutral-200 bg-white px-4 py-4 shadow-sm">
          <div className="text-xs uppercase tracking-[0.18em] text-neutral-500">SIN COMPARAR</div>
          <div className="mt-2 text-3xl font-semibold text-black">{stats.pendiente}</div>
        </div>
        <div className="rounded-3xl border border-neutral-200 bg-white px-4 py-4 shadow-sm">
          <div className="text-xs uppercase tracking-[0.18em] text-neutral-500">ALTO</div>
          <div className="mt-2 text-3xl font-semibold text-black">{stats.alto}</div>
        </div>
        <div className="rounded-3xl border border-neutral-200 bg-white px-4 py-4 shadow-sm">
          <div className="text-xs uppercase tracking-[0.18em] text-neutral-500">ATENCIÓN / CONCILIAR</div>
          <div className="mt-2 text-3xl font-semibold text-black">{stats.medio}</div>
        </div>
        <div className="rounded-3xl border border-neutral-200 bg-white px-4 py-4 shadow-sm">
          <div className="text-xs uppercase tracking-[0.18em] text-neutral-500">OK</div>
          <div className="mt-2 text-3xl font-semibold text-black">{stats.ok}</div>
        </div>
      </div>

      <div className="space-y-3 md:hidden">
        {sorted.length === 0 && !loading ? (
          <div className="rounded-2xl border bg-white p-4 text-sm opacity-70">Sin datos para el rango seleccionado.</div>
        ) : (
          sorted.map((r) => {
            const key = `${r.day}:${r.store_id}:${r.register_id}`;
            const isOpen = openKey === key;
            const b = badge(r.risk_level, r.abs_diff_total);
            const dt = r.diff_total;
            const dtText = diffText(dt, r.abs_diff_total);
            return (
              <article key={key} className="rounded-2xl border bg-white p-3 shadow-sm">
                <button type="button" className="w-full text-left" onClick={() => setOpenKey(isOpen ? "" : key)}>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-xs text-neutral-500">{r.day}</div>
                      <div className="mt-1 font-semibold">{r.store_name ?? r.store_id}</div>
                      <div className="text-sm text-neutral-600">{r.register_name ?? r.register_id}</div>
                    </div>
                    <div className="text-right">
                      <span className={`inline-flex rounded-full border px-2 py-1 text-xs font-semibold ${b.cls}`}>{b.text}</span>
                      <div className="mt-2 text-sm font-semibold">{dtText}</div>
                    </div>
                  </div>
                  <div className="mt-2 text-xs text-neutral-600">{r.reasons?.[0] ?? "—"}</div>
                  <div className="mt-2 text-xs text-neutral-500">{isOpen ? "▼ Ocultar detalle" : "▶ Ver detalle"}</div>
                </button>
                {isOpen && (
                  <div className="mt-3 rounded-xl bg-neutral-50 p-3 text-sm">
                    {NO_COMPARISON.has(r.risk_level) ? (
                      <div><b>{b.text}:</b> {r.reasons?.[0] ?? "no hay conteo de efectivo para comparar."}</div>
                    ) : (
                      <div className="grid gap-2">
                        {[
                          ["Efectivo", r.diff_cash, r.expected_cash, r.declared_cash],
                          ["Débito", r.diff_debit, r.expected_debit, r.declared_debit],
                          ["MP", r.diff_mp, r.expected_mp, r.declared_mp],
                          ["Crédito", r.diff_credit, r.expected_credit, r.declared_credit],
                          ["Cuenta corriente", r.diff_cuenta_corriente, r.expected_cuenta_corriente, r.declared_cuenta_corriente],
                          ["Mixto", r.diff_mixto, r.expected_mixto, r.declared_mixto],
                        ].map(([label, diff, expected, declared]) => (
                          <div key={String(label)} className="rounded-xl border bg-white p-2">
                            <div className="text-xs uppercase text-neutral-500">{label} (real − esperado)</div>
                            <div className="font-semibold">{money(diff as number | null)}</div>
                            <div className="text-xs opacity-70">Esperado: {money(expected as number | null)} · Real (contado o lote): {money(declared as number | null)}</div>
                          </div>
                        ))}
                        <div>
                          <div className="font-semibold">Motivos</div>
                          {r.reasons?.length ? <ul className="ml-5 list-disc space-y-1">{r.reasons.map((x, idx) => <li key={`${key}:reason:${idx}`}>{x}</li>)}</ul> : <div className="opacity-70">—</div>}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>

      <div className="hidden rounded-3xl border border-neutral-200 bg-white shadow-sm overflow-x-auto overflow-y-hidden md:block">
        <table className="min-w-[1200px] w-max text-sm divide-y divide-neutral-200">
          <thead className="sticky top-0 z-10 bg-gray-50 text-xs uppercase tracking-[0.12em] text-neutral-600">
            <tr>
              <th className="p-3 text-left">Día</th>
              <th className="p-3 text-left">Sucursal</th>
              <th className="p-3 text-left">Caja</th>
              <th className="p-3 text-left">Estado</th>
              <th className="p-3 text-right">Diferencia total</th>
              <th className="p-3 text-left">Motivo</th>
            </tr>
          </thead>

          <tbody>
            {sorted.map((r) => {
              const key = `${r.day}:${r.store_id}:${r.register_id}`;
              const isOpen = openKey === key;
              const b = badge(r.risk_level, r.abs_diff_total);

              const dt = r.diff_total;
              const dtText = diffText(dt, r.abs_diff_total);

              return (
                <Fragment key={key}>
                  <tr
                    className="cursor-pointer transition-colors duration-150 hover:bg-black/5"
                    onClick={() => setOpenKey(isOpen ? "" : key)}
                    title="Click para ver detalle por método"
                  >
                    <td className="p-3">{r.day}</td>
                    <td className="p-3">{r.store_name ?? r.store_id}</td>
                    <td className="p-3">{r.register_name ?? r.register_id}</td>
                    <td className="p-3">
                      <span className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${b.cls}`}>{b.text}</span>
                    </td>
                    <td className="p-3 text-right font-semibold">{dtText}</td>
                    <td className="p-3 text-neutral-700">{r.reasons?.[0] ?? "—"}</td>
                  </tr>

                  {isOpen && (
                    <tr>
                      <td colSpan={6} className="p-4 bg-neutral-50">
                        {NO_COMPARISON.has(r.risk_level) ? (
                          <div className="text-sm text-neutral-700">
                            <b>{b.text}:</b> {r.reasons?.[0] ?? "no hay conteo de efectivo para comparar."}{" "}
                            <a className="underline" href="/caja/turnos">Ver turnos de caja</a>
                          </div>
                        ) : (
                          <div className="grid gap-3 text-sm md:grid-cols-3">
                            <div className="rounded-3xl border border-neutral-200 bg-white p-3 shadow-sm">
                              <div className="text-xs uppercase tracking-[0.14em] text-neutral-500">Efectivo (real − esperado)</div>
                              <div className="mt-2 text-base font-semibold text-black">{money(r.diff_cash)}</div>
                              <div className="mt-2 text-xs text-neutral-500">
                                Esperado: {money(r.expected_cash)} · Real (contado o lote): {money(r.declared_cash)}
                              </div>
                            </div>

                            <div className="rounded-3xl border border-neutral-200 bg-white p-3 shadow-sm">
                              <div className="text-xs uppercase tracking-[0.14em] text-neutral-500">Débito (real − esperado)</div>
                              <div className="mt-2 text-base font-semibold text-black">{money(r.diff_debit)}</div>
                              <div className="mt-2 text-xs text-neutral-500">
                                Esperado: {money(r.expected_debit)} · Real (contado o lote): {money(r.declared_debit)}
                              </div>
                            </div>

                            <div className="rounded-3xl border border-neutral-200 bg-white p-3 shadow-sm">
                              <div className="text-xs uppercase tracking-[0.14em] text-neutral-500">MP (real − esperado)</div>
                              <div className="mt-2 text-base font-semibold text-black">{money(r.diff_mp)}</div>
                              <div className="mt-2 text-xs text-neutral-500">
                                Esperado: {money(r.expected_mp)} · Real (contado o lote): {money(r.declared_mp)}
                              </div>
                            </div>

                            <div className="rounded-3xl border border-neutral-200 bg-white p-3 shadow-sm">
                              <div className="text-xs uppercase tracking-[0.14em] text-neutral-500">Crédito (real − esperado)</div>
                              <div className="font-semibold">{money(r.diff_credit)}</div>
                              <div className="text-xs opacity-70">
                                Esperado: {money(r.expected_credit)} · Real (contado o lote): {money(r.declared_credit)}
                              </div>
                            </div>

                            <div className="rounded-3xl border border-neutral-200 bg-white p-3 shadow-sm">
                              <div className="text-xs uppercase tracking-[0.14em] text-neutral-500">Cuenta corriente (real − esperado)</div>
                              <div className="font-semibold">{money(r.diff_cuenta_corriente)}</div>
                              <div className="text-xs opacity-70">
                                Esperado: {money(r.expected_cuenta_corriente)} · Real (contado o lote):{" "}
                                {money(r.declared_cuenta_corriente)}
                              </div>
                            </div>

                            <div className="rounded-3xl border border-neutral-200 bg-white p-3 shadow-sm">
                              <div className="text-xs uppercase tracking-[0.14em] text-neutral-500">Mixto (real − esperado)</div>
                              <div className="font-semibold">{money(r.diff_mixto)}</div>
                              <div className="text-xs opacity-70">
                                Esperado: {money(r.expected_mixto)} · Real (contado o lote): {money(r.declared_mixto)}
                              </div>
                            </div>

                            <div className="md:col-span-3">
                              <div className="text-sm font-semibold mb-1">Motivos</div>
                              {r.reasons?.length ? (
                                <ul className="list-disc ml-5 text-sm space-y-1">
                                  {r.reasons.map((x, idx) => (
                                    <li key={`${key}:reason:${idx}`}>{x}</li>
                                  ))}
                                </ul>
                              ) : (
                                <div className="text-sm opacity-70">—</div>
                              )}
                            </div>
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}

            {sorted.length === 0 && !loading && (
              <tr>
                <td className="p-3 opacity-70" colSpan={6}>
                  Sin datos para el rango seleccionado.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
