"use client";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";

// Fase 2.2b — Umbrales de riesgo (ATENCIÓN / ALTO) configurables por el supervisor,
// generales y por sucursal. Cada cambio queda en el historial.

type StoreThreshold = { store_id: string; store_name: string; override: boolean; medio: number; alto: number };
type History = { id: number; store_id: string | null; action: string; employee_name: string | null; after: { medio_threshold?: number; alto_threshold?: number } | null; created_at: string };
type Settings = {
  global: { medio: number; alto: number; updated_at: string | null; updated_by_name: string | null };
  stores: StoreThreshold[];
  history: History[];
};

const money = (n: number) => `$${Number(n).toLocaleString("es-AR", { maximumFractionDigits: 2 })}`;
const dt = (ts: string) =>
  new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts));

export default function RiskThresholds() {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Settings | null>(null);
  const [scope, setScope] = useState<string>("");
  const [medio, setMedio] = useState("");
  const [alto, setAlto] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch("/api/cash-settings", { cache: "no-store" });
    const j = (await res.json().catch(() => ({}))) as Settings & { error?: string };
    if (!res.ok) {
      toast.error(j.error ?? "No se pudieron cargar los umbrales");
      return;
    }
    setData(j);
  }, []);

  useEffect(() => {
    if (open && !data) void load();
  }, [open, data, load]);

  useEffect(() => {
    if (!data) return;
    const s = data.stores.find((x) => x.store_id === scope);
    setMedio(String(s ? s.medio : data.global.medio));
    setAlto(String(s ? s.alto : data.global.alto));
  }, [scope, data]);

  async function save(clear = false) {
    setBusy(true);
    try {
      const res = await fetch("/api/cash-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ store_id: scope || null, medio, alto, clear }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(j.error ?? "Error");
      toast.success(clear ? "La sucursal vuelve a usar el umbral general" : "Umbrales guardados");
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const current = data?.stores.find((x) => x.store_id === scope);

  return (
    <section className="rounded-2xl border bg-white" data-testid="risk-thresholds">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center justify-between p-4 text-left">
        <div>
          <div className="font-medium">Umbrales de diferencias</div>
          <div className="text-xs text-neutral-500">
            {data ? `General: ATENCIÓN desde ${money(data.global.medio)} · ALTO desde ${money(data.global.alto)}` : "Desde qué diferencia un día pasa a ATENCIÓN o ALTO"}
          </div>
        </div>
        <span className="text-sm text-neutral-500">{open ? "Cerrar" : "Configurar"}</span>
      </button>
      {open && data && (
        <div className="space-y-3 border-t p-4 text-sm">
          <p className="text-xs text-neutral-500">
            Cualquier diferencia sin revisar ya queda en ATENCIÓN. Estos importes definen cuándo una diferencia (sumando faltantes y sobrantes de todos los medios) es ATENCIÓN o ALTO aunque ya esté revisada.
          </p>
          <div className="grid gap-2 sm:grid-cols-4 sm:items-end">
            <label className="text-xs text-neutral-600">Aplica a
              <select className="mt-1 block w-full rounded-xl border px-3 py-2 text-sm" value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="">Todas las sucursales (general)</option>
                {data.stores.map((s) => (
                  <option key={s.store_id} value={s.store_id}>{s.store_name}{s.override ? " (propio)" : ""}</option>
                ))}
              </select>
            </label>
            <label className="text-xs text-neutral-600">ATENCIÓN desde $
              <input inputMode="decimal" className="mt-1 block w-full rounded-xl border px-3 py-2 text-sm" value={medio} onChange={(e) => setMedio(e.target.value)} />
            </label>
            <label className="text-xs text-neutral-600">ALTO desde $
              <input inputMode="decimal" className="mt-1 block w-full rounded-xl border px-3 py-2 text-sm" value={alto} onChange={(e) => setAlto(e.target.value)} />
            </label>
            <div className="flex gap-2">
              <button type="button" disabled={busy} onClick={() => void save(false)} className="rounded-xl bg-black px-4 py-2 font-semibold text-white disabled:opacity-50">Guardar</button>
              {current?.override && (
                <button type="button" disabled={busy} onClick={() => void save(true)} className="rounded-xl border px-3 py-2">Usar general</button>
              )}
            </div>
          </div>
          {data.history.length > 0 && (
            <details>
              <summary className="cursor-pointer text-xs font-semibold uppercase text-neutral-500">Historial de cambios</summary>
              <ul className="mt-2 space-y-1 text-xs text-neutral-600">
                {data.history.map((h) => (
                  <li key={h.id}>
                    {dt(h.created_at)} · {h.employee_name ?? "—"} · {data.stores.find((s) => s.store_id === h.store_id)?.store_name ?? "General"} ·{" "}
                    {h.action === "clear" ? "volvió al general" : `ATENCIÓN ${money(Number(h.after?.medio_threshold ?? 0))} / ALTO ${money(Number(h.after?.alto_threshold ?? 0))}`}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </section>
  );
}
