"use client";

import React, { useState, useEffect, useRef, useMemo } from "react";
import Icon from "@/app/_components/ui/Icon";
import { formatARS, formatNumberAR, splitARS } from "@/lib/format";
import { shortStoreName } from "@/lib/storeNames";
import toast from "react-hot-toast";
import ConfirmSaleButton from "@/components/ConfirmSaleButton";
import { useRouter } from "next/navigation";
import { getPosEmployee, isOfflineSession, clearOfflineSessionFlag, logoutPos, cacheStores, getCachedStores, cacheRegisters, getCachedRegisters, type PosEmployee } from "@/lib/posSession";
import { ensureSession, saveOfflineCredential, clearPersistedReauth } from "@/lib/offlineAuth";
import { isMobileViewport, isStandalonePwa } from "@/lib/useIsMobile";
import { addToQueue, getFailedQueue, retryFailedSale, discardFailedSale, type FailedSale } from "@/lib/offlineQueue";
import { warmCache, searchCachedProducts, mergeIntoCachedProducts, initProductCache, getCacheSavedAt, getCachedProducts } from "@/lib/productCache";
import { warmPluMap, findOfflineByPlu } from "@/lib/pluMap";
import { useOnlineSync } from "@/lib/useOnlineSync";
import OfflineSyncPanel from "@/components/OfflineSyncPanel";
import CashShiftBanner from "@/app/_components/CashShiftBanner";
import { getHolds, saveHold, removeHold, toHoldItem, fromHoldItem, type Hold } from "@/app/ventas/lib/hold";
import { collectRemovedLines, restoreRemovedLines, type RemovedLine } from "@/app/ventas/lib/cartUndo";
import { isUnpricedLine, unpricedMessage } from "@/lib/unpricedItems";

type Store = { id: string; name: string };

type ProductRow = {
  id: string;
  name: string;
  sku: string | null;
  price: number | null;

  // OFERTAS (vienen del RPC products_with_stock)
  effective_price?: number | null;
  has_offer?: boolean | null;
  offer_type?: string | null;
  offer_value?: number | null;
  qty_buy?: number | null;
  qty_pay?: number | null;

  // PESABLES
  is_weighted?: boolean | null;

  // (opcional) si el RPC devuelve stock
  stock?: number | null;
  active?: boolean | null;
};

type CartItem = {
  product_id: string;
  lineId?: string;      // único por línea; para balanza permite varias líneas del mismo producto
  name: string;
  sku: string | null;
  qty: number;
  unit_price: number;
  base_unit_price?: number;
  has_offer?: boolean;
  is_weighted?: boolean;
  is_balanza?: boolean; // precio viene de la etiqueta de balanza, qty siempre 1
  qty_buy?: number;
  qty_pay?: number;
  promo_pct?: number; // % de descuento en la 2da unidad (second_unit_pct)
};

// Misma fórmula que confirm_sale_with_stock y /api/pos/confirm: unidades
// facturadas → precio blended redondeado a 2 decimales. Se recalcula acá solo
// para que el cajero vea el importe real antes de confirmar; el servidor es
// quien manda a la hora de cobrar.
function promoUnitPrice(
  qty: number,
  basePrice: number,
  promo: { qty_buy?: number | null; qty_pay?: number | null; promo_pct?: number | null } | null | undefined
): number {
  if (!promo || !qty || qty <= 0) return basePrice;

  if (promo.qty_buy && promo.qty_pay) {
    // nxm: llevá qty_buy, pagá qty_pay
    const fullGroups = Math.floor(qty / promo.qty_buy);
    const remainder = qty - fullGroups * promo.qty_buy;
    const billedUnits = fullGroups * promo.qty_pay + remainder;
    return round2((billedUnits * basePrice) / qty);
  }

  if (promo.qty_buy === 2 && promo.promo_pct) {
    // second_unit_pct: pares de 2, la 2da unidad de cada par con descuento
    const fullGroups = Math.floor(qty / 2);
    const remainder = qty - fullGroups * 2;
    const billedUnits = fullGroups * (2 - promo.promo_pct / 100) + remainder;
    return round2((billedUnits * basePrice) / qty);
  }

  return basePrice;
}

function cartItemForConfirm(it: CartItem): {
  product_id: string;
  name: string;
  qty: number;
  unit_price: number;
  base_unit_price?: number;
  source?: "scale_barcode";
} {
  const isWeighted = Boolean(it.is_weighted);
  const isScaleBarcode = Boolean(it.is_balanza);

  return {
    product_id: it.product_id,
    name: it.name,
    qty: isWeighted && !isScaleBarcode ? it.qty / 1000 : it.qty,
    unit_price: it.unit_price,
    base_unit_price: it.base_unit_price ?? it.unit_price,
    source: isScaleBarcode ? "scale_barcode" : undefined,
  };
}

type PaymentMethod =
  | "efectivo"
  | "debito"
  | "credito"
  | "mp"
  | "cuenta_corriente"
  | "mixto";

// El negocio no acepta crédito ni cuenta corriente como métodos de pago (2026-07).
// La lógica de fondo (cierres, reportes, validación del server) sigue soportando
// estos métodos por si se reactivan o por ventas históricas — esto solo oculta
// las opciones en el selector del cajero. Poner en `true` para reactivar.
const MOSTRAR_CREDITO_CUENTA_CORRIENTE = false;

// ===== helpers UI (A) =====
function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function HighlightText({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;

  const re = new RegExp(`(${escapeRegExp(q)})`, "ig");
  const parts = text.split(re);

  return (
    <>
      {parts.map((p, i) => {
        const isHit = re.test(p);
        re.lastIndex = 0;
        return isHit ? (
          <mark key={i} className="rounded px-1 bg-red-100 text-red-900">
            {p}
          </mark>
        ) : (
          <span key={i}>{p}</span>
        );
      })}
    </>
  );
}

function paymentLabel(m: PaymentMethod) {
  switch (m) {
    case "efectivo":
      return "Efectivo";
    case "debito":
      return "Débito";
    case "credito":
      return "Crédito";
    case "mp":
      return "Mercado Pago";
    case "cuenta_corriente":
      return "Cuenta corriente";
    case "mixto":
      return "Mixto";
    default:
      return m;
  }
}

// Cuánto dura el aviso "Quitaste X · Deshacer" al quitar un ítem del carrito.
const UNDO_REMOVE_MS = 6000;

function round2(n: number) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

// Detecta EAN-13 de balanza: primer dígito "2", 13 dígitos total.
// Retorna PLU (5 dígitos tal cual, ej "00009") y precio en pesos.
function parseBalanzaBarcode(code: string): { plu: string; price: number } | null {
  if (code.length !== 13 || code[0] !== "2") return null;
  const plu = code.substring(1, 6);            // dígitos 2-6
  const priceRaw = parseInt(code.substring(6, 11), 10); // dígitos 7-11
  if (!Number.isFinite(priceRaw)) return null;
  const price = priceRaw / 10;                 // 37800 → $3780.00
  return { plu, price };
}

// ── Tipos y utilidades para ventas recientes / anulación desde POS ──────────

type SaleItem = {
  product_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  qty_buy?: number | null;
  qty_pay?: number | null;
  promo_pct?: number | null;
  source?: string | null;
};

type RecentSale = {
  id: string;
  created_at: string;
  total: number;
  method: string;
  status: string;
  voided_at: string | null;
  total_paid: number | null;
  cash_change: number | null;
};

function formatSaleTime(iso: string) {
  return new Date(iso).toLocaleTimeString("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

type PosVoidModalProps = {
  sale: RecentSale;
  storeName: string;
  onClose: () => void;
  onVoided: () => void;
};

function PosVoidModal({ sale, storeName, onClose, onVoided }: PosVoidModalProps) {
  const [supervisorCode, setSupervisorCode] = useState("");
  const [pin, setPin] = useState("");
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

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
      toast.success("Venta anulada");
      onVoided();
    } catch {
      setError("Error de conexión. Intentá de nuevo.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
        <h2 className="text-lg font-semibold mb-1">Anular venta</h2>
        <p className="text-sm text-neutral-500 mb-4">
          Esta acción devuelve el stock y marca la venta como anulada. No se puede deshacer.
        </p>
        <div className="rounded-xl border bg-neutral-50 p-3 mb-4 text-sm space-y-1">
          <div className="text-neutral-500 text-xs">Venta a anular</div>
          <div className="font-medium">{formatSaleTime(sale.created_at)}</div>
          <div className="text-neutral-600">{storeName} · <span className="num">{formatARS(sale.total)}</span></div>
        </div>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="text-sm font-medium text-neutral-700 block mb-1">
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
            <label className="text-sm font-medium text-neutral-700 block mb-1">
              PIN supervisor
            </label>
            <input
              ref={inputRef}
              type="password"
              inputMode="numeric"
              value={pin}
              onChange={(e) => { setPin(e.target.value); setError(null); }}
              className="w-full rounded-lg border px-3 py-2 text-lg tracking-widest text-center"
              placeholder="••••"
              disabled={loading}
              maxLength={10}
              autoComplete="off"
            />
          </div>
          <div>
            <label className="text-sm font-medium text-neutral-700 block mb-1">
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
            <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">{error}</p>
          )}
          <div className="flex gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="flex-1 rounded-lg border px-4 py-2 text-sm font-medium hover:bg-neutral-50 disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={loading || !supervisorCode.trim() || !pin.trim() || !reason.trim()}
              className="flex-1 rounded-lg bg-red-600 text-white px-4 py-2 text-sm font-medium hover:bg-red-700 disabled:opacity-50"
            >
              {loading ? "Anulando…" : "Confirmar anulación"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Modal peso pesables ────────────────────────────────────────────────────────

function WeightModal({
  productName,
  pricePerKg,
  defaultGrams,
  label,
  onConfirm,
  onCancel,
}: {
  productName: string;
  pricePerKg: number;
  defaultGrams: number;
  label: string;
  onConfirm: (grams: number) => void;
  onCancel: () => void;
}) {
  const [gramsStr, setGramsStr] = useState(String(defaultGrams));
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const grams = Number(gramsStr.replace(",", "."));
  const valid = Number.isFinite(grams) && grams > 0;
  const price = valid ? (grams / 1000) * pricePerKg : null;

  function handleConfirm() {
    if (!valid) { toast.error("Ingresá una cantidad mayor a 0"); return; }
    onConfirm(grams);
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}
    >
      <div className="w-full max-w-xs rounded-2xl bg-white p-6 shadow-2xl">
        <h2 className="mb-1 text-lg font-semibold">{label}</h2>
        <p className="mb-4 truncate text-sm text-neutral-500">{productName}</p>
        <input
          ref={inputRef}
          type="number"
          inputMode="decimal"
          min="1"
          step="1"
          value={gramsStr}
          onChange={(e) => setGramsStr(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); handleConfirm(); }
            if (e.key === "Escape") { e.preventDefault(); onCancel(); }
          }}
          className="mb-2 w-full rounded-xl border border-neutral-300 px-4 py-3 text-center text-2xl font-bold"
          placeholder="Gramos"
        />
        <p className="mb-4 min-h-[1.5rem] text-center text-sm text-neutral-500">
          {price !== null ? (
            <>
              <span className="font-semibold text-neutral-800 num">{formatARS(price)}</span>
              {" · "}{grams} g a {formatARS(pricePerKg)} el kg
            </>
          ) : (
            <span className="text-red-500">Ingresá una cantidad mayor a 0</span>
          )}
        </p>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[44px] flex-1 rounded-xl border border-neutral-300 py-3 text-sm font-medium"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!valid}
            className="min-h-[44px] flex-[2] rounded-xl bg-green-600 py-3 text-sm font-semibold text-white disabled:bg-neutral-300"
          >
            {label}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── POS Principal ─────────────────────────────────────────────────────────────

export default function VentasPage() {
  const quickMode = false;
  const router = useRouter();

  // posEmployeeRef: readable synchronously by effects (after the login effect runs first).
  // posEmployee state: drives JSX conditionals — initialized null so server and client
  // first-render produce identical HTML, avoiding hydration mismatch (#418).
  const posEmployeeRef = useRef<PosEmployee | null>(null);
  const [posEmployee, setPosEmployee] = useState<PosEmployee | null>(null);
  const [offlineSession, setOfflineSession] = useState(false);

  useEffect(() => {
    const emp = getPosEmployee();
    posEmployeeRef.current = emp;
    if (!emp) {
      router.replace("/pos-login");
      return;
    }
    setOfflineSession(isOfflineSession());
    // Supervisor abriendo la PWA instalada en el celular: no hay barra de
    // direcciones en standalone, así que este /ventas solo puede ser el
    // arranque en frío por start_url, nunca una navegación manual — mandarlo
    // a su panel de inicio. En una pestaña de navegador normal (no standalone)
    // queda intacta la navegación manual a /ventas.
    if (emp.role === "supervisor" && isMobileViewport() && isStandalonePwa()) {
      router.replace("/inicio");
      return;
    }
    setPosEmployee(emp);
  }, [router]);

  // ================= ROLES POS =================
  type Role = "cajero" | "supervisor";

  const [role, setRole] = useState<Role>(() => {
    if (typeof window === "undefined") return "cajero";
    return (localStorage.getItem("pos_role") as Role) || "cajero";
  });

  useEffect(() => {
    if (typeof window !== "undefined") localStorage.setItem("pos_role", role);
  }, [role]);

  const [showPin, setShowPin] = useState(false);
  const [pinInput, setPinInput] = useState("");
  const pendingActionRef = useRef<null | (() => void)>(null);

  function requireSupervisor(action: () => void) {
    if (role === "supervisor") return action();
    pendingActionRef.current = action;
    setPinInput("");
    setShowPin(true);
  }

  async function submitPin() {
    try {
      const res = await fetch("/api/employee/verify-supervisor-pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: pinInput }),
      });
      const json = await res.json().catch(() => ({ ok: false }));
      if (json.ok) {
        setRole("supervisor");
        setShowPin(false);
        const fn = pendingActionRef.current;
        pendingActionRef.current = null;
        if (fn) fn();
      } else {
        toast.error("PIN incorrecto");
        setPinInput("");
      }
    } catch {
      toast.error("Error verificando PIN");
      setPinInput("");
    }
  }

  function cancelSale() {
    clearPendingUndo();
    setItems([]);
    setSearch("");
    setResults([]);
    setPaymentMethod("efectivo");
    setCashGivenStr("");
    setDebitAmount(0);
    setCreditAmount(0);
    setMpAmount(0);
    setAccountAmount(0);
    setNotes("");
    setShowNotes(false);
    setShowCancelConfirm(false);
    setTimeout(() => searchInputRef.current?.focus(), 0);
  }

  function holdCart() {
    if (items.length === 0) { toast.error("El carrito está vacío."); return; }
    clearPendingUndo();
    saveHold(items.map(toHoldItem), total, selectedRegisterId);
    setHolds(getHolds(selectedRegisterId));
    setItems([]);
    setSearch("");
    setResults([]);
  }

  function resumeHold(hold: Hold) {
    if (items.length > 0) {
      if (!window.confirm("Hay productos en el carrito. ¿Querés reemplazarlo con la venta en espera?")) return;
    }
    clearPendingUndo();
    setItems(hold.items.map((it, index) => fromHoldItem(it, hold.id, index)));
    removeHold(hold.id);
    setHolds(getHolds(selectedRegisterId));
    setShowHolds(false);
  }

  function deleteHold(id: string) {
    removeHold(id);
    setHolds(getHolds(selectedRegisterId));
  }

  async function loadRecentSales() {
    if (!selectedRegisterId) return;
    try {
      setRecentSalesLoading(true);
      let res = await fetch(
        `/api/sales/recent?register_id=${selectedRegisterId}`,
        { cache: "no-store" }
      );
      // 401 con sesión offline activa: probablemente la cookie real todavía no
      // llegó (misma carrera que el sync de ventas). Esperar a ensureSession()
      // y reintentar una vez antes de mostrarle un error al cajero.
      if (res.status === 401 && isOfflineSession()) {
        const result = await ensureSession();
        if (result === "ok") {
          setOfflineSession(false);
          res = await fetch(
            `/api/sales/recent?register_id=${selectedRegisterId}`,
            { cache: "no-store" }
          );
        } else if (result === "needs_pin") {
          // Sin credenciales para reintentar en silencio: mostrar el modal de
          // PIN y dejar que el mensaje de error de abajo explique por qué
          // todavía no se pudo cargar (el submit del modal reintenta esto).
          setShowPinPrompt(true);
        }
      }
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? "Error");
      setExpandedSaleId(null);
      setSaleItemsCache({});
      setRecentSales(
        (json.data ?? []).map((r: any) => ({
          id: r.id,
          created_at: r.created_at,
          total: Number(r.total ?? 0),
          method: r.payment?.method ?? "desconocido",
          status: r.status ?? "confirmed",
          voided_at: r.payment?.voided_at ?? null,
          total_paid: r.payment?.total_paid != null ? Number(r.payment.total_paid) : null,
          cash_change: r.payment?.change != null ? Number(r.payment.change) : null,
        }))
      );
    } catch {
      toast.error("No se pudieron cargar las ventas recientes");
    } finally {
      setRecentSalesLoading(false);
    }
  }

  // Último recurso del gate de sesión: ni la memoria ni el respaldo cifrado
  // de offlineAuth.ts tenían con qué reautenticar en silencio. Repite el
  // mismo POST que hace trySilentReauth(), pero con el código+PIN que el
  // cajero tipea ahora mismo.
  async function submitPinPrompt(e: React.FormEvent) {
    e.preventDefault();
    setPinPromptLoading(true);
    setPinPromptError(null);
    try {
      const res = await fetch("/api/employee/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: pinPromptCode, pin: pinPromptPin }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPinPromptError(json?.error ?? "Código o PIN incorrecto");
        return;
      }
      // Cookie real conseguida: ya no hace falta ningún respaldo de re-login.
      clearPersistedReauth();
      clearOfflineSessionFlag();
      setOfflineSession(false);
      setShowPinPrompt(false);
      setPinPromptPin("");
      // Refresca el hash offline por si el PIN cambió desde el último login
      // online — mantiene vivo el login de emergencia para la próxima caída.
      void saveOfflineCredential(pinPromptCode, pinPromptPin, json.employee);
      void sync();
    } finally {
      setPinPromptLoading(false);
    }
  }

  async function toggleSaleExpand(id: string) {
    if (expandedSaleId === id) { setExpandedSaleId(null); return; }
    setExpandedSaleId(id);
    if (saleItemsCache[id]) return;
    try {
      setSaleItemsLoading(id);
      const res = await fetch(`/api/sales/items?sale_id=${id}`, { cache: "no-store" });
      const json = await res.json();
      setSaleItemsCache((prev) => ({ ...prev, [id]: json.data ?? [] }));
    } catch {
      setSaleItemsCache((prev) => ({ ...prev, [id]: [] }));
    } finally {
      setSaleItemsLoading(null);
    }
  }

  function lockSupervisor() {
    setRole("cajero");
    if (typeof window !== "undefined") localStorage.removeItem("pos_role");
  }

  // ================= D) MODO CAJERO RÁPIDO =================

  // --- Scanner de código de barras ---
  const scannerBufferRef = useRef("");
  const scannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // --- Beep ---
  const audioCtxRef = useRef<AudioContext | null>(null);

  function playBeep(freq = 880, ms = 80, volume = 0.12) {
    try {
      const AudioCtx =
        (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;

      if (!audioCtxRef.current) audioCtxRef.current = new AudioCtx();
      const ctx = audioCtxRef.current;
      if (!ctx) return;

      if (ctx.state === "suspended") void ctx.resume();

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "square";
      osc.frequency.value = freq;

      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(volume, ctx.currentTime + 0.01);
      gain.gain.exponentialRampToValueAtTime(
        0.0001,
        ctx.currentTime + ms / 1000
      );

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start();
      osc.stop(ctx.currentTime + ms / 1000 + 0.02);
    } catch (e) {
      console.error("beep error", e);
    }
  }

  async function handleBalanzaBarcode(plu: string, price: number) {
    const pluInt = String(parseInt(plu, 10)); // "00009" → "9"
    try {
      // Fase 6A: sin conexión (o si la consulta falla) se usa la lista de PLU guardada en la caja.
      let json: { product?: { id: string; name: string; sku: string | null } | null };
      const offlineLookup = () => ({ product: findOfflineByPlu(pluInt, selectedStoreId ? getCachedProducts(selectedStoreId) : null) });
      if (!isOnlineRef.current) {
        json = offlineLookup();
      } else {
        try {
          const res = await fetch(`/api/products/by-plu?plu=${encodeURIComponent(pluInt)}`);
          json = res.ok ? await res.json() : offlineLookup();
        } catch {
          json = offlineLookup();
        }
      }
      if (!json.product) {
        toast.error("Producto no encontrado. Configurá el PLU en el catálogo");
        setTimeout(() => searchInputRef.current?.focus(), 0);
        return;
      }
      const p = json.product;
      const lineId = `${p.id}:${Date.now()}`;
      setItems((prev) => [
        ...prev,
        {
          product_id: p.id,
          lineId,
          name: p.name,
          sku: p.sku ?? null,
          qty: 1,
          unit_price: price,
          base_unit_price: price,
          has_offer: false,
          is_balanza: true,
        },
      ]);
      flashLastAdded(lineId);
      playBeep(880, 100, 0.15);
      toast.success(`${p.name} — ${formatARS(price)}`);
    } catch {
      toast.error("Error buscando producto de balanza");
    }
    setTimeout(() => searchInputRef.current?.focus(), 0);
  }

  // refs foco
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const cashInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    searchInputRef.current?.focus();
  }, []);

  // unlock audio
  useEffect(() => {
    const unlock = () => {
      playBeep(440, 20, 0.001);
      window.removeEventListener("keydown", unlock);
      window.removeEventListener("mousedown", unlock);
      window.removeEventListener("touchstart", unlock);
    };

    window.addEventListener("keydown", unlock);
    window.addEventListener("mousedown", unlock);
    window.addEventListener("touchstart", unlock);

    return () => {
      window.removeEventListener("keydown", unlock);
      window.removeEventListener("mousedown", unlock);
      window.removeEventListener("touchstart", unlock);
    };
  }, []);

  // =========================
  // C) FRANJA "ÚLTIMA VENTA"
  // =========================
  // A diferencia del viejo overlay, esta franja NO se autocierra por tiempo:
  // queda visible (para que el cajero tenga el vuelto a mano si se distrajo)
  // hasta que arranca la venta siguiente — se limpia en flashLastAdded, que
  // corre cada vez que se agrega el primer producto de un carrito nuevo.
  const [saleFeedback, setSaleFeedback] = useState<null | {
    total: number;
    totalPaid: number;
    method: PaymentMethod;
    change: number;
    items: number;
    at: number;
    saleId?: string | null;
  }>(null);

  const confirmLockRef = useRef(false);

  function showSaleFeedback(payload: {
    total: number;
    totalPaid: number;
    method: PaymentMethod;
    change: number;
    items: number;
    saleId?: string | null;
  }) {
    setSaleFeedback({ ...payload, at: Date.now() });
    confirmLockRef.current = true;

    setTimeout(() => {
      confirmLockRef.current = false;
    }, 650);
  }

  // =========================
  // DATA
  // =========================
  const [stores, setStores] = useState<Store[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string | null>(null);

  const [registers, setRegisters] = useState<{ id: string; name: string }[]>(
    []
  );
  const [selectedRegisterId, setSelectedRegisterId] = useState<string | null>(
    null
  );

  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<ProductRow[]>([]);
  const [selectedResultIdx, setSelectedResultIdx] = useState(-1);
  const resultItemRefs = useRef<(HTMLDivElement | null)[]>([]);
  // true solo cuando el usuario usó ↑/↓ o hover para elegir un resultado
  const hasNavigatedRef = useRef(false);
  const [items, setItems] = useState<CartItem[]>([]);
  // "Deshacer" al quitar ítems: último quitado (un solo nivel) + id del aviso.
  // itemsRef da el carrito actual a quien quita desde un closure viejo (modal de gramos).
  const itemsRef = useRef<CartItem[]>([]);
  useEffect(() => { itemsRef.current = items; }, [items]);
  const pendingUndoRef = useRef<{ lines: RemovedLine<CartItem>[]; toastId: string } | null>(null);
  // Resalta unos segundos la fila del último producto agregado, para que el
  // cajero confirme de un vistazo que el escaneo entró bien.
  const [lastAddedKey, setLastAddedKey] = useState<string | null>(null);
  const lastAddedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cartRowRefs = useRef<Record<string, HTMLTableRowElement | null>>({});
  const [holds, setHolds] = useState<Hold[]>([]);
  const [showHolds, setShowHolds] = useState(false);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [showRecentSales, setShowRecentSales] = useState(false);
  const [recentSales, setRecentSales] = useState<RecentSale[]>([]);
  const [recentSalesLoading, setRecentSalesLoading] = useState(false);
  const [showFailedSales, setShowFailedSales] = useState(false);
  const [showOfflinePanel, setShowOfflinePanel] = useState(false);
  const [failedSales, setFailedSales] = useState<FailedSale[]>([]);
  // Último recurso cuando ensureSession() no tiene con qué reautenticar en
  // silencio (ni memoria ni respaldo cifrado): pedirle el PIN al cajero.
  const [showPinPrompt, setShowPinPrompt] = useState(false);
  const [pinPromptCode, setPinPromptCode] = useState("");
  const [pinPromptPin, setPinPromptPin] = useState("");
  const [pinPromptLoading, setPinPromptLoading] = useState(false);
  const [pinPromptError, setPinPromptError] = useState<string | null>(null);
  const [voidTarget, setVoidTarget] = useState<RecentSale | null>(null);
  const [expandedSaleId, setExpandedSaleId] = useState<string | null>(null);
  const [saleItemsCache, setSaleItemsCache] = useState<Record<string, SaleItem[]>>({});
  const [saleItemsLoading, setSaleItemsLoading] = useState<string | null>(null);
  const [weightModal, setWeightModal] = useState<{
    productName: string;
    pricePerKg: number;
    defaultGrams: number;
    label: string;
    onConfirm: (grams: number) => void;
  } | null>(null);

  useEffect(() => {
    setHolds(getHolds(selectedRegisterId));
  }, [selectedRegisterId]);

  // Selecciona el primer resultado automáticamente cuando cambia la lista
  useEffect(() => {
    setSelectedResultIdx(results.length > 0 ? 0 : -1);
    resultItemRefs.current = resultItemRefs.current.slice(0, results.length);
    hasNavigatedRef.current = false; // nueva búsqueda = sin navegación activa
  }, [results]);

  // Scroll al ítem seleccionado cuando cambia el índice
  useEffect(() => {
    if (selectedResultIdx >= 0) {
      resultItemRefs.current[selectedResultIdx]?.scrollIntoView({ block: "nearest" });
    }
  }, [selectedResultIdx]);

  // El carrito scrollea internamente: al agregar/escanear, siempre se ve el último ítem.
  useEffect(() => {
    if (lastAddedKey) {
      cartRowRefs.current[lastAddedKey]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [lastAddedKey]);

  // Pago
  const [paymentMethod, setPaymentMethod] =
    useState<PaymentMethod>("efectivo");
  const [cashGivenStr, setCashGivenStr] = useState("");
  const [debitAmount, setDebitAmount] = useState(0);
  const [creditAmount, setCreditAmount] = useState(0);
  const [mpAmount, setMpAmount] = useState(0);
  const [accountAmount, setAccountAmount] = useState(0);
  const [notes, setNotes] = useState("");
  const [showNotes, setShowNotes] = useState(false);

  // En modo rápido: fuerza métodos simples y UI simple
  useEffect(() => {
    if (!quickMode) return;

    if (
      paymentMethod === "credito" ||
      paymentMethod === "mp" ||
      paymentMethod === "cuenta_corriente" ||
      paymentMethod === "mixto"
    ) {
      setPaymentMethod("efectivo");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quickMode]);

  // store_id fijo del empleado logueado (null = supervisor, ve todas)
  const selectedStoreIdRef = useRef<string | null>(null);
  const [cacheSyncedAt, setCacheSyncedAt] = useState<number | null>(null);
  const { isOnline, pendingCount, syncing, sync, updatePending } = useOnlineSync({
    onReconnect: () => {
      if (selectedStoreIdRef.current) {
        void warmPluMap();
        void warmCache(selectedStoreIdRef.current).then(() => {
          const sid = selectedStoreIdRef.current;
          if (sid) setCacheSyncedAt(getCacheSavedAt(sid));
        });
      }
    },
    // sync() ya corre ensureSession() antes de reintentar la cola — estos
    // callbacks solo reflejan el resultado en la UI (banner, cierre de turno,
    // o el modal de PIN como último recurso).
    onReauthenticated: () => setOfflineSession(false),
    onSessionDeactivated: () => {
      toast.error("Tu turno fue cerrado por el sistema.");
      void logoutPos();
    },
    onNeedsPin: () => setShowPinPrompt(true),
  });
  const isOnlineRef = useRef(true);
  useEffect(() => { isOnlineRef.current = isOnline; }, [isOnline]);
  useEffect(() => { selectedStoreIdRef.current = selectedStoreId; }, [selectedStoreId]);
  // pendingCount cambia cada vez que syncQueue() termina de procesar la cola
  // (incluidas las ventas que pasaron a revisión) — buen proxy para refrescar
  // la lista de ventas con error sin necesitar un callback dedicado del hook.
  useEffect(() => { setFailedSales(getFailedQueue()); }, [pendingCount]);
  const empStoreId = posEmployee?.store_id ?? null;
  const empRegisterId = posEmployee?.register_id ?? null;
  const isSupervisorRole = (posEmployee?.role ?? "") === "supervisor";

  // Cargar sucursales
  useEffect(() => {
    fetch("/api/stores")
      .then((r) => r.json())
      .then((j) => {
        const list = (j.stores ?? []) as Store[];
        if (list.length > 0) {
          setStores(list);
          cacheStores(list);
        } else {
          // Lista vacía (p. ej. 401 de una sesión offline sin cookie): usar
          // el último listado que sí se pudo traer, para poder mostrar el
          // nombre de la sucursal en el header aunque no haya sesión válida.
          setStores((prev) => (prev.length ? prev : getCachedStores()));
        }
        const defaultStore = posEmployeeRef.current?.store_id ?? list[0]?.id ?? null;
        if (!selectedStoreId) setSelectedStoreId(defaultStore);
      })
      .catch(() => {
        // Sin conexión al arrancar: usar la sucursal guardada en localStorage
        // para que el cajero pueda vender con el cache de IndexedDB.
        setStores((prev) => (prev.length ? prev : getCachedStores()));
        const fallbackStoreId = posEmployeeRef.current?.store_id ?? null;
        if (fallbackStoreId) setSelectedStoreId((prev) => prev ?? fallbackStoreId);
        toast.error("Sin conexión. Operando con los datos guardados.", { duration: 5000 });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cargar cajas (registers)
  useEffect(() => {
    if (!selectedStoreId) {
      setRegisters([]);
      setSelectedRegisterId(null);
      return;
    }
    // Cargar IDB en memoria (funciona offline también)
    setCacheSyncedAt(null);
    void initProductCache(selectedStoreId).then(() => {
      setCacheSyncedAt(getCacheSavedAt(selectedStoreId));
    });
    // Actualizar cache desde Supabase cuando hay conexión
    if (isOnline) {
      void warmPluMap();
      void warmCache(selectedStoreId).then(() => {
        setCacheSyncedAt(getCacheSavedAt(selectedStoreId));
      });
    }

    fetch(`/api/registers?store_id=${selectedStoreId}`)
      .then((r) => r.json())
      .then((j) => {
        const fetchedList = (j.registers ?? []) as { id: string; name: string }[];
        if (fetchedList.length) {
          setRegisters(fetchedList);
          cacheRegisters(selectedStoreId, fetchedList);
          const matchedRegister = posEmployeeRef.current?.register_id
            ? fetchedList.find(r => r.id === posEmployeeRef.current!.register_id)
            : null;
          setSelectedRegisterId(matchedRegister?.id ?? fetchedList[0].id);
        } else {
          // Lista vacía (p. ej. 401 de una sesión offline sin cookie): caer al
          // último listado bueno para esta sucursal y, si no matchea, usar
          // directo la caja guardada del empleado (login offline incluido).
          const cachedList = getCachedRegisters(selectedStoreId);
          setRegisters(cachedList);
          const fallbackRegisterId = posEmployeeRef.current?.register_id ?? null;
          const matchedRegister = fallbackRegisterId
            ? cachedList.find(r => r.id === fallbackRegisterId)
            : null;
          setSelectedRegisterId(matchedRegister?.id ?? fallbackRegisterId ?? (cachedList.length ? cachedList[0].id : null));
        }
      })
      .catch((e) => {
        console.error(e);
        // Sin conexión: usar la caja guardada en localStorage
        setRegisters((prev) => (prev.length ? prev : getCachedRegisters(selectedStoreId)));
        const fallbackRegisterId = posEmployeeRef.current?.register_id ?? null;
        if (fallbackRegisterId) setSelectedRegisterId((prev) => prev ?? fallbackRegisterId);
      });
  }, [selectedStoreId]);

  function getUnitPrice(p: ProductRow) {
    return Number((p.effective_price ?? p.price ?? 0) as any);
  }
function sortResultsForTerm(list: ProductRow[], termRaw: string) {
  const term = (termRaw ?? "").trim();
  if (!term) return list;

  const termLower = term.toLowerCase();

  function rank(p: ProductRow) {
    const sku = (p.sku ?? "").trim();
    const name = (p.name ?? "").toLowerCase();

    // 0) match exacto por SKU (lo que queremos para 4003)
    if (sku === term) return 0;

    // 1) SKU empieza con term (útil si usan prefijos internos)
    if (sku.startsWith(term)) return 1;

    // 2) SKU contiene term (caso 7798...4003)
    if (sku.includes(term)) return 2;

    // 3) nombre contiene term
    if (name.includes(termLower)) return 3;

    // 4) resto
    return 4;
  }

  return [...list].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return String(a.name ?? "").localeCompare(String(b.name ?? ""));
  });
}

  function calcLineTotal(it: {
    qty: number;
    unit_price: number;
    is_weighted?: boolean;
  }) {
    if (it.is_weighted) return (it.unit_price * it.qty) / 1000;
    return it.qty * it.unit_price;
  }

  function calcBaseLineTotal(it: {
    qty: number;
    base_unit_price?: number;
    is_weighted?: boolean;
  }) {
    const base = Number(it.base_unit_price ?? 0);
    if (it.is_weighted) return (base * it.qty) / 1000;
    return it.qty * base;
  }

  const total = useMemo(
    () => items.reduce((sum, it) => sum + calcLineTotal(it as any), 0),
    [items]
  );

  const cashGivenNum = Number(String(cashGivenStr ?? "").replace(",", ".")) || 0;

  // ✅ AUTO: si el método es “uno solo”, por defecto monto = total (y se mantiene actualizado)
  useEffect(() => {
    const t = round2(total);

    if (paymentMethod === "debito") {
      setDebitAmount((prev) => (prev <= 0 ? t : prev));
    }
    if (paymentMethod === "credito") {
      setCreditAmount((prev) => (prev <= 0 ? t : prev));
    }
    if (paymentMethod === "mp") {
      setMpAmount((prev) => (prev <= 0 ? t : prev));
    }
    if (paymentMethod === "cuenta_corriente") {
      setAccountAmount((prev) => (prev <= 0 ? t : prev));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentMethod]);

  // ✅ si cambia el carrito y el método es “uno solo”, ajustamos si el campo estaba igual al total anterior
  const lastAutoTotalRef = useRef<number>(0);
  useEffect(() => {
    const t = round2(total);
    const prevT = lastAutoTotalRef.current;
    lastAutoTotalRef.current = t;

    const approxEq = (a: number, b: number) => Math.abs(a - b) < 0.009;

    if (paymentMethod === "debito" && (debitAmount <= 0 || approxEq(debitAmount, prevT))) setDebitAmount(t);
    if (paymentMethod === "credito" && (creditAmount <= 0 || approxEq(creditAmount, prevT))) setCreditAmount(t);
    if (paymentMethod === "mp" && (mpAmount <= 0 || approxEq(mpAmount, prevT))) setMpAmount(t);
    if (paymentMethod === "cuenta_corriente" && (accountAmount <= 0 || approxEq(accountAmount, prevT))) setAccountAmount(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [total, paymentMethod]);

  const totalPaid =
    paymentMethod === "efectivo"
      ? cashGivenNum
      : paymentMethod === "debito"
      ? debitAmount
      : paymentMethod === "credito"
      ? creditAmount
      : paymentMethod === "mp"
      ? mpAmount
      : paymentMethod === "cuenta_corriente"
      ? accountAmount
      : cashGivenNum + debitAmount + creditAmount + mpAmount + accountAmount;

  const diff = totalPaid - total;
  const change = diff > 0 ? diff : 0;
  const missing = diff < 0 ? Math.abs(diff) : 0;

  const totalItems = items.reduce(
    (sum, it: any) => (it.is_weighted ? sum + 1 : sum + it.qty),
    0
  );

  // =========================
  // SEARCH
  // =========================
async function handleSearch(opts?: {
  term?: string;
  autoAddFirst?: boolean;
  source?: "scanner" | "manual";
}) {
    const term = (opts?.term ?? search).trim();

    if (!term) {
      toast("Escribí nombre o SKU para buscar.");
      return;
    }
    if (!selectedStoreId) {
      toast("Elegí una sucursal antes de buscar.");
      return;
    }

    if (!isOnlineRef.current) {
      const cached = searchCachedProducts(selectedStoreId, term);
      if (cached.length > 0) {
        setResults(cached as any);
      } else {
        toast.error("Sin conexión. No hay productos en cache. Conectate a internet primero para cargar el cache.");
      }
      setSearching(false);
      return;
    }

    setSearching(true);
    try {
      let data: any[] | null = null;
      let fetchError: any = null;
      try {
        const res = await fetch("/api/products/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ store_id: selectedStoreId, query: term || null, limit: 100 }),
        });
        if (!res.ok) { fetchError = { message: `${res.status}` }; }
        else { data = await res.json(); }
      } catch {
        fetchError = { message: "Sin conexión" };
      }
      if (fetchError) {
        const cached = searchCachedProducts(selectedStoreId, term);
        if (cached.length > 0) {
          setResults(cached as any);
          setSearching(false);
          return;
        }
        toast.error("Sin conexión y sin cache disponible. Conectate a internet para buscar productos.");
        return;
      }
const list = (data ?? []) as ProductRow[];
const activeList = list.filter((p) => p.active !== false);

const ordered = sortResultsForTerm(activeList, term);
setResults(ordered);
// Guardar resultados en cache para uso offline
if (selectedStoreId) mergeIntoCachedProducts(selectedStoreId, activeList as any);

// CASO SCANNER: código de barras real (6+ dígitos), venga del buffer global
// o del input de búsqueda enfocado. Solo agrega si hay match exacto de SKU;
// si no matchea ningún producto, se limpia el buscador y se avisa (nunca
// queda el código viejo pegado para que el próximo escaneo se concatene).
if (opts?.source === "scanner" && /^\d{6,}$/.test(term)) {
  const exact = ordered.find(
    (p) => String(p.sku ?? "").trim() === term
  );

  if (exact) {
    addToCartMaybeWeighted(exact, { keepSearch: true });
  } else {
    toast.error(`Producto no encontrado: ${term}`);
  }
  // Fase 6A: no borrar un código nuevo que se esté escaneando.
  setSearch((prev) => (prev.trim() === term || prev.trim() === "" ? "" : prev));
  setResults([]);
  setTimeout(() => searchInputRef.current?.focus(), 0);
  return;
}

if (opts?.autoAddFirst && ordered.length >= 1) {
  const is4Digits = /^\d{4}$/.test(term);

  // CASO MANUAL
  const pick = is4Digits
    ? ordered.find((p) => String(p.sku ?? "").trim() === term)
    : ordered[0];

  if (pick) {
    addToCartMaybeWeighted(pick);
    setSearch("");
    setResults([]);
    setTimeout(() => searchInputRef.current?.focus(), 0);
  }
}

    } finally {
      setSearching(false);
    }
  }

  // keepSearch (fase 6A): al agregar por lector, no borrar un código nuevo que se esté escaneando.
  function addToCartMaybeWeighted(p: ProductRow, opts?: { keepSearch?: boolean }) {
    const isWeighted = Boolean((p as any).is_weighted);

    // A2: un producto sin precio de lista no entra al carrito (en vivo u
    // offline). El servidor igual lo rechaza si llegara por otro camino.
    if (isUnpricedLine({ base_unit_price: Number(p.price ?? 0) })) {
      toast.error(unpricedMessage([p.name]));
      playBeep(220, 180, 0.2);
      setTimeout(() => searchInputRef.current?.focus(), 0);
      return;
    }

    if (isWeighted) {
      setWeightModal({
        productName: p.name,
        pricePerKg: getUnitPrice(p),
        defaultGrams: 100,
        label: "Agregar al carrito",
        onConfirm: (grams) => {
          setWeightModal(null);
          setItems((prev) => {
            const existing = prev.find((it) => it.product_id === p.id);
            if (existing) {
              return prev.map((it) =>
                it.product_id === p.id ? { ...it, qty: it.qty + grams } : it
              );
            }
            return [
              ...prev,
              {
                product_id: p.id,
                name: p.name,
                sku: p.sku,
                qty: grams,
                unit_price: getUnitPrice(p),
                is_weighted: true,
                base_unit_price: Number(p.price ?? 0),
                has_offer: Boolean(p.has_offer),
              } as any,
            ];
          });
          flashLastAdded(p.id);
        },
      });
      return;
    }

    addToCart(p, opts);
  }

  function addToCart(p: ProductRow, opts?: { keepSearch?: boolean }) {
    if (isUnpricedLine({ base_unit_price: Number(p.price ?? 0) })) {
      toast.error(unpricedMessage([p.name]));
      return;
    }
    const isNxm = p.offer_type === "nxm" && Boolean(p.qty_buy) && Boolean(p.qty_pay);
    const isSecondUnitPct = p.offer_type === "second_unit_pct" && Boolean(p.qty_buy) && Boolean(p.offer_value);
    const basePrice = Number(p.price ?? 0);

    setItems((prev) => {
      const existing = prev.find((it) => it.product_id === p.id);
      if (existing) {
        const nextQty = existing.qty + 1;
        return prev.map((it) =>
          it.product_id === p.id
            ? {
                ...it,
                qty: nextQty,
                unit_price: it.qty_buy
                  ? promoUnitPrice(nextQty, it.base_unit_price ?? basePrice, {
                      qty_buy: it.qty_buy,
                      qty_pay: it.qty_pay,
                      promo_pct: it.promo_pct,
                    })
                  : it.unit_price,
              }
            : it
        );
      }
      return [
        ...prev,
        {
          product_id: p.id,
          name: p.name,
          sku: p.sku,
          qty: 1,
          unit_price:
            isNxm
              ? promoUnitPrice(1, basePrice, { qty_buy: p.qty_buy, qty_pay: p.qty_pay })
              : isSecondUnitPct
              ? promoUnitPrice(1, basePrice, { qty_buy: 2, promo_pct: Number(p.offer_value) })
              : getUnitPrice(p),
          base_unit_price: basePrice,
          has_offer: Boolean(p.has_offer),
          qty_buy: isNxm ? Number(p.qty_buy) : isSecondUnitPct ? 2 : undefined,
          qty_pay: isNxm ? Number(p.qty_pay) : undefined,
          promo_pct: isSecondUnitPct ? Number(p.offer_value) : undefined,
        },
      ];
    });
    flashLastAdded(p.id);

    if (!opts?.keepSearch) setSearch("");
    setResults([]);
    setTimeout(() => searchInputRef.current?.focus(), 0);
  }

  function lineKey(it: CartItem) {
    return it.lineId ?? it.product_id;
  }

  function flashLastAdded(key: string) {
    if (lastAddedTimerRef.current) clearTimeout(lastAddedTimerRef.current);
    setLastAddedKey(key);
    lastAddedTimerRef.current = setTimeout(() => {
      setLastAddedKey(null);
      lastAddedTimerRef.current = null;
    }, 1500);

    // Cualquier producto agregado marca el arranque de la venta siguiente:
    // ahí desaparece la franja de "última venta" (con el vuelto de la anterior).
    setSaleFeedback(null);
  }

  function updateQty(key: string, qty: number) {
    if (qty <= 0) rememberRemoved(key);
    setItems((prev) => {
      if (qty <= 0) return prev.filter((it) => lineKey(it) !== key);
      return prev.map((it) => {
        if (lineKey(it) !== key) return it;
        if (it.qty_buy) {
          const base = it.base_unit_price ?? it.unit_price;
          return {
            ...it,
            qty,
            unit_price: promoUnitPrice(qty, base, {
              qty_buy: it.qty_buy,
              qty_pay: it.qty_pay,
              promo_pct: it.promo_pct,
            }),
          };
        }
        return { ...it, qty };
      });
    });
  }

  function removeItem(key: string) {
    rememberRemoved(key);
    setItems((prev) => prev.filter((it) => lineKey(it) !== key));
  }

  function clearPendingUndo() {
    const pending = pendingUndoRef.current;
    if (!pending) return;
    toast.dismiss(pending.toastId);
    pendingUndoRef.current = null;
  }

  // Guarda las líneas (objeto completo + posición) ANTES de quitarlas — fuera
  // del updater de setItems, que React puede ejecutar dos veces.
  function rememberRemoved(key: string) {
    const lines = collectRemovedLines(itemsRef.current, key, lineKey);
    if (lines.length === 0) return;
    clearPendingUndo();

    const name = lines[0].item.name;
    const label = lines.length > 1 ? `${lines.length} líneas de ${name}` : name;
    const toastId = toast(
      () => (
        <span className="flex items-center gap-3 text-sm">
          <span>Quitaste <b>{label}</b></span>
          <button
            type="button"
            // No robar el foco del buscador: la pistola escribe ahí.
            onMouseDown={(e) => e.preventDefault()}
            onClick={undoRemove}
            className="rounded border border-blue-300 px-2 py-1 font-semibold text-blue-700 hover:bg-blue-50"
          >
            Deshacer
          </button>
        </span>
      ),
      { duration: UNDO_REMOVE_MS }
    );

    const pending = { lines, toastId };
    pendingUndoRef.current = pending;
    setTimeout(() => {
      if (pendingUndoRef.current === pending) pendingUndoRef.current = null;
    }, UNDO_REMOVE_MS);
  }

  function undoRemove() {
    const pending = pendingUndoRef.current;
    clearPendingUndo();
    if (pending) {
      // Si el cajero ya volvió a escanear ese producto, no se mezcla.
      if (restoreRemovedLines(itemsRef.current, pending.lines, lineKey)) {
        setItems((prev) => restoreRemovedLines(prev, pending.lines, lineKey) ?? prev);
        flashLastAdded(lineKey(pending.lines[0].item));
      } else {
        toast.error("No se restauró: ese producto ya está de nuevo en el carrito.");
      }
    }
    setTimeout(() => searchInputRef.current?.focus(), 0);
  }

  // Nunca dejar un deshacer colgado para otra caja/sucursal, ni al salir de /ventas.
  useEffect(() => {
    clearPendingUndo();
  }, [selectedStoreId, selectedRegisterId]);
  useEffect(() => () => clearPendingUndo(), []);

  // =========================
  // CONFIRM
  // =========================
  function canConfirmNow() {
    if (items.length === 0) return false;
    if (missing > 0.00001) return false;
    if (confirmLockRef.current) return false;
    return true;
  }

  function tryConfirmSale() {
    const btn = document.querySelector(
      'button[data-pos-confirm="1"]'
    ) as HTMLButtonElement | null;
    if (btn && !btn.disabled) btn.click();
  }

  // =========================
  // ATAJOS + SCANNER + ENTER
  // =========================
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName?.toLowerCase();
      const isInput = tag === "input";
      const isTextarea = tag === "textarea";
      const isSelect = tag === "select";
      const isTyping = isInput || isTextarea || isSelect;

      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        if (canConfirmNow()) {
          e.preventDefault();
          tryConfirmSale();
        }
        return;
      }

      if (!isTyping && e.key === "F8") {
        e.preventDefault();
        playBeep(880, 90, 0.15);
        return;
      }

      if (!isTyping) {
        if (scannerTimerRef.current) clearTimeout(scannerTimerRef.current);

        if (e.key === "ArrowDown" && results.length > 0) {
          e.preventDefault();
          hasNavigatedRef.current = true;
          setSelectedResultIdx((i) => Math.min(i + 1, results.length - 1));
          return;
        }

        if (e.key === "ArrowUp" && results.length > 0) {
          e.preventDefault();
          hasNavigatedRef.current = true;
          setSelectedResultIdx((i) => Math.max(i - 1, 0));
          return;
        }

        if (e.key === "Enter") {
          const code = scannerBufferRef.current.trim();
          scannerBufferRef.current = "";

if (code.length >= 6) {
            e.preventDefault();
            const balanza = parseBalanzaBarcode(code);
            if (balanza) {
              void handleBalanzaBarcode(balanza.plu, balanza.price);
              return;
            }
            setSearch(code);
            playBeep();
void handleSearch({ term: code, autoAddFirst: true, source: "scanner" });
            return;
          }

          // Agrega al carrito solo si el usuario navegó con flechas o hover
          if (hasNavigatedRef.current && results.length > 0 && selectedResultIdx >= 0) {
            e.preventDefault();
            addToCartMaybeWeighted(results[selectedResultIdx]);
            setSearch("");
            setResults([]);
            setTimeout(() => searchInputRef.current?.focus(), 0);
            return;
          }

          if (canConfirmNow()) {
            e.preventDefault();
            tryConfirmSale();
          }
          return;
        }

        if (e.key.length === 1) {
          scannerBufferRef.current += e.key;

          scannerTimerRef.current = setTimeout(() => {
            const code = scannerBufferRef.current.trim();
            scannerBufferRef.current = "";
            if (code.length >= 6) {
              const balanza = parseBalanzaBarcode(code);
              if (balanza) {
                void handleBalanzaBarcode(balanza.plu, balanza.price);
                return;
              }
              setSearch(code);
              playBeep();
void handleSearch({ term: code, autoAddFirst: true, source: "scanner" });
            }
          }, 80);
        }
      }

      if (isInput && e.key === "Enter") {
        if (document.activeElement === cashInputRef.current) {
          if (canConfirmNow()) {
            e.preventDefault();
            tryConfirmSale();
          }
          return;
        }
        return;
      }

      if (isTyping) return;

      if (e.key === "/" || e.key === "F3" || e.code === "F3") {
        e.preventDefault();
        setTimeout(() => searchInputRef.current?.focus(), 0);
        return;
      }

      if (e.key === "F2") {
        e.preventDefault();
        setPaymentMethod("efectivo");
        setTimeout(() => cashInputRef.current?.focus(), 0);
        return;
      }

      if (e.key === "F6" || e.key === "F2" && e.shiftKey) {
        e.preventDefault();
        if (items.length === 0) return;
        setShowCancelConfirm(true);
        return;
      }

      if (e.key === "F9") {
        e.preventDefault();
        if (canConfirmNow()) tryConfirmSale();
        return;
      }

      if (items.length === 0) return;

      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        const last = items[items.length - 1];
        if (last) removeItem(lineKey(last));
        return;
      }

      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        const last = items[items.length - 1];
        if (last) updateQty(lineKey(last), last.qty + 1);
        return;
      }

      if (e.key === "-") {
        e.preventDefault();
        const last = items[items.length - 1];
        if (last) updateQty(lineKey(last), last.qty - 1);
        return;
      }

      if (e.key === "Escape") {
        e.preventDefault();
        setResults([]);
        setSearch("");
        setTimeout(() => searchInputRef.current?.focus(), 0);
        return;
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    items,
    missing,
    paymentMethod,
    cashGivenStr,
    debitAmount,
    creditAmount,
    mpAmount,
    accountAmount,
    quickMode,
    results,
    selectedResultIdx,
  ]);

  // =========================
  // UI
  // =========================
  // Fase 5: medios de pago visibles (crédito y cuenta corriente siguen la
  // misma regla que antes: MOSTRAR_CREDITO_CUENTA_CORRIENTE y modo rápido).
  const payOptions: { value: PaymentMethod; label: string; key?: string }[] = [
    { value: "efectivo", label: "Efectivo", key: "F2" },
    { value: "debito", label: "Débito" },
    ...(!quickMode && MOSTRAR_CREDITO_CUENTA_CORRIENTE ? [{ value: "credito" as PaymentMethod, label: "Crédito" }] : []),
    ...(!quickMode ? [{ value: "mp" as PaymentMethod, label: "Mercado Pago" }] : []),
    ...(!quickMode && MOSTRAR_CREDITO_CUENTA_CORRIENTE ? [{ value: "cuenta_corriente" as PaymentMethod, label: "Cuenta cte." }] : []),
    ...(!quickMode ? [{ value: "mixto" as PaymentMethod, label: "Mixto" }] : []),
  ];

  // Fase 5: montos rápidos de efectivo según el total (billetes de $1.000,
  // $2.000, $10.000 y $20.000). Solo completan «Paga con»: nunca cobran.
  const cashSuggestions = useMemo(() => {
    const t = round2(total);
    if (t <= 0) return [] as number[];
    const out = new Set<number>();
    for (const d of [1000, 2000, 10000, 20000]) {
      const v = Math.ceil(t / d) * d;
      if (v > t) out.add(v);
    }
    return [...out].sort((a, b) => a - b).slice(0, 3);
  }, [total]);

  // Fase 5: ahorro por ofertas que el cajero ve en el panel de cobro (solo se muestra).
  const cartSavings = useMemo(
    () => round2(items.reduce((acc, it) => acc + (it.has_offer ? Math.max(0, calcBaseLineTotal(it as any) - calcLineTotal(it as any)) : 0), 0)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items]
  );

  return (
    <div className="sj-pos-root">
      {weightModal && (
        <WeightModal
          productName={weightModal.productName}
          pricePerKg={weightModal.pricePerKg}
          defaultGrams={weightModal.defaultGrams}
          label={weightModal.label}
          onConfirm={weightModal.onConfirm}
          onCancel={() => setWeightModal(null)}
        />
      )}

      {showCancelConfirm && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center">
          <div className="w-full max-w-[340px] rounded-lg bg-white p-6 shadow-2xl border">
            <h2 className="text-lg font-semibold mb-2">¿Cancelar venta?</h2>
            <p className="text-sm text-gray-500 mb-6">Se va a limpiar el carrito y todos los datos del pago.</p>
            <div className="flex gap-3">
              <button
                className="flex-1 sj-btn"
                onClick={() => setShowCancelConfirm(false)}
              >
                Volver
              </button>
              <button
                className="flex-[2] sj-btn sj-btn-peligro-lleno"
                onClick={cancelSale}
              >
                Sí, cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {showPin && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center">
          <div className="w-full max-w-[360px] rounded-lg bg-white p-4 shadow-2xl border">
            <div className="text-lg font-semibold mb-2">PIN supervisor</div>
            <input
              autoFocus
              type="password"
              className="w-full border rounded px-3 py-2"
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submitPin();
                if (e.key === "Escape") setShowPin(false);
              }}
              placeholder="Ingresá PIN"
            />
            <div className="mt-3 flex gap-2 justify-end">
              <button
                className="sj-btn"
                onClick={() => setShowPin(false)}
              >
                Cancelar
              </button>
              <button
                className="sj-btn sj-btn-prim"
                onClick={submitPin}
              >
                Confirmar
              </button>
            </div>
          </div>
        </div>
      )}

      {showHolds && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center">
          <div className="w-full max-w-[420px] rounded-lg bg-white p-5 shadow-2xl border max-h-[80vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold">Ventas en espera</h2>
              <button onClick={() => setShowHolds(false)} className="text-[#68707C] hover:text-[#1F2328]" aria-label="Cerrar"><Icon name="x" size={20} /></button>
            </div>
            {holds.length === 0 ? (
              <p className="text-sm text-gray-500">No hay ventas en espera.</p>
            ) : (
              <div className="space-y-3">
                {holds.map((h) => (
                  <div key={h.id} className="border rounded-xl p-3 flex items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-medium num">{formatARS(h.total)} · {h.items.length} producto{h.items.length !== 1 ? "s" : ""}</div>
                      <div className="text-xs text-gray-500">{new Date(h.savedAt).toLocaleTimeString("es-AR")}</div>
                    </div>
                    <div className="flex gap-2">
                      <button onClick={() => resumeHold(h)} className="sj-btn sj-btn-ok h-8">
                        Retomar
                      </button>
                      <button onClick={() => deleteHold(h.id)} className="sj-btn sj-btn-peligro h-8" aria-label="Borrar venta en espera"><Icon name="trash" size={16} /></button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {voidTarget && (
        <PosVoidModal
          sale={voidTarget}
          storeName={stores.find((s) => s.id === selectedStoreId)?.name ?? "—"}
          onClose={() => setVoidTarget(null)}
          onVoided={() => {
            setVoidTarget(null);
            void loadRecentSales();
          }}
        />
      )}

      {showRecentSales && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-lg bg-white shadow-2xl border flex flex-col max-h-[80vh]">
            <div className="flex items-center justify-between p-5 pb-3">
              <div>
                <h2 className="text-lg font-semibold">Ventas del día</h2>
                <p className="text-xs text-neutral-500 mt-0.5">
                  {registers.find((r) => r.id === selectedRegisterId)?.name ?? "Esta caja"} · hoy
                </p>
              </div>
              <button
                onClick={() => setShowRecentSales(false)}
                className="text-[#68707C] hover:text-[#1F2328] ml-4"
              ><Icon name="x" size={20} /></button>
            </div>

            <div className="px-5 pb-2 flex justify-end">
              <button
                onClick={loadRecentSales}
                disabled={recentSalesLoading}
                className="text-xs text-blue-600 hover:underline disabled:opacity-50"
              >
                {recentSalesLoading ? "Cargando…" : "Actualizar"}
              </button>
            </div>

            <div className="overflow-y-auto flex-1 px-5 pb-3">
              {recentSalesLoading && recentSales.length === 0 ? (
                <p className="text-sm text-neutral-500 py-6 text-center">Cargando ventas…</p>
              ) : recentSales.length === 0 ? (
                <p className="text-sm text-neutral-500 py-6 text-center">No hay ventas hoy en esta caja.</p>
              ) : (
                <div className="space-y-1.5">
                  {recentSales.map((sale) => {
                    const isVoided = sale.status === "anulada";
                    const isExpanded = expandedSaleId === sale.id;
                    const items = saleItemsCache[sale.id];
                    const showPayment = sale.method === "efectivo" && sale.total_paid !== null;
                    return (
                      <div key={sale.id} className="rounded-xl border overflow-hidden text-sm">
                        {/* Fila principal — clickeable para expandir */}
                        <div
                          className={`flex items-center gap-2 px-3 py-2.5 cursor-pointer select-none ${isVoided ? "opacity-50 bg-neutral-50" : isExpanded ? "bg-neutral-50" : "bg-white hover:bg-neutral-50"}`}
                          onClick={() => toggleSaleExpand(sale.id)}
                        >
                          <Icon name={isExpanded ? "chevron-down" : "chevron-right"} size={14} className="shrink-0 text-[#68707C]" />
                          <div className="min-w-0 flex-1">
                            <div className={`flex flex-wrap items-center gap-2 ${isVoided ? "line-through text-neutral-400" : ""}`}>
                              <span className="font-semibold tabular-nums">{formatSaleTime(sale.created_at)}</span>
                              <span className="text-neutral-400">·</span>
                              <span className="font-bold num">{formatARS(sale.total)}</span>
                              <span className="text-neutral-400">·</span>
                              <span className="text-neutral-500 text-xs">{paymentLabel(sale.method as any)}</span>
                            </div>
                            {isVoided && (
                              <span className="inline-flex items-center rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-semibold text-red-700 mt-1">
                                ANULADA
                              </span>
                            )}
                          </div>
                          {!isVoided && (
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); setVoidTarget(sale); }}
                              className="ml-1 shrink-0 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-medium text-red-700 hover:bg-red-100"
                            >
                              Anular
                            </button>
                          )}
                        </div>

                        {/* Detalle expandido */}
                        {isExpanded && (
                          <div className="border-t bg-neutral-50 px-3 py-3 space-y-2.5">
                            {saleItemsLoading === sale.id ? (
                              <p className="text-xs text-neutral-400">Cargando productos…</p>
                            ) : !items || items.length === 0 ? (
                              <p className="text-xs text-neutral-400">Sin detalle de productos.</p>
                            ) : (
                              <div>
                                <div className="text-[10px] uppercase tracking-wide text-neutral-400 font-semibold mb-1.5">Productos</div>
                                <div className="space-y-1">
                                  {items.map((item, idx) => (
                                    <div key={`${item.product_id}-${idx}`} className="grid grid-cols-[1fr_auto_auto_auto] gap-x-3 text-xs">
                                      <span className="text-neutral-700 truncate">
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
                                      </span>
                                      <span className="tabular-nums text-neutral-400 text-right">{item.quantity} u.</span>
                                      <span className="tabular-nums text-neutral-500 text-right">{formatARS(item.unit_price)}</span>
                                      <span className="tabular-nums font-medium text-right">{formatARS(item.quantity * item.unit_price)}</span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                            {showPayment && (
                              <div className="border-t border-neutral-200 pt-2 space-y-0.5 text-xs text-neutral-600">
                                <div className="flex justify-between">
                                  <span>Pagó</span>
                                  <span className="tabular-nums font-medium">{formatARS(sale.total_paid)}</span>
                                </div>
                                {sale.cash_change !== null && sale.cash_change > 0 && (
                                  <div className="flex justify-between">
                                    <span>Vuelto</span>
                                    <span className="tabular-nums font-medium text-[#1E7D3A]">{formatARS(sale.cash_change)}</span>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {recentSales.length > 0 && (
              <div className="border-t px-5 py-3 flex justify-between text-xs text-neutral-500 bg-neutral-50 rounded-b-2xl">
                <span>{recentSales.filter((s) => s.status === "confirmed").length} confirmadas</span>
                {recentSales.some((s) => s.status === "anulada") && (
                  <span className="text-red-600">
                    {recentSales.filter((s) => s.status === "anulada").length} anulada{recentSales.filter((s) => s.status === "anulada").length !== 1 ? "s" : ""}
                  </span>
                )}
                <span className="font-medium text-neutral-700">
                  Total: {formatARS(recentSales.filter((s) => s.status === "confirmed").reduce((acc, s) => acc + s.total, 0))}
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {showOfflinePanel && (
        <OfflineSyncPanel
          refreshKey={pendingCount}
          onClose={() => setShowOfflinePanel(false)}
          onOpenFailed={() => { setShowOfflinePanel(false); setShowFailedSales(true); }}
        />
      )}

      {showFailedSales && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-lg bg-white shadow-2xl border flex flex-col max-h-[80vh]">
            <div className="flex items-center justify-between p-5 pb-3">
              <div>
                <h2 className="text-lg font-semibold">Ventas con error</h2>
                <p className="text-xs text-neutral-500 mt-0.5">
                  Se cobraron offline pero el servidor las rechazó al sincronizar. No se pierden solas — revisalas acá.
                </p>
              </div>
              <button
                onClick={() => setShowFailedSales(false)}
                className="text-[#68707C] hover:text-[#1F2328] ml-4"
              ><Icon name="x" size={20} /></button>
            </div>

            <div className="overflow-y-auto flex-1 px-5 pb-3">
              {failedSales.length === 0 ? (
                <p className="text-sm text-neutral-500 py-6 text-center">No hay ventas pendientes de revisión.</p>
              ) : (
                <div className="space-y-2.5">
                  {failedSales.map((sale) => (
                    <div key={sale.id} className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold num">{formatARS(sale.payload.total)}</span>
                        <span className="text-xs text-neutral-500">
                          {new Date(sale.queuedAt).toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-red-700">{sale.lastError}</div>
                      <div className="mt-2 flex gap-2">
                        <button
                          onClick={() => {
                            retryFailedSale(sale.id);
                            setFailedSales(getFailedQueue());
                            void sync();
                          }}
                          className="rounded-lg bg-white border border-neutral-300 px-2.5 py-1 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
                        >
                          Reintentar
                        </button>
                        <button
                          onClick={() => {
                            if (!window.confirm("¿Descartar esta venta? No se va a poder recuperar.")) return;
                            discardFailedSale(sale.id);
                            setFailedSales(getFailedQueue());
                          }}
                          className="rounded-lg border border-red-300 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100"
                        >
                          Descartar
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {showPinPrompt && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-lg bg-white shadow-2xl border p-5">
            <div className="flex items-start justify-between gap-3 mb-1">
              <h2 className="text-lg font-semibold">Confirmá tu PIN</h2>
              <button
                type="button"
                onClick={() => setShowPinPrompt(false)}
                className="text-[#68707C] hover:text-[#1F2328] leading-none"
                title="Ahora no — seguir trabajando offline"
              ><Icon name="x" size={20} /></button>
            </div>
            <p className="text-sm text-neutral-600 mb-4">
              Volvió internet pero no se pudo reconectar solo.{" "}
              {pendingCount > 0
                ? `Ingresá tu código y PIN para sincronizar ${pendingCount} venta${pendingCount > 1 ? "s" : ""} pendiente${pendingCount > 1 ? "s" : ""}.`
                : "Ingresá tu código y PIN para confirmar tu sesión."}
            </p>
            <form onSubmit={submitPinPrompt} className="flex flex-col gap-3">
              <div>
                <label className="text-xs font-medium text-neutral-500">Código de empleado</label>
                <input
                  autoFocus
                  value={pinPromptCode}
                  onChange={(e) => setPinPromptCode(e.target.value)}
                  className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="text-xs font-medium text-neutral-500">PIN</label>
                <input
                  type="password"
                  inputMode="numeric"
                  value={pinPromptPin}
                  onChange={(e) => setPinPromptPin(e.target.value)}
                  className="mt-1 w-full rounded-lg border px-3 py-2 text-sm tracking-widest"
                />
              </div>
              {pinPromptError && (
                <p className="text-xs text-red-600">{pinPromptError}</p>
              )}
              <button
                type="submit"
                disabled={pinPromptLoading || !pinPromptCode || !pinPromptPin}
                className="mt-1 sj-btn sj-btn-prim h-10"
              >
                {pinPromptLoading ? "Confirmando…" : "Confirmar y sincronizar"}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ===== Fase 5: barra de contexto (sucursal, caja, cajero, estados) ===== */}
      <div className="sj-pos-ctx">
        {isSupervisorRole ? (
          <div className="flex items-center gap-2">
            <label className="sr-only" htmlFor="pos-store">Sucursal</label>
            <select id="pos-store" className="sj-pos-select" value={selectedStoreId ?? ""} onChange={(e) => setSelectedStoreId(e.target.value)}>
              {stores.map((s) => <option key={s.id} value={s.id}>{shortStoreName(s.name)}</option>)}
            </select>
            {registers.length > 0 && (
              <>
                <label className="sr-only" htmlFor="pos-register">Caja</label>
                <select id="pos-register" className="sj-pos-select" value={selectedRegisterId ?? ""} onChange={(e) => setSelectedRegisterId(e.target.value)}>
                  {registers.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              </>
            )}
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <Icon name="building-store" size={16} className="shrink-0 text-[#5B6470]" />
            <b className="truncate">{shortStoreName(stores.find((s) => s.id === selectedStoreId)?.name) || "Cargando…"}</b>
            {registers.length > 0 && <span className="text-[#5B6470]">{registers.find((r) => r.id === selectedRegisterId)?.name ?? "…"}</span>}
            {posEmployee?.name && <span className="hidden truncate text-[#5B6470] md:inline">{posEmployee.name}</span>}
          </div>
        )}
        <CashShiftBanner registerId={selectedRegisterId} isOnline={isOnline} />
        <div className="flex-1" />
        {offlineSession && (
          <span className="sj-chip sj-chip-offline" title="Sesión iniciada sin conexión">Sesión sin conexión</span>
        )}
        {!isOnline ? (
          <span className="sj-chip sj-chip-offline" data-testid="pos-offline-chip">
            <Icon name="cloud-off" size={14} />Sin conexión{pendingCount > 0 ? `, ${pendingCount} por enviar` : ""}
          </span>
        ) : pendingCount > 0 ? (
          <button type="button" onClick={() => void sync()} disabled={syncing} className="sj-chip sj-chip-aviso cursor-pointer border-0">
            <Icon name="cloud-up" size={14} />{syncing ? "Enviando…" : `${pendingCount} por enviar`}
          </button>
        ) : (
          <span className="sj-chip sj-chip-ok"><span className="h-2 w-2 rounded-full bg-current" />En línea</span>
        )}
      </div>

      {!isOnline && (
        <div className="sj-pos-strip" role="status">
          <Icon name="cloud-off" size={16} />
          <span><b>Sin conexión.</b> Podés seguir cobrando: las ventas se guardan en esta caja y se envían solas al volver internet.
            {cacheSyncedAt && selectedStoreId ? ` Productos actualizados el ${new Date(cacheSyncedAt).toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })} h.` : ""}</span>
        </div>
      )}

      <div className="sj-pos-grid">
        {/* ===== VENTA: escaneo, carrito y funciones ===== */}
        <section className="sj-pos-venta" aria-label="Venta">
          <div className="sj-pos-scan">
            <div className="sj-pos-scan-field">
              <Icon name="scan-barcode" size={22} className="shrink-0 text-[#1A5FA8]" />
              <input
                ref={searchInputRef}
                type="text"
                aria-label="Escaneá o escribí el producto"
                placeholder={quickMode ? "Escaneá o escribí (Enter agrega primero)" : "Escaneá o escribí el producto"}
                value={search}
                onChange={(e) => { setSearch(e.target.value); hasNavigatedRef.current = false; }}
onKeyDown={(e) => {
  if (e.key === "ArrowDown") {
    e.preventDefault();
    if (results.length > 0) {
      hasNavigatedRef.current = true;
      setSelectedResultIdx((i) => Math.min(i + 1, results.length - 1));
    }
    return;
  }
  if (e.key === "ArrowUp") {
    e.preventDefault();
    if (results.length > 0) {
      hasNavigatedRef.current = true;
      setSelectedResultIdx((i) => Math.max(i - 1, 0));
    }
    return;
  }
  if (e.key === "Enter") {
    e.preventDefault();

    // Agrega al carrito solo si el usuario navegó con flechas o hover
    if (hasNavigatedRef.current && results.length > 0 && selectedResultIdx >= 0) {
      addToCartMaybeWeighted(results[selectedResultIdx]);
      setSearch("");
      setResults([]);
      setTimeout(() => searchInputRef.current?.focus(), 0);
      return;
    }

    const term = search.trim();
    // Fase 6A: etiqueta de balanza leída con el cursor en el buscador.
    const balanzaInSearch = parseBalanzaBarcode(term);
    if (balanzaInSearch) {
      setSearch("");
      setResults([]);
      void handleBalanzaBarcode(balanzaInSearch.plu, balanzaInSearch.price);
      return;
    }
    const isOwn4DigitSku = /^\d{4}$/.test(term); // SOLO 4 dígitos
    const isBarcode = /^\d{6,}$/.test(term); // código de barras real (lector USB)

    // Fase 6A: el buscador se vacía apenas se lee un código, para que el
    // siguiente escaneo (si llega antes de que termine esta búsqueda) no se
    // pegue al anterior ni se borre a medias.
    if (isBarcode) setSearch("");

    void handleSearch({
      term,
      autoAddFirst: quickMode ? true : isOwn4DigitSku,
      source: isBarcode ? "scanner" : undefined,
    });
  }
}}
              />
              <button
                type="button"
                onClick={() => void handleSearch({ term: search, autoAddFirst: quickMode ? true : false })}
                disabled={searching}
                className="sj-btn sj-btn-prim h-9 shrink-0"
              >
                <Icon name="search" size={16} />{searching ? "Buscando" : "Buscar"}
              </button>
              <kbd className="hidden xl:inline">F3</kbd>
            </div>

            {results.length > 0 && (
              <div className="sj-pos-results" role="listbox" aria-label="Resultados de la búsqueda">
                {results.map((p, idx) => {
                  const isSelected = idx === selectedResultIdx;
                  return (
                    <div
                      key={p.id}
                      ref={(el) => { resultItemRefs.current[idx] = el; }}
                      role="option"
                      aria-selected={isSelected}
                      className={`sj-pos-result ${isSelected ? "is-sel" : ""}`}
                      onMouseEnter={() => { hasNavigatedRef.current = true; setSelectedResultIdx(idx); }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium leading-snug" title={p.name}><HighlightText text={p.name} query={search} /></span>
                          {p.is_weighted ? <span className="sj-tag sj-tag-info">Pesable</span> : null}
                          {p.has_offer ? (
                            p.offer_type === "nxm" && p.qty_buy && p.qty_pay ? <span className="sj-tag sj-tag-oferta">{p.qty_buy}x{p.qty_pay}</span>
                            : p.offer_type === "second_unit_pct" && p.offer_value ? <span className="sj-tag sj-tag-oferta">2da al {p.offer_value}%</span>
                            : <span className="sj-tag sj-tag-oferta">Oferta</span>
                          ) : null}
                        </div>
                        <div className="sj-pos-result-meta num">
                          <span>{p.sku ?? "Sin código"}</span>
                          {p.stock !== undefined ? <span>Stock {p.stock ?? "—"}</span> : null}
                          {p.has_offer && !(p.offer_type === "nxm" || p.offer_type === "second_unit_pct") ? (
                            <span><b>{formatARS(p.effective_price)}</b> <s>{formatARS(p.price)}</s></span>
                          ) : (
                            <b>{formatARS(p.price)}</b>
                          )}
                        </div>
                      </div>
                      <button type="button" onClick={() => addToCartMaybeWeighted(p)} className="sj-btn h-8 shrink-0" title="Agregar al carrito">Agregar</button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {saleFeedback && (
            <div className="sj-pos-feedback num" role="status">
              <Icon name="check" size={16} />
              <span>Última venta <b>{formatARS(saleFeedback.total)}</b>
                {saleFeedback.method === "efectivo" ? <> · pagó {formatARS(saleFeedback.totalPaid)}</> : null}</span>
              {saleFeedback.method === "efectivo" && saleFeedback.change > 0 && (
                <span className="ml-auto">Vuelto <b className="precio text-xl">{formatARS(saleFeedback.change)}</b></span>
              )}
            </div>
          )}

          <div className="sj-pos-cart">
            {items.length === 0 ? (
              <div className="sj-pos-empty">
                <Icon name="scan-barcode" size={28} />
                <p>Escaneá un producto o escribí su nombre para empezar la venta.</p>
              </div>
            ) : (
              <table className="sj-pos-table">
                <thead>
                  <tr>
                    <th className="w-8">#</th>
                    <th>Producto</th>
                    <th className="w-[112px]">Cantidad</th>
                    <th className="sj-r w-[104px]">Precio</th>
                    <th className="sj-r w-[96px] sj-col-desc">Descuento</th>
                    <th className="sj-r w-[112px]">Importe</th>
                    <th className="w-10"><span className="sr-only">Quitar</span></th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((it, rowIdx) => {
                    const lineTotal = calcLineTotal(it as any);
                    const baseTotal = it.has_offer ? calcBaseLineTotal(it as any) : lineTotal;
                    const discount = it.has_offer ? Math.max(0, round2(baseTotal - lineTotal)) : 0;
                    const listPrice = it.has_offer ? Number(it.base_unit_price ?? it.unit_price) : Number(it.unit_price);
                    return (
                      <tr
                        key={lineKey(it)}
                        ref={(el) => { cartRowRefs.current[lineKey(it)] = el; }}
                        className={lineKey(it) === lastAddedKey ? "is-new" : undefined}
                      >
                        <td className="sj-pos-n num">{rowIdx + 1}</td>
                        <td>
                          <div className="sj-pos-name">
                            {it.name}
                            {it.has_offer && (
                              it.qty_buy && it.qty_pay ? <span className="sj-tag sj-tag-oferta">{it.qty_buy}x{it.qty_pay}</span>
                              : it.qty_buy === 2 && it.promo_pct ? <span className="sj-tag sj-tag-oferta">2da al {it.promo_pct}%</span>
                              : <span className="sj-tag sj-tag-oferta">Oferta</span>
                            )}
                            {(it as any).is_weighted && !(it as any).is_balanza && <span className="sj-tag sj-tag-info">Pesable</span>}
                            {(it as any).is_balanza && <span className="sj-tag sj-tag-info">Balanza</span>}
                            {it.unit_price === 0 && !(it as any).is_balanza && <span className="sj-tag sj-tag-error">Sin precio</span>}
                          </div>
                          <div className="sj-pos-code num">{it.sku ?? ""}</div>
                        </td>
                        <td>
                          {(it as any).is_balanza ? (
                            <span className="num text-[#5B6470]">1</span>
                          ) : (
                            <div className="sj-qty">
                              <button
                                type="button"
                                aria-label={`Restar ${it.name}`}
                                onClick={() => {
                                  if ((it as any).is_weighted) {
                                    const snap = it;
                                    setWeightModal({
                                      productName: snap.name,
                                      pricePerKg: snap.unit_price,
                                      defaultGrams: 50,
                                      label: "Restar gramos",
                                      onConfirm: (grams) => {
                                        setWeightModal(null);
                                        updateQty(lineKey(snap), snap.qty - grams);
                                      },
                                    });
                                    return;
                                  }
                                  updateQty(lineKey(it), it.qty - 1);
                                }}
                              >
                                <Icon name="minus" size={14} />
                              </button>
                              {(it as any).is_weighted ? (
                                <span className="sj-qty-v num">{it.qty} g</span>
                              ) : (
                                <input
                                  type="number"
                                  min={1}
                                  aria-label={`Cantidad de ${it.name}`}
                                  className="pos-qty-input sj-qty-v num"
                                  value={it.qty}
                                  onChange={(e) => {
                                    const n = parseInt(e.target.value, 10);
                                    updateQty(lineKey(it), Number.isFinite(n) ? n : 1);
                                  }}
                                />
                              )}
                              <button
                                type="button"
                                aria-label={`Sumar ${it.name}`}
                                onClick={() => {
                                  if ((it as any).is_weighted) {
                                    const snap = it;
                                    setWeightModal({
                                      productName: snap.name,
                                      pricePerKg: snap.unit_price,
                                      defaultGrams: 50,
                                      label: "Sumar gramos",
                                      onConfirm: (grams) => {
                                        setWeightModal(null);
                                        updateQty(lineKey(snap), snap.qty + grams);
                                      },
                                    });
                                    return;
                                  }
                                  updateQty(lineKey(it), it.qty + 1);
                                }}
                              >
                                <Icon name="plus" size={14} />
                              </button>
                            </div>
                          )}
                        </td>
                        <td className="sj-r num">
                          {formatNumberAR(listPrice)}{(it as any).is_weighted && !(it as any).is_balanza ? <small className="text-[#5B6470]"> /kg</small> : null}
                        </td>
                        <td className="sj-r num sj-col-desc text-[#1E7D3A]">{discount > 0 ? `− ${formatNumberAR(discount)}` : ""}</td>
                        <td className="sj-r num sj-pos-imp">{formatNumberAR(lineTotal)}</td>
                        <td className="sj-pos-del">
                          <button type="button" onClick={() => removeItem(lineKey(it))} title="Quitar" aria-label={`Quitar ${it.name}`}>
                            <Icon name="x" size={16} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <div className="sj-pos-fkeys">
            <button type="button" className="sj-fk" onClick={holdCart} title="Poner el carrito en espera">
              <Icon name="pause" size={16} />En espera
            </button>
            {holds.length > 0 && (
              <button type="button" className="sj-fk" onClick={() => setShowHolds(true)}>
                <Icon name="clipboard" size={16} />Retomar <span className="sj-fk-count bg-[#1A5FA8]">{holds.length}</span>
              </button>
            )}
            <button type="button" className="sj-fk" onClick={() => { setShowRecentSales(true); void loadRecentSales(); }} title="Ventas del día de esta caja, para reimprimir o anular">
              <Icon name="receipt" size={16} />Últimas ventas
            </button>
            <button type="button" className="sj-fk" data-testid="offline-panel-button" onClick={() => setShowOfflinePanel(true)} title="Ventas guardadas en esta caja: pendientes, enviadas y con error">
              <Icon name="cloud-up" size={16} /><span className="sj-fk-opt">Ventas sin conexión</span>{pendingCount > 0 ? <span className="sj-fk-count bg-[#5B3FA0]">{pendingCount} sin enviar</span> : null}
            </button>
            {failedSales.length > 0 && (
              <button type="button" className="sj-fk text-[#9F1239]" onClick={() => setShowFailedSales(true)}>
                <Icon name="alert-triangle" size={16} />Con error <span className="sj-fk-count bg-[#9F1239]">{failedSales.length}</span>
              </button>
            )}
            <div className="flex-1" />
            <button type="button" className="sj-fk text-[#9F1239]" disabled={items.length === 0} onClick={() => setShowCancelConfirm(true)}>
              <Icon name="trash" size={16} />Cancelar venta <kbd>F6</kbd>
            </button>
          </div>
        </section>

        {/* ===== COBRO: total, medio de pago y confirmación ===== */}
        <aside className="sj-pos-cobro" aria-label="Cobro">
          <div className="sj-etiqueta">
            <div className="sj-etiqueta-lbl">
              <span>Total a cobrar</span>
              <span className="num">{items.length > 0 ? `${items.length} producto${items.length !== 1 ? "s" : ""}, ${totalItems} unidad${totalItems !== 1 ? "es" : ""}` : ""}</span>
            </div>
            <div className="sj-etiqueta-total precio" data-testid="pos-total" aria-label={`Total ${formatARS(total)}`}>
              <span className="s">$</span>{splitARS(total)[0]}<span className="c">,{splitARS(total)[1]}</span>
            </div>
            {cartSavings > 0 && <div className="sj-etiqueta-ahorro num">Ahorro en ofertas: {formatARS(cartSavings)}</div>}
          </div>

          <div className="sj-pos-cobro-body">
            <div>
              <span className="sj-lbl" id="pos-medio-lbl">Medio de pago</span>
              <div className="sj-medios" role="radiogroup" aria-labelledby="pos-medio-lbl">
                {payOptions.map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    role="radio"
                    aria-checked={paymentMethod === o.value}
                    className={`sj-medio ${paymentMethod === o.value ? "is-on" : ""}`}
                    onClick={() => {
                      setPaymentMethod(o.value);
                      if (o.value === "efectivo") setTimeout(() => cashInputRef.current?.focus(), 0);
                    }}
                  >
                    <b>{o.label}</b>{o.key ? <kbd>{o.key}</kbd> : null}
                  </button>
                ))}
              </div>
            </div>

            {/* EFECTIVO */}
            {paymentMethod === "efectivo" && (
              <>
                <div className="sj-paga">
                  <label className="sj-campo">
                    <span className="sj-lbl">Paga con</span>
                    <span className="sj-campo-box sj-campo-foco">
                      <span className="text-[#5B6470]">$</span>
                      <input
                        ref={cashInputRef}
                        type="number"
                        inputMode="decimal"
                        className="sj-campo-input precio"
                        value={cashGivenStr}
                        placeholder="0"
                        onChange={(e) => setCashGivenStr(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            if (canConfirmNow()) {
                              e.preventDefault();
                              tryConfirmSale();
                            }
                          }
                        }}
                      />
                    </span>
                  </label>
                  <div className="sj-campo">
                    <span className="sj-lbl">Vuelto</span>
                    <span className="sj-campo-box sj-vuelto" aria-live="polite">
                      <span>$</span><span className="precio sj-campo-valor">{formatNumberAR(change)}</span>
                    </span>
                  </div>
                </div>
                {items.length > 0 && (
                  <div className="sj-montos" aria-label="Montos rápidos: completan con cuánto paga, no cobran">
                    <button type="button" onClick={() => setCashGivenStr(String(round2(total)))}>Justo</button>
                    {cashSuggestions.map((v) => (
                      <button key={v} type="button" className="num" onClick={() => setCashGivenStr(String(v))}>{formatARS(v, { decimals: 0 })}</button>
                    ))}
                  </div>
                )}
                {missing > 0 && cashGivenNum > 0 && (
                  <div className="sj-falta num">Falta cobrar {formatARS(missing)}</div>
                )}
              </>
            )}

            {/* DÉBITO / CRÉDITO / MP / CUENTA */}
            {(paymentMethod === "debito" || paymentMethod === "credito" || paymentMethod === "mp" || paymentMethod === "cuenta_corriente") && (
              <>
                <div className="sj-paga">
                  <label className="sj-campo">
                    <span className="sj-lbl">Monto ({paymentLabel(paymentMethod)})</span>
                    <span className="sj-campo-box sj-campo-foco">
                      <span className="text-[#5B6470]">$</span>
                      <input
                        type="number"
                        inputMode="decimal"
                        className="sj-campo-input precio"
                        value={paymentMethod === "debito" ? debitAmount : paymentMethod === "credito" ? creditAmount : paymentMethod === "mp" ? mpAmount : accountAmount}
                        onChange={(e) => {
                          const v = Number(String(e.target.value).replace(",", "."));
                          const n = Number.isFinite(v) ? v : 0;
                          if (paymentMethod === "debito") setDebitAmount(n);
                          if (paymentMethod === "credito") setCreditAmount(n);
                          if (paymentMethod === "mp") setMpAmount(n);
                          if (paymentMethod === "cuenta_corriente") setAccountAmount(n);
                        }}
                      />
                    </span>
                  </label>
                  <div className="sj-campo">
                    <span className="sj-lbl">Estado</span>
                    <span className={`sj-campo-box ${missing > 0 ? "sj-estado-falta" : "sj-vuelto"}`}>
                      <span className="num font-semibold">{missing > 0 ? `Falta ${formatARS(missing)}` : "Monto completo"}</span>
                    </span>
                  </div>
                </div>
                {paymentMethod !== "cuenta_corriente" && (
                  <p className="sj-nota-pago">
                    <Icon name="alert-triangle" size={14} />
                    {isOnline
                      ? "Registrar la venta no confirma el cobro: verificá que el posnet o Mercado Pago lo haya aprobado."
                      : "Sin conexión: la venta se guarda en esta caja, pero el cobro electrónico se verifica en el posnet o en Mercado Pago."}
                  </p>
                )}
              </>
            )}

            {/* MIXTO */}
            {paymentMethod === "mixto" && (
              <div className="space-y-2">
                <div className="sj-mixto">
                  <label className="sj-campo"><span className="sj-lbl">Efectivo</span>
                    <input type="number" inputMode="decimal" className="sj-mixto-input num" value={cashGivenStr} onChange={(e) => setCashGivenStr(e.target.value)} placeholder="0" />
                  </label>
                  <label className="sj-campo"><span className="sj-lbl">Débito</span>
                    <input type="number" inputMode="decimal" className="sj-mixto-input num" value={debitAmount} onChange={(e) => setDebitAmount(Number(String(e.target.value).replace(",", ".")) || 0)} placeholder="0" />
                  </label>
                  {MOSTRAR_CREDITO_CUENTA_CORRIENTE && (
                    <label className="sj-campo"><span className="sj-lbl">Crédito</span>
                      <input type="number" inputMode="decimal" className="sj-mixto-input num" value={creditAmount} onChange={(e) => setCreditAmount(Number(String(e.target.value).replace(",", ".")) || 0)} placeholder="0" />
                    </label>
                  )}
                  <label className="sj-campo"><span className="sj-lbl">Mercado Pago</span>
                    <input type="number" inputMode="decimal" className="sj-mixto-input num" value={mpAmount} onChange={(e) => setMpAmount(Number(String(e.target.value).replace(",", ".")) || 0)} placeholder="0" />
                  </label>
                  {MOSTRAR_CREDITO_CUENTA_CORRIENTE && (
                    <label className="sj-campo"><span className="sj-lbl">Cuenta corriente</span>
                      <input type="number" inputMode="decimal" className="sj-mixto-input num" value={accountAmount} onChange={(e) => setAccountAmount(Number(String(e.target.value).replace(",", ".")) || 0)} placeholder="0" />
                    </label>
                  )}
                </div>
                <dl className="sj-mixto-res num">
                  <div><dt>Total a cobrar</dt><dd>{formatARS(total)}</dd></div>
                  <div><dt>Total cobrado</dt><dd>{formatARS(totalPaid)}</dd></div>
                  <div><dt>Vuelto</dt><dd className="text-[#1E7D3A]">{formatARS(change)}</dd></div>
                </dl>
                {missing > 0 && <div className="sj-falta num">Falta cobrar {formatARS(missing)}</div>}
                <p className="sj-nota-pago">
                  <Icon name="alert-triangle" size={14} />La parte electrónica se verifica en el posnet o en Mercado Pago.
                </p>
              </div>
            )}

            {/* Notas: detrás de un enlace salvo que se usen */}
            {!quickMode && (
              <div>
                {showNotes ? (
                  <label className="sj-campo">
                    <span className="sj-lbl">Nota de la venta</span>
                    <textarea
                      autoFocus
                      rows={2}
                      className="w-full text-sm"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Ej.: datos de la tarjeta, cliente de cuenta corriente…"
                    />
                    <span className="text-xs text-[#5B6470]">Mientras escribís, <kbd>Ctrl</kbd> + <kbd>Enter</kbd> cobra.</span>
                  </label>
                ) : (
                  <button type="button" onClick={() => setShowNotes(true)} className="sj-link">
                    <Icon name="file" size={14} />Escribir una nota
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Fase 4.1: el botón se monta siempre (aunque el carrito esté vacío)
              para que al recargar resuelva una venta que quedó «Confirmando…». */}
          <div className="sj-pos-cobrar">
            <ConfirmSaleButton
              items={items.map(cartItemForConfirm)}
              total={total}
              payment={{
                method: paymentMethod,
                total_paid: totalPaid,
                change,
                breakdown: {
                  cash: cashGivenNum || undefined,
                  debit: debitAmount || undefined,
                  credit: creditAmount || undefined,
                  mp: mpAmount || undefined,
                  account: accountAmount || undefined,
                },
                notes: notes || undefined,
              }}
              onConfirmed={(saleId) => {
                clearPendingUndo();
                showSaleFeedback({
                  total,
                  totalPaid,
                  method: paymentMethod,
                  change,
                  items: totalItems,
                  saleId,
                });

                setItems([]);
                setResults([]);
                setSearch("");

                setPaymentMethod("efectivo");
                setCashGivenStr("");
                setDebitAmount(0);
                setCreditAmount(0);
                setMpAmount(0);
                setAccountAmount(0);
                setNotes("");
                setShowNotes(false);

                setTimeout(() => searchInputRef.current?.focus(), 0);
              }}
              storeId={selectedStoreId}
              storeName={stores.find(s => s.id === selectedStoreId)?.name ?? "Super Juampy"}
              isOnline={isOnline}
              onQueued={updatePending}
              registerId={selectedRegisterId}
            />
            <div className="sj-pos-atajos">
              <span><kbd>F2</kbd> efectivo</span>
              <span><kbd>F3</kbd> buscar</span>
              <span><kbd>+</kbd><kbd>−</kbd> cantidad</span>
              <span><kbd>Supr</kbd> quitar último</span>
              <span><kbd>Ctrl</kbd>+<kbd>Enter</kbd> cobrar</span>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
