"use client";
import { useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { fetchWithTimeout, FetchTimeoutError } from "@/lib/fetchWithTimeout";
import { formatARS } from "@/lib/format";
import { unpricedNames, unpricedMessage } from "@/lib/unpricedItems";
import { clearPendingConfirm, getPendingConfirm, setPendingConfirm, type PendingConfirm } from "@/lib/pendingConfirm";

// Tope para confirmar una venta en vivo. Una confirmación normal tarda <2s y
// un arranque en frío de Vercel 3-5s; pasado esto la venta va a la cola
// offline (con la misma clave de idempotencia) y la caja queda libre.
const CONFIRM_TIMEOUT_MS = 12_000;

type ConfirmItem = {
  product_id: string;
  name: string;
  qty: number;
  unit_price: number;
  /** Precio de lista (A2: una línea sin precio de lista no se puede vender). */
  base_unit_price?: number;
  source?: "scale_barcode";
};

type PaymentBreakdown = {
  cash?: number;
  debit?: number;
  credit?: number;
  mp?: number;
  account?: number;
};

type PaymentInfo = {
  method: "efectivo" | "debito" | "credito" | "mp" | "cuenta_corriente" | "mixto";
  total_paid: number;
  change?: number;
  breakdown?: PaymentBreakdown;
  notes?: string;
};

type Props = {
  items: ConfirmItem[];
  total: number;
  payment?: PaymentInfo;
  onConfirmed?: (saleId?: string | null) => void;
  storeId?: string | null;
  registerId?: string | null;
  storeName?: string | null;
  isOnline?: boolean;
  onQueued?: () => void;
};

const METHOD_LABELS: Record<string, string> = {
  efectivo: "Efectivo",
  debito: "Débito",
  credito: "Crédito",
  mp: "Mercado Pago",
  cuenta_corriente: "Cuenta corriente",
  mixto: "Mixto",
};

export default function ConfirmSaleButton({
  items, total, payment, onConfirmed, storeId, registerId, isOnline = true, onQueued,
}: Props) {
  const [loading, setLoading] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const inFlightRef = useRef(false);
  // UUID estable por venta. Se usa como clave de idempotencia en el servidor:
  // si el mismo key llega dos veces (timeout + reintento, o cola offline),
  // el servidor devuelve la venta existente sin crear un duplicado.
  // Se resetea después de cada venta confirmada o encolada para preparar la siguiente.
  const idempotencyKeyRef = useRef(crypto.randomUUID());
  // Fase 4.1: hay una venta de antes (recarga, cierre o corte) cuyo resultado
  // no se conoce. Mientras se resuelve no se puede confirmar otra.
  const [recovering, setRecovering] = useState<PendingConfirm | null>(null);
  const recoveringRef = useRef(false);
  // Ref para que el listener de teclado siempre llame a la versión actual de confirmar
  const confirmarRef = useRef(confirmar);
  useEffect(() => { confirmarRef.current = confirmar; });

  // Cuando el modal está abierto: Enter confirma, Escape cancela.
  // Usamos capture phase para interceptar antes del listener global de ventas/page.tsx.
  useEffect(() => {
    if (!showModal) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        confirmarRef.current();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setShowModal(false);
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [showModal]);

  // Fase 4.1: al abrir la caja, resolver una venta que quedó «Confirmando…».
  useEffect(() => {
    const pending = getPendingConfirm();
    if (!pending || recoveringRef.current) return;
    recoveringRef.current = true;
    setRecovering(pending);
    void (async () => {
      try {
        await recoverPending(pending);
      } finally {
        recoveringRef.current = false;
        setRecovering(null);
      }
    })();
  }, []);

  async function enqueuePending(p: PendingConfirm): Promise<boolean> {
    const { addToQueue } = await import("@/lib/offlineQueue");
    try {
      addToQueue(p.payload, p.key, p.startedAt);
      clearPendingConfirm(p.key);
      onQueued?.();
      return true;
    } catch (e) {
      console.error("No se pudo pasar la venta pendiente a la cola offline:", e);
      return false;
    }
  }

  async function recoverPending(p: PendingConfirm) {
    const online = typeof navigator === "undefined" || navigator.onLine;
    if (!online) {
      if (await enqueuePending(p)) {
        toast("La venta que se estaba confirmando quedó guardada y se enviará al volver la conexión.", { icon: "⏳", duration: 8000 });
      }
      return;
    }
    try {
      const st = await fetchWithTimeout(`/api/pos/confirm?idempotency_key=${encodeURIComponent(p.key)}`, { cache: "no-store" }, CONFIRM_TIMEOUT_MS);
      if (st.ok) {
        const j = (await st.json().catch(() => ({}))) as { found?: boolean };
        if (j.found) {
          clearPendingConfirm(p.key);
          toast.success("La venta que se estaba confirmando antes de recargar quedó registrada (no se duplicó).", { duration: 8000 });
          return;
        }
      }
      // No está en el servidor: reintentar la MISMA venta con la MISMA clave.
      // Ya se cobró al cliente: se manda con la hora en que se cobró y lo
      // cobrado (como una venta offline), así un cambio de precio en el medio
      // no la rechaza ni inventa un faltante; el servidor verifica el precio.
      const res = await fetchWithTimeout(
        "/api/pos/confirm",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...p.payload, idempotency_key: p.key, offline_resync: true, offline_sold_at: new Date(p.startedAt).toISOString() }),
        },
        CONFIRM_TIMEOUT_MS,
      );
      if (res.ok) {
        clearPendingConfirm(p.key);
        toast.success("Se terminó de registrar la venta que había quedado confirmando.", { duration: 8000 });
        return;
      }
      if (res.status >= 500 || res.status === 401) {
        if (await enqueuePending(p)) toast("La venta pendiente quedó guardada y se enviará sola.", { icon: "⏳", duration: 8000 });
        return;
      }
      // Rechazo definitivo del servidor: la venta NO quedó registrada.
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      clearPendingConfirm(p.key);
      alert(
        "La venta que se estaba confirmando antes de recargar NO quedó registrada:\n" +
          (j.error ?? `HTTP ${res.status}`) +
          `\n\nTotal: $${p.payload.total}. Volvé a cargarla.`,
      );
    } catch {
      // Sin respuesta: a la cola offline con la misma clave (el servidor deduplica).
      if (await enqueuePending(p)) toast("La venta pendiente quedó guardada y se enviará sola.", { icon: "⏳", duration: 8000 });
    }
  }

  function handleClick() {
    if (inFlightRef.current || recoveringRef.current || getPendingConfirm()) {
      alert("Hay una venta anterior que todavía se está verificando. Esperá unos segundos.");
      return;
    }
    if (!items || items.length === 0) { alert("No hay productos en el carrito."); return; }
    if (!storeId) { alert("Falta sucursal. Elegí una sucursal antes de confirmar."); return; }
    if (!registerId) { alert("Falta caja. Elegí Caja 1 / Caja 2 antes de confirmar."); return; }
    if (!payment) { alert("Falta información de pago."); return; }
    // A2: corta antes de elegir camino (en vivo u offline), así una venta con
    // un producto sin precio nunca llega al servidor ni a la cola offline.
    const sinPrecio = unpricedNames(items);
    if (sinPrecio.length > 0) { alert(unpricedMessage(sinPrecio)); return; }
    if ((payment.method === "efectivo" || payment.method === "mixto") && payment.total_paid < total) {
      alert(`El monto pagado ($${payment.total_paid}) es menor que el total ($${total}).`);
      return;
    }
    setShowModal(true);
  }

  async function confirmar() {
    if (inFlightRef.current || recoveringRef.current) return;
    if (unpricedNames(items).length > 0) { setShowModal(false); return; }
    const currentKey = idempotencyKeyRef.current;
    const payload = { items, total, payment, store_id: storeId ?? "", register_id: registerId ?? null };
    // Fase 4.1: la venta se guarda ANTES de mandarla. Si esto falla, no se confirma.
    if (!setPendingConfirm({ key: currentKey, startedAt: Date.now(), payload })) {
      alert("El navegador no pudo guardar la venta antes de confirmarla (memoria llena). No se confirmó: avisá al supervisor.");
      return;
    }
    inFlightRef.current = true;
    setShowModal(false);
    setLoading(true);


    // Guarda la venta en la cola offline. Si el navegador no la puede guardar
    // (memoria llena / storage dañado), NO se da la venta por hecha: alerta
    // bien visible, el carrito queda como está y se conserva el mismo key
    // (si la venta llegó al servidor igual, un reintento no la duplica).
    async function enqueue(serverError = false): Promise<boolean> {
      const { addToQueue } = await import("@/lib/offlineQueue");
      try {
        addToQueue(payload, currentKey, getPendingConfirm()?.startedAt, serverError);
        clearPendingConfirm(currentKey);
      } catch (e) {
        console.error("No se pudo guardar la venta en la cola offline:", e);
        alert(
          "ATENCIÓN: la venta NO se pudo guardar en este dispositivo " +
            "(sin conexión y memoria del navegador llena o dañada).\n\n" +
            "NO quedó registrada. Anotala en papel (productos, total y forma de pago) " +
            "y avisá al supervisor.",
        );
        return false;
      }
      idempotencyKeyRef.current = crypto.randomUUID();
      onConfirmed?.(null);
      onQueued?.();
      return true;
    }

    try {
      // Sin conexión conocida: encolar directamente sin intentar la red.
      if (!isOnline) {
        await enqueue();
        return;
      }

      let res: Response;
      try {
        // Con límite de tiempo: si la conexión queda colgada (ni anda ni corta),
        // la caja no puede quedar trabada en "Confirmando..." con el cliente
        // esperando. Al cortarse cae al mismo camino que un error de red.
        res = await fetchWithTimeout(
          "/api/pos/confirm",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // idempotency_key se envía junto con el payload para que el servidor
            // pueda detectar y rechazar el duplicado si el request llega dos veces.
            body: JSON.stringify({
              items, total, payment,
              store_id: storeId, register_id: registerId,
              idempotency_key: currentKey,
            }),
          },
          CONFIRM_TIMEOUT_MS,
        );
      } catch (e) {
        // Error de red o timeout: el dispositivo perdió conectividad, el servidor
        // es inalcanzable o no respondió a tiempo. Encolar con el MISMO key que se
        // envió al servidor: si el servidor ya procesó la venta (pero la respuesta
        // no llegó), el sync detectará el duplicado y devolverá la venta existente
        // en vez de crear una nueva.
        if ((await enqueue()) && e instanceof FetchTimeoutError) {
          toast(
            "El servidor no respondió a tiempo: la venta quedó guardada y se enviará sola.",
            { icon: "⏳", duration: 6000 },
          );
        }
        return;
      }

      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { key_reused?: boolean; error?: string; details?: string };
        if (res.status >= 500) {
          // 5xx: el servidor respondió con error (no es falta de conexión) →
          // encolar con el mismo key para reintentar, pero AVISAR distinto que
          // una venta offline: si se repite, la ve un supervisor.
          if (await enqueue(true)) {
            toast.error(
              "El sistema respondió con un error (no es la conexión). La venta quedó guardada en la caja y se reintenta sola; si el aviso se repite, llamá al supervisor.",
              { duration: 12000, id: "venta-error-servidor" },
            );
          }
        } else if (res.status === 401) {
          // Sesión expirada: encolar la venta para no perderla y avisar al cajero.
          if (await enqueue()) {
            toast.error(
              "Tu sesión expiró. Recargá la página e iniciá sesión de nuevo. La venta quedó guardada.",
              { duration: 10000 },
            );
          }
        } else {
          // 4xx: error permanente (producto inactivo, datos inválidos) → no encolar.
          // Resultado conocido (no se registró): se borra la venta en proceso.
          clearPendingConfirm(currentKey);
          if (json?.key_reused) {
            // La clave chocó con otra venta: esta venta necesita una clave nueva.
            idempotencyKeyRef.current = crypto.randomUUID();
          }
          // Si no, se conserva el key: misma venta, el usuario puede corregir y reintentar.
          alert("La venta NO se registró: " + (json?.error ?? json?.details ?? `HTTP ${res.status}`) + "\n\nCorregí lo indicado y volvé a cobrar.");
        }
        return;
      }

      const json = (await res.json().catch(() => ({}))) as { saleId?: string };
      const saleId = json?.saleId ?? null;
      clearPendingConfirm(currentKey);
      idempotencyKeyRef.current = crypto.randomUUID();
      onConfirmed?.(saleId);
    } finally {
      setLoading(false);
      inFlightRef.current = false;
    }
  }

  // Fase 4.1: montado siempre por la página. Fase 5: con el carrito vacío se
  // muestra deshabilitado en el panel de cobro.

  // Fase 5: el botón vive en el panel de cobro (ya no es una barra fija que
  // tapa el pago). La confirmación muestra total, pagó y vuelto en grande.
  const vuelto = payment?.change ?? 0;
  return (
    <>
      {showModal && (
        <div className="sj-modal-fondo">
          <div className="sj-modal" role="dialog" aria-modal="true" aria-labelledby="sj-confirm-title">
            <h2 id="sj-confirm-title" className="sj-modal-head" style={{ margin: 0 }}>Confirmar venta</h2>
            <div className="sj-modal-body">
              <dl style={{ margin: 0, display: "grid", gap: 8, fontSize: 15 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                  <dt style={{ color: "#5B6470" }}>Total</dt>
                  <dd style={{ margin: 0 }} className="precio text-3xl">{formatARS(total)}</dd>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <dt style={{ color: "#5B6470" }}>Medio de pago</dt>
                  <dd style={{ margin: 0, fontWeight: 600 }}>{METHOD_LABELS[payment?.method ?? ""] ?? payment?.method}</dd>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <dt style={{ color: "#5B6470" }}>Pagó</dt>
                  <dd style={{ margin: 0 }} className="num">{formatARS(payment?.total_paid ?? 0)}</dd>
                </div>
                {vuelto > 0 && (
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", background: "#E6F4EA", color: "#1E7D3A", borderRadius: 6, padding: "8px 10px", marginTop: 4 }}>
                    <dt style={{ fontWeight: 600 }}>Vuelto</dt>
                    <dd style={{ margin: 0 }} className="precio text-4xl">{formatARS(vuelto)}</dd>
                  </div>
                )}
              </dl>
            </div>
            <div className="sj-modal-foot">
              <button type="button" onClick={() => setShowModal(false)} className="sj-btn" style={{ flex: 1, height: 44 }}>
                Volver <kbd>Esc</kbd>
              </button>
              <button type="button" onClick={() => void confirmar()} className="sj-btn sj-btn-ok" style={{ flex: 2, height: 44, fontSize: 16, fontWeight: 700 }}>
                Confirmar <kbd style={{ background: "rgba(255,255,255,.16)", borderColor: "rgba(255,255,255,.4)", color: "#fff" }}>Enter</kbd>
              </button>
            </div>
          </div>
        </div>
      )}

      <button
        type="button"
        data-pos-confirm="1"
        onClick={handleClick}
        disabled={loading || !!recovering || items.length === 0}
        className={`sj-cobrar ${recovering ? "is-verif" : ""}`}
      >
        {recovering ? "Verificando la venta anterior…"
          : items.length === 0 ? "Agregá productos para cobrar"
          : loading ? "Confirmando…"
          : <>Cobrar <span className="precio">{formatARS(total)}</span> <kbd>Ctrl Enter</kbd></>}
      </button>
    </>
  );
}
