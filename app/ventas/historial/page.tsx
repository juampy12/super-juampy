"use client";
import { formatARS } from "@/lib/format";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { getPosEmployee } from "@/lib/posSession";
import { useStores } from "@/app/_components/useStores";
import toast from "react-hot-toast";


const METHOD_LABELS: Record<string, string> = {
  efectivo: "Efectivo",
  debito: "Débito",
  credito: "Crédito",
  mp: "Mercado Pago",
  cuenta_corriente: "Cuenta corriente",
  mixto: "Mixto",
};

type SaleRow = {
  id: string;
  created_at: string;
  total: number;
  store_id: string | null;
  register_id: string | null;
  method: string;
  status: string;
  voided_at: string | null;
  voided_by: string | null;
  voided_by_role: string | null;
  void_authorized_by: string | null;
  void_authorized_code: string | null;
  void_authorized_name: string | null;
  void_reason: string | null;
  voided_from_register_id: string | null;
};

type SaleItem = {
  product_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  subtotal?: number | null;
  qty_buy?: number | null;
  qty_pay?: number | null;
  promo_pct?: number | null;
  source?: string | null;
};

type Register = { id: string; name: string };

function formatMoney(n: number) {
  return formatARS(n);
}

function formatDateTime(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function todayStr() {
  const d = new Date();
  return d.toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" })
    .split("/")
    .reverse()
    .map((p) => p.padStart(2, "0"))
    .join("-");
}

// ── Modal de anulación ────────────────────────────────────────────────────────

type VoidModalProps = {
  sale: SaleRow;
  onClose: () => void;
  onVoided: () => void;
};

function VoidModal({ sale, onClose, onVoided }: VoidModalProps) {
  const { stores: storeList } = useStores();
  const STORES = storeList.map((s) => ({ id: s.id, name: s.short }));
  const [supervisorCode, setSupervisorCode] = useState("900");
  const [pin, setPin] = useState("");
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!supervisorCode.trim() || !pin.trim()) { setError("Ingresá código y PIN de supervisor"); return; }
    if (!reason.trim()) { setError("Ingresá el motivo de anulación"); return; }

    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/sales/void", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sale_id: sale.id,
          supervisor_code: supervisorCode.trim(),
          pin: pin.trim(),
          reason: reason.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setError(json.error ?? "Error al anular la venta");
        return;
      }
      toast.success("Venta anulada correctamente");
      onVoided();
    } catch {
      setError("Error de conexión. Intentá de nuevo.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="bg-white rounded-lg shadow-xl w-full max-w-sm p-6">
        <h2 className="text-lg font-semibold mb-1">Anular venta</h2>
        <p className="text-sm text-[#5B6470] mb-4">
          Esta acción devuelve el stock y marca la venta como anulada. No se puede deshacer.
        </p>

        <div className="rounded-md border bg-[#F7F8FA] p-3 mb-4 text-sm space-y-1">
          <div className="text-[#5B6470] text-xs">Venta a anular</div>
          <div className="font-medium">{formatDateTime(sale.created_at)}</div>
          <div className="text-[#5B6470]">
            {STORES.find((s) => s.id === sale.store_id)?.name ?? "—"} &middot; {formatMoney(sale.total)}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="text-sm font-medium text-[#3B424B] block mb-1">
              Código supervisor
            </label>
            <input
              type="text"
              inputMode="numeric"
              value={supervisorCode}
              onChange={(e) => { setSupervisorCode(e.target.value); setError(null); }}
              className="w-full rounded-lg border px-3 py-2 text-center"
              placeholder="900"
              disabled={loading}
              maxLength={10}
              autoComplete="off"
            />
          </div>

          <div>
            <label className="text-sm font-medium text-[#3B424B] block mb-1">
              PIN supervisor
            </label>
            <input
              ref={inputRef}
              type="password"
              inputMode="numeric"
              value={pin}
              onChange={(e) => { setPin(e.target.value); setError(null); }}
              className="w-full rounded-lg border px-3 py-2 text-lg text-center"
              placeholder="••••"
              disabled={loading}
              maxLength={10}
              autoComplete="off"
            />
          </div>

          <div>
            <label className="text-sm font-medium text-[#3B424B] block mb-1">
              Motivo
            </label>
            <textarea
              value={reason}
              onChange={(e) => { setReason(e.target.value); setError(null); }}
              className="w-full rounded-lg border px-3 py-2 text-sm"
              placeholder="Ej: producto duplicado, error de carga..."
              disabled={loading}
              maxLength={200}
              rows={3}
            />
          </div>

          {error && (
            <p className="text-sm text-[#9F1239] bg-[#FCE8EE] rounded-lg px-3 py-2">{error}</p>
          )}

          <div className="flex gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="flex-1 rounded-lg border px-4 py-2 text-sm font-medium hover:bg-[#F7F8FA] disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={loading || !supervisorCode.trim() || !pin.trim() || !reason.trim()}
              className="flex-1 rounded-lg bg-[#9F1239] text-white px-4 py-2 text-sm font-medium hover:bg-[#7F0E2E] disabled:opacity-50"
            >
              {loading ? "Anulando…" : "Confirmar anulación"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Página principal ──────────────────────────────────────────────────────────

export default function SalesHistorialPage() {
  const { stores: storeList } = useStores();
  const STORES = storeList.map((s) => ({ id: s.id, name: s.short }));
  const [ready, setReady] = useState(false);
  const [isSupervisor, setIsSupervisor] = useState(false);

  const [sales, setSales] = useState<SaleRow[]>([]);
  const [registers, setRegisters] = useState<Register[]>([]);
  const [registerMap, setRegisterMap] = useState<Record<string, string>>({});

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [filterStore, setFilterStore] = useState("");
  const [filterRegister, setFilterRegister] = useState("");
  const [fromDate, setFromDate] = useState(todayStr());
  const [toDate, setToDate] = useState(todayStr());

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [itemsCache, setItemsCache] = useState<Record<string, SaleItem[]>>({});
  const [itemsLoading, setItemsLoading] = useState<string | null>(null);

  const [voidTarget, setVoidTarget] = useState<SaleRow | null>(null);

  useEffect(() => {
    const emp = getPosEmployee();
    setIsSupervisor(emp?.role === "supervisor");
    setReady(true);
  }, []);

  async function loadRegisters(storeId?: string) {
    try {
      const url = storeId ? `/api/registers?store_id=${encodeURIComponent(storeId)}` : "/api/registers";
      const res = await fetch(url, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? "Error cargando cajas");
      const list = (json.registers ?? []) as Register[];
      setRegisters(list);
      const map: Record<string, string> = {};
      for (const r of list) map[r.id] = r.name;
      setRegisterMap(map);
    } catch {
      setRegisters([]);
      setRegisterMap({});
    }
  }

  async function loadSales() {
    try {
      setLoading(true);
      setError(null);
      const sp = new URLSearchParams();
      if (filterStore) sp.set("store_id", filterStore);
      if (filterRegister) sp.set("register_id", filterRegister);
      if (fromDate) sp.set("from", fromDate);
      if (toDate) sp.set("to", toDate);
      const sales: Record<string, unknown>[] = [];
      let offset: number | null = 0;
      while (offset !== null) {
        sp.set("offset", String(offset));
        const res = await fetch(`/api/sales?${sp.toString()}`, { cache: "no-store" });
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error ?? "Error al cargar ventas");
        sales.push(...json.data);
        offset = json.next_offset ?? null;
      }
	      setSales(
	        sales.map((r: any) => ({
	          id: r.id,
	          created_at: r.created_at,
	          total: Number(r.total ?? 0),
	          store_id: r.store_id ?? null,
	          register_id: r.register_id ?? null,
	          method: r.payment?.method ?? "desconocido",
	          status: r.status ?? "confirmed",
	          voided_at: r.payment?.voided_at ?? null,
	          voided_by: r.payment?.voided_by ?? null,
	          voided_by_role: r.payment?.voided_by_role ?? null,
	          void_authorized_by: r.payment?.void_authorized_by ?? null,
	          void_authorized_code: r.payment?.void_authorized_code ?? null,
	          void_authorized_name: r.payment?.void_authorized_name ?? null,
	          void_reason: r.payment?.void_reason ?? null,
	          voided_from_register_id: r.payment?.voided_from_register_id ?? null,
	        }))
	      );
    } catch (e: any) {
      setError(e?.message ?? "Error inesperado");
      setSales([]);
    } finally {
      setLoading(false);
    }
  }

  async function toggleExpand(saleId: string) {
    if (expandedId === saleId) { setExpandedId(null); return; }
    setExpandedId(saleId);
    if (itemsCache[saleId]) return;
    try {
      setItemsLoading(saleId);
      const res = await fetch(`/api/sales/items?sale_id=${saleId}`, { cache: "no-store" });
      const json = await res.json();
      setItemsCache((prev) => ({ ...prev, [saleId]: json.data ?? [] }));
    } catch {
      setItemsCache((prev) => ({ ...prev, [saleId]: [] }));
    } finally {
      setItemsLoading(null);
    }
  }

  useEffect(() => {
    setFilterRegister("");
    void loadRegisters(filterStore || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterStore]);

  useEffect(() => {
    if (ready && isSupervisor) void loadSales();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, isSupervisor]);

  // KPIs solo sobre ventas confirmadas
  const summary = useMemo(() => {
    const confirmed = sales.filter((s) => s.status === "confirmed");
    return {
      count: confirmed.length,
      total: confirmed.reduce((acc, s) => acc + s.total, 0),
      anuladas: sales.length - confirmed.length,
    };
  }, [sales]);

	  const storeName = (id: string | null) => {
	    if (!id) return "—";
	    return STORES.find((s) => s.id === id)?.name ?? id.slice(0, 8);
	  };

	  const registerName = (id: string | null) => {
	    if (!id) return "—";
	    return registerMap[id] ?? "Caja";
	  };

	  const scopeLabel = [
	    filterStore ? storeName(filterStore) : "todas las sucursales",
	    filterRegister ? registerName(filterRegister) : "todas las cajas",
	  ].join(" · ");

  if (!ready) return null;

  if (!isSupervisor) {
    return (
      <div className="p-4">
        <div className="rounded-md border p-6 text-center text-sm text-[#5B6470]">
          Esta página es solo para supervisores.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 overflow-x-hidden p-3 sm:space-y-6 sm:p-4">
      {voidTarget && (
        <VoidModal
          sale={voidTarget}
          onClose={() => setVoidTarget(null)}
          onVoided={() => { setVoidTarget(null); void loadSales(); }}
        />
      )}

      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Historial de ventas</h1>
          <p className="text-sm text-[#5B6470]">Todas las ventas confirmadas y anuladas, ticket a ticket.</p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <button
            onClick={loadSales}
            disabled={loading}
            className="w-full rounded-lg border px-4 py-3 text-sm font-medium bg-neutral-900 text-white disabled:opacity-50 sm:w-auto sm:py-2"
          >
            {loading ? "Cargando..." : "Buscar"}
          </button>
        </div>
      </div>

      {/* Filtros */}
      <section className="rounded-md border p-4 bg-white grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="flex min-w-0 flex-col text-sm">
          <label className="text-[#5B6470] mb-1">Sucursal</label>
          <select
            className="w-full rounded border px-3 py-3 text-sm sm:py-2"
            value={filterStore}
            onChange={(e) => setFilterStore(e.target.value)}
          >
            <option value="">Todas</option>
            {STORES.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </div>
        <div className="flex min-w-0 flex-col text-sm">
          <label className="text-[#5B6470] mb-1">Caja</label>
          <select
            className="w-full rounded border px-3 py-3 text-sm sm:py-2"
            value={filterRegister}
            onChange={(e) => setFilterRegister(e.target.value)}
            disabled={registers.length === 0}
          >
            <option value="">Todas</option>
            {registers.map((r) => (
              <option key={r.id} value={r.id}>{r.name}</option>
            ))}
          </select>
        </div>
        <div className="min-w-0 text-sm">
          <label className="block text-[#5B6470] mb-1">Desde</label>
          <input
            type="date"
            className="block w-full min-w-0 rounded border px-3 py-3 text-sm sm:py-2"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
          />
        </div>
        <div className="min-w-0 text-sm">
          <label className="block text-[#5B6470] mb-1">Hasta</label>
          <input
            type="date"
            className="block w-full min-w-0 rounded border px-3 py-3 text-sm sm:py-2"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
          />
        </div>
      </section>

	      <section className="rounded-md border border-[#B9CFE8] bg-[#E8F0FA] px-4 py-3 text-sm text-blue-900">
	        Mostrando <span className="font-semibold">{scopeLabel}</span>.
	        {!filterStore && !filterRegister && (
	          <span> Si querés revisar una caja puntual, elegí sucursal y caja en los filtros.</span>
	        )}
	      </section>

      {/* Resumen — solo confirmadas */}
      <section className="rounded-md border p-4 bg-white grid gap-3 md:grid-cols-3">
        <div>
          <div className="text-xs text-[#5B6470]">Tickets confirmados</div>
          <div className="text-xl font-semibold">
            {loading ? <div className="h-6 w-12 animate-pulse rounded bg-neutral-200" /> : summary.count}
          </div>
        </div>
        <div>
          <div className="text-xs text-[#5B6470]">Total confirmado</div>
          <div className="text-xl font-semibold">
            {loading ? <div className="h-6 w-28 animate-pulse rounded bg-neutral-200" /> : formatMoney(summary.total)}
          </div>
        </div>
        {summary.anuladas > 0 && (
          <div>
            <div className="text-xs text-[#5B6470]">Anuladas</div>
            <div className="text-xl font-semibold text-[#9F1239]">{summary.anuladas}</div>
          </div>
        )}
      </section>

      {/* Tabla */}
      <section className="rounded-md border p-4">
        {error && <p className="mb-3 text-sm text-[#9F1239]">Error: {error}</p>}
        {loading ? (
          <div className="space-y-2 animate-pulse">
            {Array.from({ length: 7 }).map((_, i) => (
              <div key={i} className="flex gap-3">
                <div className="h-4 bg-neutral-200 rounded w-4 shrink-0" />
                <div className="h-4 bg-neutral-200 rounded flex-1" />
                <div className="h-4 bg-neutral-200 rounded w-20" />
                <div className="h-4 bg-neutral-200 rounded w-16" />
                <div className="h-4 bg-neutral-200 rounded w-20" />
                <div className="h-4 bg-neutral-200 rounded w-20" />
                <div className="h-4 bg-neutral-200 rounded w-16" />
              </div>
            ))}
          </div>
        ) : sales.length === 0 ? (
          <p className="text-sm text-[#5B6470]">No hay ventas con esos filtros.</p>
        ) : (
          <>
            <div className="space-y-3 md:hidden">
              {sales.map((s) => {
                const isVoided = s.status === "anulada";
                const isExpanded = expandedId === s.id;
                const items = itemsCache[s.id];
                return (
                  <article key={s.id} className={`rounded-lg border bg-white p-3 ${isVoided ? "bg-red-50/40 text-[#5B6470]" : ""}`}>
                    <button type="button" className="w-full text-left" onClick={() => toggleExpand(s.id)}>
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="text-xs text-[#5B6470]">{formatDateTime(s.created_at)}</div>
                          <div className="mt-1 font-semibold">{storeName(s.store_id)} · {registerName(s.register_id)}</div>
                          <div className="mt-1 text-xs text-[#5B6470]">{METHOD_LABELS[s.method] ?? s.method}</div>
                        </div>
                        <div className="text-right">
                          <div className={`font-semibold ${isVoided ? "line-through text-[#68707C]" : ""}`}>{formatMoney(s.total)}</div>
                          <span className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${isVoided ? "bg-[#FCE8EE] text-[#9F1239]" : "bg-[#E6F4EA] text-[#1E7D3A]"}`}>
                            {isVoided ? "ANULADA" : "OK"}
                          </span>
                        </div>
                      </div>
                      <div className="mt-2 text-xs text-[#5B6470]">{isExpanded ? "▼ Ocultar detalle" : "▶ Ver detalle"}</div>
                    </button>

                    {isExpanded && (
                      <div className={`mt-3 rounded-md p-3 text-xs ${isVoided ? "bg-[#FCE8EE]" : "bg-[#E8F0FA]"}`}>
                        {isVoided && s.voided_at && (
                          <div className="mb-3 space-y-1 text-[#9F1239]">
                            <p className="font-medium">Anulada el {formatDateTime(s.voided_at)}</p>
                            <p>Ejecutó: {s.voided_by ? s.voided_by.slice(0, 8) : "—"}{s.voided_from_register_id ? ` desde ${registerMap[s.voided_from_register_id] ?? "otra caja"}` : ""}</p>
                            <p>Autorizó supervisor: {s.void_authorized_name ?? s.void_authorized_code ?? s.void_authorized_by?.slice(0, 8) ?? "—"}</p>
                            {s.void_reason && <p>Motivo: {s.void_reason}</p>}
                          </div>
                        )}
                        {itemsLoading === s.id ? (
                          <span className="text-[#68707C]">Cargando productos…</span>
                        ) : !items || items.length === 0 ? (
                          <span className="text-[#68707C]">Sin detalle de productos.</span>
                        ) : (
                          <div className="space-y-2">
                            {items.map((item, idx) => (
                              <div key={`${item.product_id}-${idx}`} className="rounded-lg bg-white/80 p-2">
                                <div className="font-medium">
                                  {item.name}
                                  {item.qty_buy && item.qty_pay ? (
                                    <span className="ml-1.5 inline-flex items-center rounded-full bg-purple-100 px-1.5 py-0.5 text-[9px] font-semibold text-purple-800">
                                      {item.qty_buy}X{item.qty_pay}
                                    </span>
                                  ) : item.qty_buy === 2 && item.promo_pct ? (
                                    <span className="ml-1.5 inline-flex items-center rounded-full bg-purple-100 px-1.5 py-0.5 text-[9px] font-semibold text-purple-800">
                                      2DA AL {item.promo_pct}%
                                    </span>
                                  ) : null}
                                  {item.source === "scale_barcode" && (
                                    <span className="ml-1.5 inline-flex items-center rounded-full bg-teal-100 px-1.5 py-0.5 text-[9px] font-semibold text-teal-800">
                                      BALANZA
                                    </span>
                                  )}
                                </div>
                                <div className="mt-1 flex justify-between gap-2 text-[#5B6470]">
                                  <span>Cant. {item.quantity}</span>
                                  <span>{formatMoney(item.unit_price)} c/u</span>
                                  <span className="font-semibold text-[#1F2328]">{formatMoney(item.subtotal ?? item.quantity * item.unit_price)}</span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {!isVoided && (
                      <button type="button" onClick={() => setVoidTarget(s)} className="mt-3 w-full rounded-md border border-[#F3B8C9] bg-[#FCE8EE] px-3 py-2 text-sm font-medium text-[#9F1239]">
                        Anular
                      </button>
                    )}
                  </article>
                );
              })}
            </div>

            <div className="hidden overflow-x-auto pb-2 md:block">
              <table className="w-full min-w-[980px] text-xs">
              <thead>
                <tr className="border-b bg-[#F7F8FA]">
                  <th className="text-left py-2 px-2 w-4"></th>
                  <th className="text-left py-2 px-2">Fecha y hora</th>
                  <th className="text-left py-2 px-2">Sucursal</th>
                  <th className="text-left py-2 px-2">Caja</th>
                  <th className="text-right py-2 px-2">Total</th>
                  <th className="text-left py-2 px-2">Método</th>
                  <th className="text-left py-2 px-2">Estado</th>
                  <th className="py-2 px-2"></th>
                </tr>
              </thead>
              <tbody>
                {sales.map((s) => {
                  const isVoided = s.status === "anulada";
                  const isExpanded = expandedId === s.id;
                  const items = itemsCache[s.id];
                  return (
	                    <React.Fragment key={s.id}>
	                      <tr
	                        className={`border-b last:border-0 cursor-pointer hover:bg-[#F7F8FA] ${isVoided ? "bg-red-50/40 text-[#5B6470]" : ""}`}
	                        onClick={() => toggleExpand(s.id)}
	                      >
                        <td className="py-1 px-2 text-[#68707C]">
                          {isExpanded ? "▼" : "▶"}
                        </td>
	                        <td className="py-2 px-2">
	                          {formatDateTime(s.created_at)}
	                        </td>
	                        <td className="py-2 px-2">
	                          {storeName(s.store_id)}
	                        </td>
	                        <td className="py-2 px-2">
	                          {registerName(s.register_id)}
	                        </td>
	                        <td className={`py-2 px-2 text-right font-medium ${isVoided ? "line-through text-[#68707C]" : ""}`}>
	                          {formatMoney(s.total)}
	                        </td>
	                        <td className="py-2 px-2">
	                          {METHOD_LABELS[s.method] ?? s.method}
	                        </td>
	                        <td className="py-2 px-2">
                          {isVoided ? (
                            <span className="inline-flex items-center rounded-full bg-[#FCE8EE] px-2 py-0.5 text-[10px] font-semibold text-[#9F1239]">
                              ANULADA
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-[#E6F4EA] px-2 py-0.5 text-[10px] font-semibold text-[#1E7D3A]">
                              OK
                            </span>
                          )}
                        </td>
	                        <td className="py-2 px-2 text-right" onClick={(e) => e.stopPropagation()}>
                          {!isVoided && (
                            <button
                              type="button"
                              onClick={() => setVoidTarget(s)}
	                              className="rounded-md border border-[#F3B8C9] bg-[#FCE8EE] px-3 py-2 text-sm font-medium text-[#9F1239] hover:bg-[#F8D3DE]"
                            >
                              Anular
                            </button>
                          )}
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className={`border-b ${isVoided ? "bg-red-50/40" : "bg-[#E8F0FA]"}`}>
	                          <td></td>
	                          <td colSpan={7} className="py-3 px-4">
                            {isVoided && s.voided_at && (
                              <div className="text-[10px] text-[#9F1239] mb-2 space-y-0.5">
                                <p className="font-medium">Anulada el {formatDateTime(s.voided_at)}</p>
                                <p>
                                  Ejecutó: {s.voided_by ? s.voided_by.slice(0, 8) : "—"}
                                  {s.voided_from_register_id ? ` desde ${registerMap[s.voided_from_register_id] ?? "otra caja"}` : ""}
                                </p>
                                <p>
                                  Autorizó supervisor: {s.void_authorized_name ?? s.void_authorized_code ?? s.void_authorized_by?.slice(0, 8) ?? "—"}
                                </p>
                                {s.void_reason && <p>Motivo: {s.void_reason}</p>}
                              </div>
                            )}
                            {itemsLoading === s.id ? (
                              <span className="text-[#68707C]">Cargando productos…</span>
                            ) : !items || items.length === 0 ? (
                              <span className="text-[#68707C]">Sin detalle de productos.</span>
                            ) : (
                              <table className="min-w-[700px] text-xs">
                                <thead>
                                  <tr className="text-[#5B6470]">
                                    <th className="text-left py-1 pr-4">Producto</th>
                                    <th className="text-right py-1 pr-4">Cant.</th>
                                    <th className="text-right py-1 pr-4">Precio unit.</th>
                                    <th className="text-right py-1">Subtotal</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {items.map((item, idx) => (
                                    <tr key={`${item.product_id}-${idx}`}>
                                      <td className="py-0.5 pr-4">
                                        {item.name}
                                        {item.qty_buy && item.qty_pay ? (
                                          <span className="ml-1.5 inline-flex items-center rounded-full bg-purple-100 px-1.5 py-0.5 text-[9px] font-semibold text-purple-800">
                                            {item.qty_buy}X{item.qty_pay}
                                          </span>
                                        ) : item.qty_buy === 2 && item.promo_pct ? (
                                          <span className="ml-1.5 inline-flex items-center rounded-full bg-purple-100 px-1.5 py-0.5 text-[9px] font-semibold text-purple-800">
                                            2DA AL {item.promo_pct}%
                                          </span>
                                        ) : null}
                                        {item.source === "scale_barcode" && (
                                          <span className="ml-1.5 inline-flex items-center rounded-full bg-teal-100 px-1.5 py-0.5 text-[9px] font-semibold text-teal-800">
                                            BALANZA
                                          </span>
                                        )}
                                      </td>
                                      <td className="py-0.5 pr-4 text-right">{item.quantity}</td>
                                      <td className="py-0.5 pr-4 text-right">{formatMoney(item.unit_price)}</td>
                                      <td className="py-0.5 text-right">{formatMoney(item.subtotal ?? item.quantity * item.unit_price)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
      </section>
    </div>
  );
}
