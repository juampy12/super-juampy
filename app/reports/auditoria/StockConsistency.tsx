"use client";

import { useState } from "react";
import { useStores } from "@/app/_components/useStores";

// Fase 4 — Inconsistencias entre existencias y movimientos (solo lectura, a pedido).

type Row = { kind: string; store_id: string | null; product_name: string; stock: number | null; movements_sum: number | null; difference: number | null; sale_id: string | null };

const KIND: Record<string, { label: string; help: string }> = {
  stock_negativo: { label: "Stock negativo", help: "La existencia quedó por debajo de 0." },
  venta_sin_movimiento: { label: "Venta sin movimiento", help: "Una venta nueva no registró su descuento de stock." },
  anulacion_incompleta: { label: "Anulación incompleta", help: "Una venta anulada no registró la devolución de stock." },
  stock_vs_movimientos: { label: "Stock distinto de movimientos", help: "Informativo: la existencia no coincide con la suma de movimientos (los productos cargados antes del registro de movimientos no tienen su stock inicial)." },
};
const num = (n: number | null) => (n === null ? "—" : n.toLocaleString("es-AR", { maximumFractionDigits: 3 }));

export default function StockConsistency() {
  const { stores } = useStores();
  const storeName = (id: string | null) => stores.find((s) => s.id === id)?.short ?? "—";
  const [store, setStore] = useState("");
  const [data, setData] = useState<{ counts: Record<string, number>; rows: Row[]; truncated: boolean; capped: boolean; ms: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function run() {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch(`/api/audit/stock-consistency${store ? `?store_id=${store}` : ""}`, { cache: "no-store" });
      type Resp = { counts: Record<string, number>; rows: Row[]; truncated: boolean; capped: boolean; ms: number; error?: string };
      const j = (await r.json().catch(() => ({}))) as Partial<Resp>;
      if (!r.ok) throw new Error(j.error ?? `Error ${r.status}`);
      setData({ counts: j.counts ?? {}, rows: j.rows ?? [], truncated: !!j.truncated, capped: !!j.capped, ms: j.ms ?? 0 });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="rounded-md border bg-white p-4" data-testid="stock-consistency">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Control de stock y movimientos</h2>
        <div className="flex gap-2 text-sm">
          <select value={store} onChange={(e) => setStore(e.target.value)} className="rounded-lg border px-2 py-1">
            <option value="">Todas las sucursales</option>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.short}</option>)}
          </select>
          <button onClick={() => void run()} disabled={loading} className="rounded-lg border bg-neutral-900 px-3 py-1 text-white disabled:opacity-50">
            {loading ? "Revisando…" : "Revisar"}
          </button>
        </div>
      </div>
      {error && <p className="text-sm text-[#9F1239]">{error}</p>}
      {data && (
        <>
          <div className="mb-3 grid gap-2 sm:grid-cols-4">
            {Object.entries(KIND).map(([k, v]) => (
              <div key={k} className={`rounded-lg border p-2 ${k !== "stock_vs_movimientos" && (data.counts[k] ?? 0) > 0 ? "border-[#F3B8C9] bg-[#FCE8EE]" : ""}`} title={v.help}>
                <div className="text-xs text-[#5B6470]">{v.label}</div>
                <div className="text-lg font-semibold" data-testid={`count-${k}`}>{data.counts[k] ?? 0}{data.capped && (data.counts[k] ?? 0) > 0 ? "+" : ""}</div>
              </div>
            ))}
          </div>
          {data.rows.length > 0 && (
            <div className="max-h-72 overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 border-b bg-white text-left text-xs text-[#5B6470] [&_th]:px-2 [&_th]:py-1.5">
                  <tr><th>Tipo</th><th>Sucursal</th><th>Producto</th><th className="text-right">Stock</th><th className="text-right">Suma movimientos</th><th className="text-right">Diferencia</th></tr>
                </thead>
                <tbody className="divide-y [&_td]:px-2 [&_td]:py-1.5">
                  {data.rows.map((r, i) => (
                    <tr key={i}>
                      <td>{KIND[r.kind]?.label ?? r.kind}</td><td>{storeName(r.store_id)}</td><td>{r.product_name}</td>
                      <td className="text-right">{num(r.stock)}</td><td className="text-right">{num(r.movements_sum)}</td><td className="text-right">{num(r.difference)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-2 text-xs text-[#5B6470]">Revisión en {data.ms} ms{data.truncated ? " · se muestran las primeras 300 filas" : ""}.</p>
        </>
      )}
    </section>
  );
}
