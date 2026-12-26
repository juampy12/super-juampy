"use client";

import { useEffect, useState } from "react";

// Fase 3 — Cambios de precio en la Auditoría de operaciones (product_price_log).

type Change = { id: number; at: string; product_name: string | null; sku: string | null; old_price: number | null; new_price: number; source: string; employee_name: string | null };

const SOURCE: Record<string, string> = {
  carga_rapida: "Carga rápida",
  carga_rapida_alta: "Alta (carga rápida)",
  edicion: "Edición",
  edicion_masiva: "Edición masiva",
  importacion: "Importación de precios",
  alta: "Alta (Catálogo)",
  alta_masiva: "Alta masiva",
  sin_detalle: "Sin detalle (automático o anterior)",
};

const money = (n: number | null) => (n === null ? "—" : `$${n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const dt = (ts: string) =>
  new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts));

export default function PriceChanges({ from, to }: { from: string; to: string }) {
  const [rows, setRows] = useState<Change[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setRows(null);
    setError(null);
    fetch(`/api/audit/prices?from=${from}&to=${to}`, { cache: "no-store" })
      .then(async (r) => {
        const j = (await r.json().catch(() => ({}))) as { changes?: Change[]; truncated?: boolean; error?: string };
        if (!alive) return;
        if (!r.ok) throw new Error(j.error ?? `Error ${r.status}`);
        setRows(j.changes ?? []);
        setTruncated(!!j.truncated);
      })
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : "Error"));
    return () => {
      alive = false;
    };
  }, [from, to]);

  return (
    <section className="rounded-xl border bg-white p-4" data-testid="price-changes">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-semibold">Cambios de precio</h2>
        <span className="text-xs text-neutral-500">{rows ? `${rows.length}${truncated ? "+" : ""} cambios` : ""}</span>
      </div>
      {error && <p className="text-sm text-red-700">{error}</p>}
      {!rows && !error && <p className="text-sm text-neutral-500">Cargando…</p>}
      {rows && rows.length === 0 && <p className="text-sm text-neutral-500">Sin cambios de precio en el rango.</p>}
      {rows && rows.length > 0 && (
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 border-b bg-white text-left text-xs text-neutral-500 [&_th]:px-2 [&_th]:py-1.5">
              <tr><th>Fecha</th><th>Producto</th><th className="text-right">Antes</th><th className="text-right">Después</th><th>Origen</th><th>Quién</th></tr>
            </thead>
            <tbody className="divide-y [&_td]:px-2 [&_td]:py-1.5">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap">{dt(r.at)}</td>
                  <td>{r.product_name ?? "—"} <span className="text-xs text-neutral-400">{r.sku}</span></td>
                  <td className="whitespace-nowrap text-right">{money(r.old_price)}</td>
                  <td className="whitespace-nowrap text-right font-medium">{money(r.new_price)}</td>
                  <td>{SOURCE[r.source] ?? r.source}</td>
                  <td>{r.employee_name ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
