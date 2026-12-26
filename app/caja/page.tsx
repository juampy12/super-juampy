"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { useStores } from "@/app/_components/useStores";
import { formatARS } from "@/lib/format";
import { getPosEmployee } from "@/lib/posSession";
import { parseMoneyInput } from "@/lib/cashShift";

// Fase 2.2 — Caja: apertura con fondo, retiros/ingresos y cierre con conteo ciego.

type Movement = {
  id: string;
  kind: string;
  amount: number;
  reason: string;
  created_at: string;
  employee_name: string | null;
  authorized_by_name: string | null;
};

type OpenShift = {
  id: string;
  register_id: string;
  opened_at: string;
  opening_cash: number;
  opened_by_name: string | null;
  is_relevo: boolean;
  movements: Movement[];
};

type Lote = { system: number; declared: number | null; diff: number | null };

type CloseResult = {
  shift_id: string;
  opening_cash: number;
  cash_sales_net: number;
  cash_in: number;
  cash_out: number;
  expected_cash: number | null;
  counted_cash: number | null;
  cash_diff: number | null;
  diff_kind: "cuadra" | "faltante" | "sobrante" | "sin_conteo";
  handover_diff: number | null;
  sales_count: number;
  debit: Lote;
  credit: Lote;
  mp: Lote;
  cuenta_corriente: number;
  review_status: string | null;
  close_kind: string | null;
  closed_at: string | null;
};

type CurrentState = {
  shift: OpenShift | null;
  legacy_open: boolean;
  can_relevo: boolean;
  last_closed: CloseResult | null;
  live: { expected_cash: number; cash_sales_net: number; sales_count: number } | null;
};

const DENOMS = [20000, 10000, 2000, 1000, 500, 200, 100, 50, 20, 10];

function money(n: number | null | undefined) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return "—";
  const v = Number(n);
  return formatARS(Math.abs(v) < 0.005 ? 0 : v);
}

function timeAR(ts: string | null | undefined) {
  if (!ts) return "—";
  return new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(ts));
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(json?.error ?? `Error ${res.status}`);
  return json as T;
}

function MoneyInput(props: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
  autoFocus?: boolean;
  big?: boolean;
}) {
  return (
    <label htmlFor={props.id} className="block">
      <span className="mb-1 block text-sm font-medium text-[#3B424B]">{props.label}</span>
      <div className="flex items-center rounded-md border border-[#DADDE2] bg-white px-3 focus-within:border-[#1A5FA8] focus-within:ring-2 focus-within:ring-[#E8F0FA]">
        <span className="text-[#68707C]">$</span>
        <input
          id={props.id}
          inputMode="decimal"
          autoComplete="off"
          autoFocus={props.autoFocus}
          className={`sj-bare w-full bg-transparent px-2 outline-none ${props.big ? "py-4 text-3xl font-semibold" : "py-3 text-lg"}`}
          placeholder="0"
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
        />
      </div>
      {props.hint && <span className="mt-1 block text-xs text-[#5B6470]">{props.hint}</span>}
    </label>
  );
}

function ResultCard({ r, onDone }: { r: CloseResult; onDone?: () => void }) {
  const banner =
    r.diff_kind === "cuadra"
      ? { cls: "bg-emerald-600", title: "La caja cuadra", sub: "El efectivo contado coincide con lo esperado." }
      : r.diff_kind === "faltante"
        ? { cls: "bg-red-600", title: `Faltante ${money(Math.abs(r.cash_diff ?? 0))}`, sub: "Hay menos efectivo que el esperado." }
        : r.diff_kind === "sobrante"
          ? { cls: "bg-amber-500", title: `Sobrante ${money(r.cash_diff)}`, sub: "Hay más efectivo que el esperado." }
          : { cls: "bg-neutral-600", title: "Cerrado sin conteo", sub: "No se puede verificar faltante ni sobrante." };
  const lotes: [string, Lote][] = [
    ["Débito", r.debit],
    ["Crédito", r.credit],
    ["Mercado Pago", r.mp],
  ];
  return (
    <section className="overflow-hidden rounded-lg border bg-white" data-testid="close-result">
      <div className={`${banner.cls} px-5 py-4 text-white`}>
        <div className="text-2xl font-bold" data-testid="close-result-title">{banner.title}</div>
        <div className="text-sm opacity-90">{banner.sub}</div>
      </div>
      <div className="grid gap-4 p-5 md:grid-cols-2">
        <table className="w-full text-sm">
          <tbody className="divide-y">
            <tr><td className="py-1.5 text-[#5B6470]">Fondo inicial</td><td className="py-1.5 text-right">{money(r.opening_cash)}</td></tr>
            <tr><td className="py-1.5 text-[#5B6470]">+ Ventas en efectivo (neto de vuelto) · {r.sales_count} tickets</td><td className="py-1.5 text-right">{money(r.cash_sales_net)}</td></tr>
            <tr><td className="py-1.5 text-[#5B6470]">+ Ingresos extraordinarios</td><td className="py-1.5 text-right">{money(r.cash_in)}</td></tr>
            <tr><td className="py-1.5 text-[#5B6470]">− Retiros</td><td className="py-1.5 text-right">{money(r.cash_out)}</td></tr>
            <tr className="font-semibold"><td className="py-1.5">= Efectivo esperado</td><td className="py-1.5 text-right" data-testid="result-expected">{money(r.expected_cash)}</td></tr>
            <tr className="font-semibold"><td className="py-1.5">Efectivo contado</td><td className="py-1.5 text-right" data-testid="result-counted">{money(r.counted_cash)}</td></tr>
            <tr className="font-bold"><td className="py-1.5">Diferencia</td><td className={`py-1.5 text-right ${r.diff_kind === "faltante" ? "text-[#9F1239]" : r.diff_kind === "sobrante" ? "text-[#8A5300]" : "text-[#1E7D3A]"}`} data-testid="result-diff">{money(r.cash_diff)}</td></tr>
          </tbody>
        </table>
        <div className="space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wide text-[#5B6470]">Medios electrónicos</div>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-[#5B6470]"><th className="py-1">Medio</th><th className="py-1 text-right">Sistema</th><th className="py-1 text-right">Cierre de lote</th><th className="py-1 text-right">Dif.</th></tr></thead>
            <tbody className="divide-y">
              {lotes.map(([label, l]) => (
                <tr key={label}>
                  <td className="py-1.5">{label}</td>
                  <td className="py-1.5 text-right">{money(l.system)}</td>
                  <td className="py-1.5 text-right">{l.declared === null ? <span className="text-purple-700">sin conciliar</span> : money(l.declared)}</td>
                  <td className="py-1.5 text-right">{l.diff === null ? "—" : money(l.diff)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {r.handover_diff !== null && Math.abs(r.handover_diff) >= 0.01 && (
            <p className="rounded-lg bg-[#FFF1D6] p-2 text-xs text-[#8A5300]">
              Al recibir la caja contaste {money(Math.abs(r.handover_diff))} {r.handover_diff < 0 ? "menos" : "más"} que lo que dejó el turno anterior.
            </p>
          )}
          {r.review_status === "pendiente" && (
            <p className="rounded-lg bg-[#E8F0FA] p-2 text-xs text-blue-900">Quedó registrado para que lo revise un supervisor.</p>
          )}
        </div>
      </div>
      {onDone && (
        <div className="flex flex-wrap gap-2 border-t bg-[#F7F8FA] p-4">
          <button type="button" onClick={onDone} className="rounded-md bg-[#1A5FA8] px-5 py-3 text-sm font-semibold text-white">Listo</button>
          <Link href="/cierres" className="rounded-md border px-5 py-3 text-sm font-medium">Ver resumen del día</Link>
        </div>
      )}
    </section>
  );
}

export default function CajaPage() {
  const [employee, setEmployee] = useState<ReturnType<typeof getPosEmployee>>(null);
  const isSupervisor = employee?.role === "supervisor";
  const [storeId, setStoreId] = useState("");
  const [registers, setRegisters] = useState<{ id: string; name: string }[]>([]);
  const [registerId, setRegisterId] = useState("");

  const [state, setState] = useState<CurrentState | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  // apertura
  const [mode, setMode] = useState<"nuevo" | "relevo">("nuevo");
  const [openingInput, setOpeningInput] = useState("");

  // movimiento
  const [movKind, setMovKind] = useState<"retiro" | "ingreso" | null>(null);
  const [movAmount, setMovAmount] = useState("");
  const [movReason, setMovReason] = useState("");
  const [supCode, setSupCode] = useState("");
  const [supPin, setSupPin] = useState("");

  // cierre
  const [closing, setClosing] = useState(false);
  const [countInput, setCountInput] = useState("");
  const [useDenoms, setUseDenoms] = useState(false);
  const [denoms, setDenoms] = useState<Record<number, string>>({});
  const [coins, setCoins] = useState("");
  const [debitInput, setDebitInput] = useState("");
  const [creditInput, setCreditInput] = useState("");
  const [mpInput, setMpInput] = useState("");
  const [note, setNote] = useState("");
  const [confirmStep, setConfirmStep] = useState(false);
  const [result, setResult] = useState<CloseResult | null>(null);

  useEffect(() => {
    const emp = getPosEmployee();
    setEmployee(emp);
    if (emp?.role !== "supervisor") {
      setStoreId(emp?.store_id ?? "");
      setRegisterId(emp?.register_id ?? "");
    }
  }, []);

  // Fase 5: sucursales desde la base. El supervisor arranca en la primera.
  const { stores: storeOpts } = useStores();
  const STORES = storeOpts.map((s) => ({ id: s.id, name: s.short }));
  useEffect(() => {
    if (employee?.role === "supervisor" && !storeId && storeOpts[0]) setStoreId(storeOpts[0].id);
  }, [employee, storeId, storeOpts]);

  useEffect(() => {
    if (!storeId) return;
    let alive = true;
    fetch(`/api/registers?store_id=${storeId}`, { cache: "no-store" })
      .then((r) => r.json() as Promise<{ registers?: { id: string; name: string }[] }>)
      .then((j) => {
        if (!alive) return;
        const rows = j.registers ?? [];
        setRegisters(rows);
        // El cajero queda siempre en la caja de su sesión; solo se usa el nombre.
        if (isSupervisor) setRegisterId(rows[0]?.id ?? "");
      })
      .catch(() => setRegisters([]));
    return () => {
      alive = false;
    };
  }, [isSupervisor, storeId]);

  const load = useCallback(async () => {
    if (!registerId) return;
    setLoading(true);
    try {
      const data = await api<CurrentState>(`/api/cash-shifts?register_id=${registerId}`);
      setState(data);
      setMode(data.can_relevo ? "relevo" : "nuevo");
    } catch (e) {
      toast.error((e as Error).message);
      setState(null);
    } finally {
      setLoading(false);
    }
  }, [registerId]);

  useEffect(() => {
    void load();
  }, [load]);

  const denomTotal = useMemo(() => {
    let t = 0;
    for (const d of DENOMS) t += d * (parseInt(denoms[d] ?? "", 10) || 0);
    t += parseMoneyInput(coins) ?? 0;
    return Math.round(t * 100) / 100;
  }, [denoms, coins]);

  const countedValue = useDenoms ? denomTotal : parseMoneyInput(countInput);

  function resetClose() {
    setClosing(false);
    setCountInput("");
    setDenoms({});
    setCoins("");
    setUseDenoms(false);
    setDebitInput("");
    setCreditInput("");
    setMpInput("");
    setNote("");
    setConfirmStep(false);
  }

  async function openShift() {
    const v = parseMoneyInput(openingInput);
    if (v === null) {
      toast.error(mode === "relevo" ? "Ingresá el efectivo que contaste al recibir la caja" : "Ingresá el fondo inicial (puede ser 0)");
      return;
    }
    setBusy(true);
    try {
      await api("/api/cash-shifts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "open", register_id: registerId, opening_cash: v, relevo: mode === "relevo" }),
      });
      toast.success("Caja abierta");
      setOpeningInput("");
      setResult(null);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function addMovement() {
    if (!state?.shift || !movKind) return;
    const v = parseMoneyInput(movAmount);
    if (v === null || v <= 0) return toast.error("Ingresá un importe mayor a 0");
    if (movReason.trim().length < 3) return toast.error("Indicá el motivo");
    setBusy(true);
    try {
      await api("/api/cash-shifts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "movement",
          shift_id: state.shift.id,
          kind: movKind,
          amount: v,
          reason: movReason.trim(),
          supervisor_code: supCode,
          supervisor_pin: supPin,
        }),
      });
      toast.success(movKind === "retiro" ? "Retiro registrado" : "Ingreso registrado");
      setMovKind(null);
      setMovAmount("");
      setMovReason("");
      setSupCode("");
      setSupPin("");
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function closeShift() {
    if (!state?.shift) return;
    if (countedValue === null) return toast.error("Ingresá el efectivo contado");
    if (!confirmStep) {
      setConfirmStep(true);
      return;
    }
    setBusy(true);
    try {
      const data = await api<{ result: CloseResult }>("/api/cash-shifts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "close",
          shift_id: state.shift.id,
          counted_cash: countedValue,
          declared_debit: debitInput.trim() || null,
          declared_credit: creditInput.trim() || null,
          declared_mp: mpInput.trim() || null,
          note: note.trim() || null,
        }),
      });
      setResult(data.result);
      resetClose();
      await load();
    } catch (e) {
      toast.error((e as Error).message);
      setConfirmStep(false);
    } finally {
      setBusy(false);
    }
  }

  const registerName = registers.find((r) => r.id === registerId)?.name;
  const storeName = STORES.find((s) => s.id === storeId)?.name ?? "Sucursal";

  return (
    <div className="mx-auto max-w-3xl space-y-5 p-3 sm:p-4">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Caja</h1>
          <p className="text-sm text-[#5B6470]">
            {storeName}
            {registerName ? ` · ${registerName}` : ""}
            {employee?.name ? ` · ${employee.name}` : ""}
          </p>
        </div>
        {isSupervisor && (
          <div className="flex gap-2">
            <select aria-label="Sucursal" className="rounded-md border px-3 py-2 text-sm" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              {STORES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <select aria-label="Caja" className="rounded-md border px-3 py-2 text-sm" value={registerId} onChange={(e) => setRegisterId(e.target.value)}>
              {registers.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            <Link href="/caja/turnos" className="rounded-md border px-3 py-2 text-sm">Revisar turnos</Link>
          </div>
        )}
      </header>

      {!registerId && !isSupervisor && (
        <div className="rounded-md border border-[#F0C46C] bg-[#FFF1D6] p-4 text-sm text-[#8A5300]">
          Tu sesión no tiene una caja asignada. Salí e ingresá de nuevo.
        </div>
      )}

      {loading && !state && <div className="rounded-md border p-6 text-sm text-[#5B6470]">Cargando…</div>}

      {result && <ResultCard r={result} onDone={() => setResult(null)} />}

      {/* ===== Sin turno abierto: apertura ===== */}
      {state && !state.shift && !result && (
        <section className="space-y-4 rounded-lg border bg-white p-5" data-testid="open-form">
          <div>
            <h2 className="text-lg font-semibold">Abrir caja</h2>
            <p className="text-sm text-[#5B6470]">Contá el efectivo que hay en la caja antes de empezar a vender.</p>
          </div>
          {state.legacy_open && (
            <p className="rounded-lg bg-[#F7F8FA] p-2 text-xs text-[#5B6470]">
              Hay un turno viejo abierto sin responsable en esta caja. Al abrir se cierra automáticamente y queda registrado.
            </p>
          )}
          {state.can_relevo && (
            <div className="grid gap-2 sm:grid-cols-2">
              <button type="button" onClick={() => setMode("relevo")} className={`rounded-md border p-3 text-left text-sm ${mode === "relevo" ? "border-[#1A5FA8] bg-[#1A5FA8] text-white" : "bg-white"}`}>
                <div className="font-semibold">Recibo la caja del turno anterior</div>
                <div className="opacity-75">Cambio de cajero: la plata queda en la caja.</div>
              </button>
              <button type="button" onClick={() => setMode("nuevo")} className={`rounded-md border p-3 text-left text-sm ${mode === "nuevo" ? "border-[#1A5FA8] bg-[#1A5FA8] text-white" : "bg-white"}`}>
                <div className="font-semibold">Abro con fondo nuevo</div>
                <div className="opacity-75">La caja se vació al cerrar el turno anterior.</div>
              </button>
            </div>
          )}
          <MoneyInput
            id="opening-cash"
            big
            autoFocus
            label={mode === "relevo" ? "Efectivo que recibís (contalo)" : "Fondo inicial contado"}
            hint={mode === "relevo" ? "Contalo vos: no se muestra lo que contó el turno anterior." : "Si la caja arranca vacía, poné 0."}
            value={openingInput}
            onChange={setOpeningInput}
          />
          <button type="button" disabled={busy} onClick={() => void openShift()} className="w-full rounded-md bg-[#1E7D3A] py-4 text-lg font-semibold text-white disabled:opacity-50">
            {busy ? "Abriendo…" : "Abrir caja"}
          </button>
          {state.last_closed && (
            <details className="text-sm">
              <summary className="cursor-pointer text-[#5B6470]">Ver mi último cierre ({timeAR(state.last_closed.closed_at)})</summary>
              <div className="mt-3"><ResultCard r={state.last_closed} /></div>
            </details>
          )}
        </section>
      )}

      {/* ===== Turno abierto ===== */}
      {state?.shift && !closing && (
        <>
          <section className="rounded-lg border border-[#B9DFC4] bg-[#E6F4EA] p-5" data-testid="shift-open">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wide text-[#1E7D3A]">Caja abierta</div>
                <div className="text-lg font-semibold text-emerald-950">
                  Desde las {timeAR(state.shift.opened_at)}{state.shift.opened_by_name ? ` · ${state.shift.opened_by_name}` : ""}
                </div>
                <div className="text-sm text-[#1E7D3A]">
                  {state.shift.is_relevo ? "Recibida del turno anterior con " : "Fondo inicial "}
                  <b>{money(state.shift.opening_cash)}</b>
                </div>
              </div>
              <button type="button" onClick={() => { setClosing(true); setResult(null); }} className="rounded-md bg-[#1A5FA8] px-6 py-4 text-base font-semibold text-white">
                Cerrar caja
              </button>
            </div>
            {isSupervisor && state.live && (
              <div className="mt-3 rounded-lg bg-white/70 p-2 text-xs text-[#3B424B]">
                Solo supervisor · esperado ahora: <b>{money(state.live.expected_cash)}</b> ({state.live.sales_count} ventas)
              </div>
            )}
          </section>

          <section className="space-y-3 rounded-lg border bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">Movimientos de efectivo</h2>
              <div className="flex gap-2">
                <button type="button" onClick={() => setMovKind("retiro")} className="rounded-md border px-4 py-2 text-sm font-medium">− Retiro</button>
                <button type="button" onClick={() => setMovKind("ingreso")} className="rounded-md border px-4 py-2 text-sm font-medium">+ Ingreso</button>
              </div>
            </div>
            {movKind && (
              <div className="space-y-3 rounded-md border bg-[#F7F8FA] p-4" data-testid="movement-form">
                <div className="font-medium">{movKind === "retiro" ? "Retiro de efectivo" : "Ingreso extraordinario de efectivo"}</div>
                <MoneyInput id="mov-amount" label="Importe" value={movAmount} onChange={setMovAmount} autoFocus />
                <label className="block text-sm">
                  <span className="mb-1 block font-medium text-[#3B424B]">Motivo</span>
                  <input className="w-full rounded-md border px-3 py-3" value={movReason} onChange={(e) => setMovReason(e.target.value)} maxLength={200}
                    placeholder={movKind === "retiro" ? "Ej.: pago a proveedor, a caja fuerte" : "Ej.: cambio traído del banco"} />
                </label>
                <div className="flex flex-wrap gap-2">
                  {(movKind === "retiro" ? ["Pago a proveedor", "A caja fuerte", "Gastos varios"] : ["Cambio", "Reposición de fondo"]).map((t) => (
                    <button key={t} type="button" onClick={() => setMovReason(t)} className="rounded-full border bg-white px-3 py-1 text-xs">{t}</button>
                  ))}
                </div>
                {!isSupervisor && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    <label className="text-sm"><span className="mb-1 block font-medium text-[#3B424B]">Código supervisor</span>
                      <input className="w-full rounded-md border px-3 py-3" value={supCode} onChange={(e) => setSupCode(e.target.value)} autoComplete="off" />
                    </label>
                    <label className="text-sm"><span className="mb-1 block font-medium text-[#3B424B]">PIN supervisor</span>
                      <input type="password" inputMode="numeric" className="w-full rounded-md border px-3 py-3" value={supPin} onChange={(e) => setSupPin(e.target.value)} autoComplete="off" />
                    </label>
                  </div>
                )}
                <div className="flex gap-2">
                  <button type="button" disabled={busy} onClick={() => void addMovement()} className="rounded-md bg-[#1A5FA8] px-5 py-3 text-sm font-semibold text-white disabled:opacity-50">Registrar</button>
                  <button type="button" onClick={() => setMovKind(null)} className="rounded-md border px-5 py-3 text-sm">Cancelar</button>
                </div>
              </div>
            )}
            {state.shift.movements.length === 0 ? (
              <p className="text-sm text-[#5B6470]">Sin retiros ni ingresos en este turno.</p>
            ) : (
              <ul className="divide-y text-sm">
                {state.shift.movements.map((m) => (
                  <li key={m.id} className="flex items-center justify-between py-2">
                    <div>
                      <span className={`font-medium ${m.kind === "retiro" ? "text-[#9F1239]" : "text-[#1E7D3A]"}`}>{m.kind === "retiro" ? "Retiro" : "Ingreso"}</span>
                      {" · "}{m.reason}
                      <div className="text-xs text-[#5B6470]">{timeAR(m.created_at)} · {m.employee_name ?? "—"}{m.authorized_by_name ? ` · autorizó ${m.authorized_by_name}` : ""}</div>
                    </div>
                    <div className="font-semibold">{m.kind === "retiro" ? "−" : "+"}{money(m.amount)}</div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      {/* ===== Cierre con conteo ciego ===== */}
      {state?.shift && closing && (
        <section className="space-y-5 rounded-lg border bg-white p-5" data-testid="close-form">
          <div>
            <h2 className="text-lg font-semibold">Cerrar caja</h2>
            <p className="text-sm text-[#5B6470]">
              Contá todo el efectivo de la caja (billetes y monedas, incluido el fondo). El sistema te muestra cuánto debía haber recién después de confirmar.
            </p>
          </div>

          <div className="flex gap-2 text-sm">
            <button type="button" onClick={() => setUseDenoms(false)} className={`rounded-full border px-3 py-1 ${!useDenoms ? "bg-[#1A5FA8] text-white" : ""}`}>Total</button>
            <button type="button" onClick={() => setUseDenoms(true)} className={`rounded-full border px-3 py-1 ${useDenoms ? "bg-[#1A5FA8] text-white" : ""}`}>Contar por billetes</button>
          </div>

          {!useDenoms ? (
            <MoneyInput id="counted-cash" big autoFocus label="Efectivo contado" value={countInput} onChange={(v) => { setCountInput(v); setConfirmStep(false); }} />
          ) : (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {DENOMS.map((d) => (
                  <label key={d} className="rounded-md border p-2 text-xs">
                    <span className="block text-[#5B6470]">${d.toLocaleString("es-AR")}</span>
                    <input inputMode="numeric" className="w-full text-lg outline-none" placeholder="0" value={denoms[d] ?? ""}
                      onChange={(e) => { setDenoms({ ...denoms, [d]: e.target.value.replace(/\D/g, "") }); setConfirmStep(false); }} />
                  </label>
                ))}
              </div>
              <MoneyInput id="coins" label="Monedas (total)" value={coins} onChange={(v) => { setCoins(v); setConfirmStep(false); }} />
              <div className="rounded-md bg-[#F3F4F6] p-3 text-lg font-semibold">Total contado: {money(denomTotal)}</div>
            </div>
          )}

          <details className="rounded-md border p-3">
            <summary className="cursor-pointer text-sm font-medium">Cierre de lote de tarjetas y Mercado Pago (si lo tenés)</summary>
            <p className="mt-2 text-xs text-[#5B6470]">Copiá el total del comprobante del posnet y de Mercado Pago. Si no lo tenés, dejalo vacío: el supervisor lo concilia después.</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <MoneyInput id="lote-debit" label="Débito" value={debitInput} onChange={setDebitInput} />
              <MoneyInput id="lote-credit" label="Crédito" value={creditInput} onChange={setCreditInput} />
              <MoneyInput id="lote-mp" label="Mercado Pago" value={mpInput} onChange={setMpInput} />
            </div>
          </details>

          <label className="block text-sm">
            <span className="mb-1 block font-medium text-[#3B424B]">Nota (opcional)</span>
            <input className="w-full rounded-md border px-3 py-3" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
          </label>

          {confirmStep && countedValue !== null && (
            <div className="rounded-md border border-[#F0C46C] bg-[#FFF1D6] p-3 text-sm text-[#8A5300]" data-testid="confirm-step">
              ¿Confirmás que contaste <b>{money(countedValue)}</b>? Después de confirmar no se puede cambiar.
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy || countedValue === null} onClick={() => void closeShift()}
              className="flex-1 rounded-md bg-[#1A5FA8] py-4 text-base font-semibold text-white disabled:opacity-50">
              {busy ? "Cerrando…" : confirmStep ? "Sí, cerrar la caja" : "Confirmar conteo"}
            </button>
            <button type="button" onClick={resetClose} className="rounded-md border px-5 py-4 text-sm">Volver</button>
          </div>
        </section>
      )}
    </div>
  );
}
