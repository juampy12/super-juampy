"use client";

// Fase 5 — Panel del dueño. Todo sale de cálculos que ya existen:
//   ventas de hoy y por sucursal → /api/home-summary
//   cajas de hoy                 → /api/intelligence/register-diff (register_cash_diff)
//   ventas sin conexión          → /api/sales/offline-review
//   stock bajo                   → /api/stock/low (mínimos por sucursal)
//   más vendidos                 → /api/reports/top-products
// No se calculan métricas nuevas ni se cambian reglas contables.

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Icon from "@/app/_components/ui/Icon";
import { getPosEmployee } from "@/lib/posSession";
import { formatARS } from "@/lib/format";
import { riskBadge, TONE_CLASSES } from "@/lib/cashShift";
import { shortStoreName } from "@/lib/storeNames";

type Summary = {
  today: { total: number; tickets: number; byStore: { store_id: string; name: string; total: number; tickets?: number }[] };
  yesterday: { total: number };
  vsYesterdayPct: number | null;
  alerts: { cashDiff: boolean | null; lowStock: boolean | null };
};
type DiffRow = {
  store_id: string; store_name: string | null; register_id: string; register_name: string | null;
  diff_total: number | null; abs_diff_total: number | null; risk_level: string; reasons: string[] | null;
};
type OfflineSale = { id: string; pending_assignment?: boolean };
type LowRow = { id: string; name: string; stock: number; min_stock: number; missing: number; store: string };
type TopRow = { product_id: string; name: string; qty_sold: number; total_amount: number };

function isoLocal(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const fechaLarga = () => new Intl.DateTimeFormat("es-AR", { weekday: "long", day: "numeric", month: "long" }).format(new Date());

async function getJSON<T>(url: string, init?: RequestInit): Promise<T | null> {
  try {
    const r = await fetch(url, { cache: "no-store", ...init });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  }
}
const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export default function InicioPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [empName, setEmpName] = useState("");
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [cajas, setCajas] = useState<DiffRow[] | null>(null);
  const [offline, setOffline] = useState<{ pending: number; assignment: number; priceDiff: number } | null>(null);
  const [low, setLow] = useState<LowRow[] | null>(null);
  const [top, setTop] = useState<TopRow[] | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  // Solo supervisor: el cajero va directo al POS.
  useEffect(() => {
    const emp = getPosEmployee();
    if (!emp) { router.replace("/pos-login"); return; }
    if (emp.role !== "supervisor") { router.replace("/ventas"); return; }
    setEmpName(emp.name);
    setReady(true);
  }, [router]);

  const load = useCallback(async () => {
    setLoading(true);
    const today = isoLocal();
    const [sum, diff, pend, price, tops, stores] = await Promise.all([
      getJSON<Summary>("/api/home-summary"),
      getJSON<{ rows: DiffRow[] }>("/api/intelligence/register-diff", post({ date_from: today, date_to: today, store_id: null })),
      getJSON<{ sales: OfflineSale[] }>("/api/sales/offline-review?status=pendiente"),
      getJSON<{ sales: OfflineSale[] }>("/api/sales/offline-review?status=diferencia_precio"),
      getJSON<TopRow[]>("/api/reports/top-products", post({ from: today, to: today, limit: 5, store_id: null })),
      getJSON<{ stores: { id: string; name: string }[] }>("/api/stores"),
    ]);
    setSummary(sum);
    setCajas(diff?.rows ?? null);
    setOffline(pend || price ? {
      pending: pend?.sales.length ?? 0,
      assignment: (pend?.sales ?? []).filter((s) => s.pending_assignment).length,
      priceDiff: price?.sales.length ?? 0,
    } : null);
    setTop(Array.isArray(tops) ? tops : null);
    const lows = await Promise.all((stores?.stores ?? []).map(async (s) => {
      const rows = await getJSON<Omit<LowRow, "store">[]>("/api/stock/low", post({ store_id: s.id, limit: 400 }));
      return (rows ?? []).filter((r) => r.missing > 0).map((r) => ({ ...r, store: shortStoreName(s.name) }));
    }));
    setLow(stores ? lows.flat().sort((a, b) => a.stock - b.stock || b.missing - a.missing) : null);
    setUpdatedAt(new Date());
    setLoading(false);
  }, []);

  useEffect(() => { if (ready) void load(); }, [ready, load]);

  if (!ready) return null;

  const pct = summary?.vsYesterdayPct ?? null;
  const byStore = summary?.today.byStore ?? [];
  const maxStore = Math.max(1, ...byStore.map((s) => s.total));
  const diffs = (cajas ?? []).filter((c) => c.risk_level === "alto" || c.risk_level === "medio" || c.risk_level === "sin_conteo");
  const maxTop = Math.max(1, ...(top ?? []).map((t) => Number(t.qty_sold)));

  return (
    <div className="sj-panel-dueno">
      <header className="sj-page-head">
        <div>
          <p className="text-sm text-[#5B6470]">Hola, {empName}</p>
          <h1 className="sj-h1">Inicio <span className="sj-fecha">{fechaLarga()}</span></h1>
        </div>
        <div className="flex items-center gap-2">
          {updatedAt && <span className="text-xs text-[#5B6470] num">Actualizado {updatedAt.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" })}</span>}
          <button type="button" className="sj-btn" onClick={() => void load()} disabled={loading}>
            <Icon name="refresh" size={16} />{loading ? "Actualizando…" : "Actualizar"}
          </button>
        </div>
      </header>

      <section className="sj-panel sj-ventas-hoy" aria-label="Ventas de hoy">
        <div className="sj-vh-total">
          <div className="text-sm text-[#5B6470]">Ventas de hoy</div>
          <div className="sj-vh-valor precio" data-testid="ventas-hoy">{summary ? formatARS(summary.today.total, { decimals: 0 }) : "—"}</div>
          {pct !== null && (
            <div className={`inline-flex items-center gap-1 text-sm font-semibold ${pct >= 0 ? "text-[#1E7D3A]" : "text-[#9F1239]"}`}>
              <Icon name={pct >= 0 ? "trending-up" : "trending-down"} size={16} />
              {pct >= 0 ? "+" : ""}{pct.toLocaleString("es-AR")} % contra ayer
            </div>
          )}
          <div className="mt-1 text-sm text-[#5B6470] num">{summary ? `${summary.today.tickets} tickets` : ""}</div>
        </div>
        <div className="sj-vh-suc">
          {byStore.length === 0 && <p className="text-sm text-[#5B6470]">{loading ? "Cargando…" : "Sin sucursales activas."}</p>}
          {byStore.map((s) => (
            <div key={s.store_id} className="sj-vh-fila">
              <div className="font-semibold">{s.name}</div>
              <div className="sj-barra" aria-hidden="true"><i style={{ width: `${Math.round((s.total / maxStore) * 100)}%` }} /></div>
              <div className="precio text-xl text-right">{formatARS(s.total, { decimals: 0 })}</div>
              <div className="text-right text-sm text-[#5B6470] num">{s.tickets !== undefined ? `${s.tickets} tickets` : ""}</div>
            </div>
          ))}
        </div>
      </section>

      <div className="sj-panel-grid">
        <section className="sj-panel sj-sec sj-col-7" aria-label="Cajas de hoy">
          <div className="sj-sec-h"><h2>Cajas de hoy</h2><Link href="/inteligencia/diferencias">Diferencias de caja</Link></div>
          <div className="overflow-x-auto">
            <table className="sj-tabla">
              <thead><tr><th>Sucursal</th><th>Caja</th><th>Estado</th><th className="text-right">Diferencia</th></tr></thead>
              <tbody>
                {(cajas ?? []).length === 0 && <tr><td colSpan={4} className="text-[#5B6470]">{loading ? "Cargando…" : "Sin datos de cajas para hoy."}</td></tr>}
                {(cajas ?? []).map((c) => {
                  const b = riskBadge(c.risk_level, c.abs_diff_total);
                  const total = c.diff_total == null ? null : Number(c.diff_total);
                  return (
                    <tr key={`${c.store_id}-${c.register_id}`}>
                      <td className="whitespace-nowrap">{shortStoreName(c.store_name)}</td>
                      <td className="whitespace-nowrap">{c.register_name ?? "—"}</td>
                      <td><span className={`sj-chip border ${TONE_CLASSES[b.tone] ?? ""}`}>{b.text.charAt(0) + b.text.slice(1).toLowerCase()}</span></td>
                      <td className={`text-right whitespace-nowrap num ${total !== null && total < -0.009 ? "font-semibold text-[#9F1239]" : ""}`}>
                        {total === null || ["pendiente", "sin_conteo"].includes(c.risk_level) ? "—" : formatARS(total)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="sj-panel sj-sec sj-col-5" aria-label="Para revisar">
          <div className="sj-sec-h"><h2>Para revisar</h2></div>
          <ul className="sj-alertas">
            <li>
              <span className="sj-ic sj-ic-error"><Icon name="scale" size={18} /></span>
              <div><b>Diferencias de efectivo</b><small>{diffs.length > 0 ? diffs.slice(0, 2).map((d) => `${shortStoreName(d.store_name)}, ${d.register_name ?? "caja"}`).join("; ") : "Ninguna caja con diferencia hoy"}</small></div>
              <Link href="/inteligencia/diferencias" className="sj-alerta-n precio">{cajas ? diffs.length : "—"}</Link>
            </li>
            <li>
              <span className="sj-ic sj-ic-offline"><Icon name="cloud-up" size={18} /></span>
              <div>
                <b>Ventas sin conexión por revisar</b>
                <small>{offline ? (offline.assignment > 0 ? `${offline.assignment} pendiente${offline.assignment !== 1 ? "s" : ""} de asignación: no suman en ningún turno hasta conciliarlas` : "Ninguna pendiente de asignación") : "Sin datos"}</small>
              </div>
              <Link href="/reports/auditoria" className="sj-alerta-n precio" data-testid="offline-pendientes">{offline ? offline.pending : "—"}</Link>
            </li>
            <li>
              <span className="sj-ic sj-ic-aviso"><Icon name="package" size={18} /></span>
              <div><b>Stock bajo</b><small>{low ? `${low.filter((r) => r.stock <= 0).length} sin stock, en las sucursales activas` : "Sin datos"}</small></div>
              <Link href="/stock-bajo" className="sj-alerta-n precio">{low ? low.length : "—"}</Link>
            </li>
            <li>
              <span className="sj-ic sj-ic-info"><Icon name="tag" size={18} /></span>
              <div><b>Diferencias de precio</b><small>Ventas cobradas con un precio anterior</small></div>
              <Link href="/reports/auditoria" className="sj-alerta-n precio">{offline ? offline.priceDiff : "—"}</Link>
            </li>
          </ul>
        </section>

        <section className="sj-panel sj-sec sj-col-6" aria-label="Más vendidos hoy">
          <div className="sj-sec-h"><h2>Más vendidos hoy</h2><Link href="/reports/top-products">Más vendidos</Link></div>
          <table className="sj-tabla">
            <thead><tr><th>Producto</th><th className="text-right">Unidades</th><th className="text-right">Importe</th></tr></thead>
            <tbody>
              {(top ?? []).length === 0 && <tr><td colSpan={3} className="text-[#5B6470]">{loading ? "Cargando…" : "Todavía no hay ventas hoy."}</td></tr>}
              {(top ?? []).map((t) => (
                <tr key={t.product_id}>
                  <td>{t.name}</td>
                  <td className="text-right whitespace-nowrap"><span className="sj-minibarra" style={{ width: `${Math.round((Number(t.qty_sold) / maxTop) * 56)}px` }} />{Number(t.qty_sold).toLocaleString("es-AR")}</td>
                  <td className="text-right whitespace-nowrap">{formatARS(t.total_amount, { decimals: 0 })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="sj-panel sj-sec sj-col-6" aria-label="Stock bajo">
          <div className="sj-sec-h"><h2>Stock bajo</h2><Link href="/stock-bajo">Ver todos</Link></div>
          <table className="sj-tabla">
            <thead><tr><th>Producto</th><th>Sucursal</th><th className="text-right">Stock</th><th className="text-right">Mínimo</th></tr></thead>
            <tbody>
              {(low ?? []).length === 0 && <tr><td colSpan={4} className="text-[#5B6470]">{loading ? "Cargando…" : "Ningún producto bajo el mínimo."}</td></tr>}
              {(low ?? []).slice(0, 6).map((r) => (
                <tr key={`${r.store}-${r.id}`}>
                  <td>{r.name}</td>
                  <td className="whitespace-nowrap">{r.store}</td>
                  <td className={`text-right font-bold ${r.stock <= 0 ? "text-[#9F1239]" : "text-[#8A5300]"}`}>{r.stock.toLocaleString("es-AR")}</td>
                  <td className="text-right">{r.min_stock.toLocaleString("es-AR")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </div>
  );
}
