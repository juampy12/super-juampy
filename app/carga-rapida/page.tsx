"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import Icon from "@/app/_components/ui/Icon";
import { formatARS } from "@/lib/format";
import { getPosEmployee } from "@/lib/posSession";
import { parseMoneyInput } from "@/lib/cashShift";

// Fase 3 — Carga rápida de mercadería con lector de códigos de barras.
// Flujo: escanear (el lector "tipea" el código + Enter) → se consulta solo →
// foco en el precio → Enter guarda → confirmación → foco de vuelta al código.
// Nunca usa precios de SEPA. Solo toca nombre (en altas) y precio de venta.

type Product = { id: string; sku: string; plu: string | null; name: string; price: number; active: boolean; price_updated_at: string | null; is_weighted: boolean; exact: boolean };
type Lookup =
  | { status: "exists" | "exists_no_price"; code: string; product: Product; scale?: { plu: string; label_price: number } }
  | { status: "conflict" | "inactive"; code: string; products: Product[] }
  | { status: "scale"; code: string; plu: string; label_price: number }
  | { status: "catalog"; code: string; catalog: { ean: string; nombre: string | null; marca: string | null; cantidad: string | null; unidad: string | null }; suggested_name: string }
  | { status: "none" | "invalid"; code: string };

type Done = { at: number; kind: "alta" | "precio" | "igual"; name: string; price: number; old?: number | null };
type Counters = { created: number; updated: number; unchanged: number };

const SAVE_TIMEOUT_MS = 10_000;
const LOOKUP_TIMEOUT_MS = 6_000;
const MAX_PRICE = 10_000_000;
const COUNTERS_KEY = "sj_carga_rapida_contadores_v1";

function money(n: number | null | undefined) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return "—";
  return formatARS(n);
}
function dateAR(ts: string | null | undefined) {
  if (!ts) return null;
  return new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(ts));
}
function loadCounters(): Counters {
  try {
    const raw = sessionStorage.getItem(COUNTERS_KEY);
    const c = raw ? (JSON.parse(raw) as Counters) : null;
    if (c && typeof c.created === "number") return c;
  } catch { /* sin almacenamiento: contadores en memoria */ }
  return { created: 0, updated: 0, unchanged: 0 };
}

const BADGE: Record<string, { text: string; cls: string; help: string }> = {
  catalog: { text: "Nuevo, con datos de SEPA", cls: "sj-chip-ok", help: "No está cargado. Datos del catálogo SEPA: revisá el nombre y poné el precio." },
  none: { text: "No está en ningún catálogo", cls: "sj-chip-neutro", help: "No está cargado ni en SEPA. Escribí el nombre y el precio." },
  exists: { text: "Ya existe", cls: "sj-chip-info", help: "Escribí el precio nuevo y Enter, o Enter vacío para dejarlo igual." },
  exists_no_price: { text: "Cargado sin precio", cls: "sj-chip-aviso", help: "Está cargado pero sin precio. Poné el precio y Enter." },
  inactive: { text: "Desactivado", cls: "sj-chip-aviso", help: "Este código existe pero está desactivado. Podés reactivarlo (queda registrado) o pasar al siguiente." },
  conflict: { text: "Código repetido", cls: "sj-chip-error", help: "Hay más de un producto activo con este código. No se elige ninguno: revisalos en Catálogo." },
  scale: { text: "Etiqueta de balanza sin producto", cls: "sj-chip-aviso", help: "Ningún producto tiene este PLU. Creá el pesable (nombre y precio por kg) o asignale el PLU a un producto que ya existe." },
  invalid: { text: "Código inválido", cls: "sj-chip-error", help: "El código leído no es válido. Volvé a escanear." },
};

export default function CargaRapidaPage() {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [code, setCode] = useState("");
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [looking, setLooking] = useState(false);
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [price, setPrice] = useState("");
  // Fase 7B: balanza (pesables)
  const [scaleEdit, setScaleEdit] = useState(false);
  const [scalePlu, setScalePlu] = useState("");
  const [assignQuery, setAssignQuery] = useState("");
  const [assignResults, setAssignResults] = useState<Array<{ id: string; sku: string | null; name: string; plu: string | null; is_weighted: boolean | null }>>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<Done | null>(null);
  const [recent, setRecent] = useState<Done[]>([]);
  const [counters, setCounters] = useState<Counters>({ created: 0, updated: 0, unchanged: 0 });
  const [lastMs, setLastMs] = useState<{ lookup?: number; save?: number }>({});

  const codeRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const priceRef = useRef<HTMLInputElement>(null);
  // El foco se mueve DESPUÉS de que React dibujó el campo (useEffect), no con
  // requestAnimationFrame: en el primer escaneo el campo de precio todavía no
  // existía y lo tipeado terminaba pegado al código.
  const [focusReq, setFocusReq] = useState<{ field: "code" | "code-select" | "price" | "name"; n: number } | null>(null);
  const requestFocus = useCallback((field: "code" | "code-select" | "price" | "name") => {
    setFocusReq((r) => ({ field, n: (r?.n ?? 0) + 1 }));
  }, []);
  useEffect(() => {
    if (!focusReq) return;
    const el = focusReq.field === "price" ? priceRef.current : focusReq.field === "name" ? nameRef.current : codeRef.current;
    if (!el) return;
    el.focus();
    if (focusReq.field === "code-select") el.select();
  }, [focusReq]);
  const savingRef = useRef(false); // candado sincrónico contra doble Enter
  const lookupSeq = useRef(0);

  useEffect(() => {
    const emp = getPosEmployee();
    setAllowed(emp?.role === "supervisor");
    setCounters(loadCounters());
  }, []);

  useEffect(() => {
    try { sessionStorage.setItem(COUNTERS_KEY, JSON.stringify(counters)); } catch { /* ignorar */ }
  }, [counters]);

  useEffect(() => {
    if (allowed) codeRef.current?.focus();
  }, [allowed]);

  const resetForNext = useCallback(() => {
    lookupSeq.current++;
    setCode("");
    setLookup(null);
    setName("");
    setNameTouched(false);
    setPrice("");
    setError(null);
    setLooking(false);
    requestFocus("code");
  }, [requestFocus]);

  const doLookup = useCallback(async (raw: string) => {
    const c = raw.trim();
    if (!c || savingRef.current) return;
    const seq = ++lookupSeq.current;
    setCode(c);
    setLooking(true);
    setError(null);
    setLookup(null);
    setPrice("");
    setNameTouched(false);
    setName("");
    setScaleEdit(false);
    setScalePlu("");
    setAssignQuery("");
    setAssignResults([]);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), LOOKUP_TIMEOUT_MS);
    const t0 = performance.now();
    try {
      const res = await fetch(`/api/products/quick-load?code=${encodeURIComponent(c)}`, { cache: "no-store", signal: ctrl.signal });
      const json = (await res.json().catch(() => ({}))) as Lookup & { ok?: boolean; error?: string };
      if (seq !== lookupSeq.current) return; // llegó tarde: ya se escaneó otro
      if (!res.ok || !json.ok) {
        setError(json.error ?? `No se pudo consultar el código (error ${res.status}). Volvé a escanear.`);
        setLooking(false);
        requestFocus("code-select");
        return;
      }
      setLastMs((m) => ({ ...m, lookup: Math.round(performance.now() - t0) }));
      setLookup(json);
      setLooking(false);
      if (json.status === "catalog") {
        setName(json.suggested_name);
        requestFocus("price");
      } else if (json.status === "none" || json.status === "scale") {
        requestFocus("name");
      } else if (json.status === "exists" || json.status === "exists_no_price") {
        requestFocus("price");
      } else {
        requestFocus("code-select");
      }
    } catch {
      if (seq !== lookupSeq.current) return;
      setError("Sin conexión o el servidor no respondió. Volvé a escanear.");
      setLooking(false);
      requestFocus("code-select");
    } finally {
      clearTimeout(timer);
    }
  }, [requestFocus]);

  function registerDone(d: Done) {
    setFlash(d);
    setRecent((r) => [d, ...r].slice(0, 12));
    setCounters((c) => ({
      created: c.created + (d.kind === "alta" ? 1 : 0),
      updated: c.updated + (d.kind === "precio" ? 1 : 0),
      unchanged: c.unchanged + (d.kind === "igual" ? 1 : 0),
    }));
  }

  async function save() {
    if (!lookup || savingRef.current) return;
    const isNew = lookup.status === "catalog" || lookup.status === "none" || lookup.status === "scale";
    const target = lookup.status === "exists" || lookup.status === "exists_no_price" ? lookup.product : null;
    if (!isNew && !target) return;

    // Enter vacío sobre un producto con precio = confirmar que queda igual.
    if (lookup.status === "exists" && price.trim() === "") {
      registerDone({ at: Date.now(), kind: "igual", name: lookup.product.name, price: lookup.product.price });
      resetForNext();
      return;
    }
    const value = parseMoneyInput(price);
    if (value === null || value <= 0) {
      setError("Ingresá un precio válido (mayor a 0).");
      priceRef.current?.select();
      return;
    }
    if (value > MAX_PRICE) {
      setError("El precio es demasiado alto. ¿Escaneaste un código en el campo del precio?");
      priceRef.current?.select();
      return;
    }
    if (isNew && name.trim().length < 2) {
      setError("Escribí el nombre del producto.");
      nameRef.current?.focus();
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setError(null);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), SAVE_TIMEOUT_MS);
    const t0 = performance.now();
    try {
      const body = isNew
        ? lookup.status === "scale"
          // Pesable nuevo: el código de la etiqueta cambia con cada peso, así que
          // el producto se identifica por su PLU (código interno PLU<número>).
          ? { action: "create", code: `PLU${lookup.plu}`, name: name.trim(), price: value, plu: lookup.plu, is_weighted: true }
          : { action: "create", code: lookup.code, name: name.trim(), price: value }
        : { action: "price", product_id: target?.id, price: value, expected_updated_at: target?.price_updated_at ?? null };
      const res = await fetch("/api/products/quick-load", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; status?: string; error?: string; product?: { name: string; price: number }; old_price?: number | null; price?: number };
      if (!res.ok || !json.ok) {
        // Se conservan los datos: el usuario corrige o reintenta con Enter.
        setError(json.error ?? `No se pudo guardar (error ${res.status}). Tus datos siguen acá: reintentá con Enter.`);
        requestFocus("price");
        return;
      }
      setLastMs((m) => ({ ...m, save: Math.round(performance.now() - t0) }));
      if (isNew || !target) {
        registerDone({ at: Date.now(), kind: "alta", name: json.product?.name ?? name.trim(), price: value });
      } else {
        registerDone({
          at: Date.now(),
          kind: json.status === "unchanged" ? "igual" : "precio",
          name: target.name,
          price: value,
          old: target.price,
        });
      }
      resetForNext();
    } catch {
      setError("Sin conexión o el servidor tardó demasiado. Tus datos siguen acá: reintentá con Enter.");
      requestFocus("price");
    } finally {
      clearTimeout(timer);
      savingRef.current = false;
      setSaving(false);
    }
  }

  // Fase 7B: marcar un producto existente como pesable con su PLU (sin duplicarlo).
  async function saveScale(productId: string, plu: string) {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/products/quick-load", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "scale", product_id: productId, plu, is_weighted: true }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; plu?: string };
      if (!res.ok || !json.ok) {
        setError(json.error ?? `No se pudo guardar la balanza (error ${res.status}).`);
        return;
      }
      setFlash({ at: Date.now(), kind: "igual", name: `Pesable con PLU ${json.plu}`, price: NaN });
      savingRef.current = false;
      setSaving(false);
      if (code) await doLookup(code);
    } catch {
      setError("Sin conexión o el servidor no respondió. Reintentá.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function searchAssign(q: string) {
    setAssignQuery(q);
    if (q.trim().length < 2) { setAssignResults([]); return; }
    try {
      const res = await fetch("/api/products/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ q: q.trim(), active: "true", limit: 8 }),
      });
      const json = (await res.json().catch(() => ({}))) as { data?: Array<{ id: string; sku: string | null; name: string; plu: string | null; is_weighted: boolean | null }> };
      setAssignResults(json.data ?? []);
    } catch {
      setAssignResults([]);
    }
  }

  async function reactivate(p: Product) {
    if (savingRef.current) return;
    if (!window.confirm(`¿Reactivar este producto?\n\n${p.name} (código ${p.sku})\n\nQueda registrado quién lo reactivó.`)) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const res = await fetch("/api/products/update-active", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: p.id, active: true }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setError(json.error ?? "No se pudo reactivar.");
        return;
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
    await doLookup(lookup?.code ?? p.sku);
  }

  function onCodeKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      void doLookup(code);
    } else if (e.key === "Escape") {
      e.preventDefault();
      resetForNext();
    }
  }

  function onNameKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      priceRef.current?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      resetForNext();
    }
  }

  function onPriceKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      resetForNext();
      return;
    }
    if (e.key !== "Enter") return;
    e.preventDefault();
    // El lector "tipeó" un código en el campo del precio (se escaneó otro
    // producto sin guardar el anterior): no se guarda como precio.
    if (/^\d{8,}$/.test(price.trim())) {
      const scanned = price.trim();
      const prevName = lookup && "product" in lookup ? lookup.product.name : name || lookup?.code;
      setFlash({ at: Date.now(), kind: "igual", name: `No se guardó "${prevName}" (se escaneó otro código)`, price: NaN });
      void doLookup(scanned);
      return;
    }
    void save();
  }

  if (allowed === null) return <div className="p-4 text-sm text-[#5B6470]">Cargando…</div>;
  if (!allowed) {
    return (
      <div className="mx-auto max-w-xl p-4">
        <div className="rounded-md bg-[#FFF1D6] p-4 text-sm text-[#8A5300]">La carga rápida es solo para supervisores.</div>
      </div>
    );
  }

  const status = lookup?.status;
  const badge = status ? BADGE[status] : null;
  const isNew = status === "catalog" || status === "none" || status === "scale";
  const isExisting = status === "exists" || status === "exists_no_price";
  const canSave = isNew || isExisting;
  const existing = lookup && (lookup.status === "exists" || lookup.status === "exists_no_price") ? lookup.product : null;

  // Fase 5: escanear → revisar el nombre → precio → Enter → siguiente. El
  // historial de la sesión queda a la derecha (debajo en pantallas chicas).
  const doneList = recent.filter((r) => !Number.isNaN(r.price));
  const typedPrice = price.trim() !== "" ? parseMoneyInput(price) : null;
  const pctChange = existing && existing.price > 0 && typedPrice !== null && Number.isFinite(typedPrice)
    ? ((typedPrice - existing.price) / existing.price) * 100
    : null;
  return (
    <div className="sj-carga">
      <div className="sj-carga-main">
        <header className="sj-carga-head">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Carga rápida</h1>
            <p className="text-sm text-[#5B6470]">Escaneá, revisá el nombre, escribí el precio y Enter. <kbd>Esc</kbd> limpia. Los precios de SEPA nunca se usan.</p>
          </div>
          <div className="sj-carga-cont num" data-testid="counters">
            <span><b className="text-[#1E7D3A]" data-testid="count-created">{counters.created}</b> creados</span>
            <span><b className="text-[#1A5FA8]" data-testid="count-updated">{counters.updated}</b> precios nuevos</span>
            <span><b data-testid="count-unchanged">{counters.unchanged}</b> sin cambios</span>
            <button type="button" className="sj-link" onClick={() => setCounters({ created: 0, updated: 0, unchanged: 0 })}>Reiniciar</button>
          </div>
        </header>

        {flash && (
          <div key={flash.at} role="status" data-testid="flash" className={`sj-carga-flash ${Number.isNaN(flash.price) ? "is-aviso" : ""}`}>
            <Icon name={Number.isNaN(flash.price) ? "alert-triangle" : "check"} size={16} />
            <span className="num">{Number.isNaN(flash.price)
              ? flash.name
              : flash.kind === "alta" ? `Creado: ${flash.name} — ${money(flash.price)}`
              : flash.kind === "precio" ? `Precio actualizado: ${flash.name} — ${money(flash.old)} → ${money(flash.price)}`
              : `Sin cambios: ${flash.name} — ${money(flash.price)}`}</span>
          </div>
        )}

        <section className="sj-panel sj-carga-card">
          <div className="sj-carga-scan">
            <label className="sj-pos-scan-field" style={{ height: 56 }}>
              <Icon name="scan-barcode" size={24} className="shrink-0 text-[#1A5FA8]" />
              <span className="sr-only">Código de barras</span>
              <input
                ref={codeRef}
                data-testid="code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                onKeyDown={onCodeKeyDown}
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                readOnly={saving}
                placeholder="Escaneá el producto…"
                className="num"
                style={{ fontSize: 22, letterSpacing: "0.03em" }}
              />
              <kbd>Esc limpia</kbd>
            </label>
          </div>

          {looking && <div className="px-5 py-3 text-sm text-[#5B6470]">Buscando…</div>}

          {!lookup && !looking && (
            <div className="sj-carga-vacio">
              <Icon name="barcode" size={28} />
              <p>Escaneá un producto para ver si ya está cargado y ponerle precio.</p>
            </div>
          )}

          {lookup && badge && (
            <div className="sj-carga-res" data-testid="result" data-status={status}>
              <div className="sj-carga-prod">
                <div className="min-w-0">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <span className={`sj-chip ${badge.cls}`} data-testid="badge">{badge.text}</span>
                    <span className="text-sm text-[#5B6470]">{badge.help}</span>
                  </div>

                  {lookup.status === "catalog" && (
                    <div className="text-xs text-[#5B6470]" data-testid="sepa-ref">
                      SEPA: {[lookup.catalog.nombre, lookup.catalog.marca, [lookup.catalog.cantidad, lookup.catalog.unidad].filter(Boolean).join(" ")].filter(Boolean).join(", ")}
                    </div>
                  )}

                  {existing && (
                    <>
                      <h2 className="sj-carga-nombre" data-testid="existing-name">{existing.name}</h2>
                      <div className="sj-carga-meta num" data-testid="existing-price">
                        <span>Código <b>{existing.sku}</b>{existing.exact ? "" : " (equivalente)"}</span>
                        <span>Precio actual <b>{existing.price > 0 ? money(existing.price) : "sin precio"}</b></span>
                        {existing.price_updated_at && existing.price > 0 ? <span>Actualizado el {dateAR(existing.price_updated_at)}</span> : null}
                      </div>
                      <div className="mt-1 text-xs text-[#5B6470]" data-testid="scale-info">
                        {existing.is_weighted ? (
                          <span>Se vende por balanza{existing.plu ? <>, PLU <b>{existing.plu}</b></> : ", sin PLU"}{lookup.status !== "conflict" && lookup.status !== "inactive" && "scale" in lookup && lookup.scale ? ` (etiqueta de ${money(lookup.scale.label_price)})` : ""}</span>
                        ) : !scaleEdit ? (
                          <button type="button" className="sj-link" data-testid="scale-edit" onClick={() => { setScaleEdit(true); setScalePlu(""); }}>Se vende por balanza (asignar PLU)</button>
                        ) : (
                          <span className="inline-flex items-center gap-2">
                            PLU
                            <input data-testid="scale-plu" value={scalePlu} onChange={(e) => setScalePlu(e.target.value.replace(/[^0-9]/g, "").slice(0, 5))} inputMode="numeric" className="w-20 border rounded px-2 py-1" placeholder="ej: 9" />
                            <button type="button" className="sj-btn h-8" data-testid="scale-save" disabled={saving || !scalePlu} onClick={() => void saveScale(existing.id, scalePlu)}>Guardar</button>
                            <button type="button" className="sj-link" onClick={() => setScaleEdit(false)}>Cancelar</button>
                          </span>
                        )}
                      </div>
                    </>
                  )}

                  {canSave && isNew && (
                    <label className="mt-2 block">
                      <span className="sj-lbl">Nombre</span>
                      <input
                        ref={nameRef}
                        data-testid="name"
                        value={name}
                        onChange={(e) => { setName(e.target.value); setNameTouched(true); }}
                        onKeyDown={onNameKeyDown}
                        maxLength={200}
                        autoComplete="off"
                        className="w-full"
                        style={{ fontSize: 20, fontWeight: 600, height: 48 }}
                      />
                      {lookup.status === "catalog" && nameTouched && name !== lookup.suggested_name && (
                        <span className="text-xs text-[#5B6470]">Editado a mano: se guarda tal cual.</span>
                      )}
                    </label>
                  )}
                </div>

                {canSave && (
                  <div className="sj-carga-precio">
                    <label className="block">
                      <span className="sj-lbl">{isExisting && status === "exists" ? (existing?.is_weighted ? "Precio nuevo por kg (Enter vacío = igual)" : "Precio nuevo (Enter vacío = igual)") : status === "scale" ? "Precio por kg" : "Precio de venta"}</span>
                      <span className="sj-campo-box sj-campo-foco sj-carga-precio-box">
                        <span className="text-[#5B6470]">$</span>
                        <input
                          ref={priceRef}
                          data-testid="price"
                          value={price}
                          onChange={(e) => setPrice(e.target.value)}
                          onKeyDown={onPriceKeyDown}
                          inputMode="decimal"
                          autoComplete="off"
                          placeholder={existing && existing.price > 0 ? String(existing.price).replace(".", ",") : "0"}
                          className="sj-campo-input precio"
                        />
                      </span>
                    </label>
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#5B6470]">
                      <span><kbd>Enter</kbd> guarda y sigue</span>
                      {pctChange !== null && Math.abs(pctChange) >= 0.05 && (
                        <span className={`num ${Math.abs(pctChange) >= 30 ? "font-semibold text-[#8A5300]" : ""}`}>
                          {pctChange > 0 ? "+" : ""}{pctChange.toLocaleString("es-AR", { maximumFractionDigits: 1 })} % sobre el actual
                        </span>
                      )}
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button type="button" data-testid="save" disabled={saving} onClick={() => void save()} className="sj-btn sj-btn-prim h-10 flex-1">
                        {saving ? "Guardando…" : "Guardar (Enter)"}
                      </button>
                      <button type="button" onClick={resetForNext} className="sj-btn h-10">Siguiente (Esc)</button>
                    </div>
                  </div>
                )}
              </div>

              {(lookup.status === "inactive" || lookup.status === "conflict") && (
                <ul className="mx-5 mb-4 divide-y rounded-md border" data-testid="product-list">
                  {lookup.products.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                      <span className="num"><b>{p.name}</b>, código {p.sku}, {p.price > 0 ? money(p.price) : "sin precio"}{p.active ? "" : ", desactivado"}</span>
                      {lookup.status === "inactive" && (
                        <button type="button" disabled={saving} onClick={() => void reactivate(p)} className="sj-btn sj-btn-prim h-8">
                          Reactivar
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              {lookup.status === "scale" && (
                <div className="mx-5 mb-4 rounded-md bg-[#E8F0FA] p-3 text-sm text-[#1A5FA8]" data-testid="scale-unassigned">
                  <div className="num">PLU <b>{lookup.plu}</b>, importe de la etiqueta {money(lookup.label_price)}. Arriba podés crear el producto pesable con este PLU.</div>
                  <div className="mt-2">
                    <label className="block text-xs text-[#3B424B]">¿El producto ya existe? Buscalo y asignale el PLU {lookup.plu}:</label>
                    <input data-testid="scale-assign-search" value={assignQuery} onChange={(e) => void searchAssign(e.target.value)} className="mt-1 w-full border rounded px-2 py-1 text-[#1F2328]" placeholder="Nombre o código" />
                    {assignResults.length > 0 && (
                      <ul className="mt-1 divide-y rounded border bg-white text-[#1F2328]" data-testid="scale-assign-results">
                        {assignResults.map((p) => (
                          <li key={p.id} className="flex items-center justify-between gap-2 px-2 py-1">
                            <span className="min-w-0 truncate">{p.name} <span className="text-xs text-[#5B6470]">{p.sku}{p.plu ? `, PLU ${p.plu}` : ""}</span></span>
                            <button type="button" className="sj-btn h-8 shrink-0" disabled={saving} onClick={() => void saveScale(p.id, lookup.plu)}>Asignar PLU {lookup.plu}</button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {error && <div role="alert" data-testid="error" className="mx-5 mb-4 rounded-md bg-[#FCE8EE] p-3 text-sm text-[#9F1239]">{error}</div>}

          <div className="sj-carga-pie">
            El precio es el mismo para todas las sucursales. No cambia stock, costos ni ofertas. Los pesables se configuran escaneando su etiqueta o con «Se vende por balanza». Para stock inicial usá <Link href="/catalogo" className="underline">Catálogo</Link>.
          </div>
        </section>
      </div>

      <section className="sj-panel sj-carga-hist" aria-label="Productos cargados en esta sesión">
        <div className="flex items-center justify-between border-b border-[#ECEEF1] px-4 py-3">
          <h2 className="text-base font-semibold">Esta sesión</h2>
          <span className="text-xs text-[#5B6470] num">{lastMs.lookup !== undefined ? `búsqueda ${lastMs.lookup} ms` : ""}{lastMs.save !== undefined ? `, guardado ${lastMs.save} ms` : ""}</span>
        </div>
        {doneList.length === 0 ? (
          <p className="px-4 py-6 text-sm text-[#5B6470]">Todavía no guardaste productos en esta sesión.</p>
        ) : (
          <ul className="sj-carga-lista" data-testid="recent">
            {doneList.map((r) => (
              <li key={r.at}>
                <span className="min-w-0">
                  <span className="block truncate font-medium" title={r.name}>{r.name}</span>
                  <span className={`sj-chip ${r.kind === "alta" ? "sj-chip-ok" : r.kind === "precio" ? "sj-chip-aviso" : "sj-chip-neutro"}`} style={{ height: 20, fontSize: 11 }}>
                    {r.kind === "alta" ? "Creado" : r.kind === "precio" ? "Precio nuevo" : "Sin cambios"}
                  </span>
                </span>
                <span className="shrink-0 text-right font-medium num">{r.kind === "precio" ? <>{money(r.old)}<br />→ {money(r.price)}</> : money(r.price)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
