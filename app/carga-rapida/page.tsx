"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { getPosEmployee } from "@/lib/posSession";
import { parseMoneyInput } from "@/lib/cashShift";

// Fase 3 — Carga rápida de mercadería con lector de códigos de barras.
// Flujo: escanear (el lector "tipea" el código + Enter) → se consulta solo →
// foco en el precio → Enter guarda → confirmación → foco de vuelta al código.
// Nunca usa precios de SEPA. Solo toca nombre (en altas) y precio de venta.

type Product = { id: string; sku: string; plu: string | null; name: string; price: number; active: boolean; price_updated_at: string | null; is_weighted: boolean; exact: boolean };
type Lookup =
  | { status: "exists" | "exists_no_price"; code: string; product: Product }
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
  return `$${Number(n).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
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
  catalog: { text: "NUEVO · SEPA", cls: "bg-emerald-600", help: "No está cargado. Datos del catálogo SEPA: revisá el nombre y poné el precio." },
  none: { text: "DESCONOCIDO", cls: "bg-neutral-700", help: "No está cargado ni en SEPA. Escribí el nombre y el precio." },
  exists: { text: "YA EXISTE", cls: "bg-blue-600", help: "Escribí el precio nuevo y Enter, o Enter vacío para dejarlo igual." },
  exists_no_price: { text: "SIN PRECIO", cls: "bg-amber-500", help: "Está cargado pero sin precio. Poné el precio y Enter." },
  inactive: { text: "DESACTIVADO", cls: "bg-orange-600", help: "Este código existe pero está desactivado. Podés reactivarlo (queda registrado) o pasar al siguiente." },
  conflict: { text: "CONFLICTO", cls: "bg-red-600", help: "Hay más de un producto activo con este código. No se elige ninguno: revisalos en Catálogo." },
  scale: { text: "BALANZA", cls: "bg-purple-600", help: "Es una etiqueta de balanza. Los pesables se cargan por PLU en Catálogo." },
  invalid: { text: "CÓDIGO INVÁLIDO", cls: "bg-red-600", help: "El código leído no es válido. Volvé a escanear." },
};

export default function CargaRapidaPage() {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [code, setCode] = useState("");
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [looking, setLooking] = useState(false);
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [price, setPrice] = useState("");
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
      } else if (json.status === "none") {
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
    const isNew = lookup.status === "catalog" || lookup.status === "none";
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
        ? { action: "create", code: lookup.code, name: name.trim(), price: value }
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

  if (allowed === null) return <main className="p-4 text-sm text-neutral-500">Cargando…</main>;
  if (!allowed) {
    return (
      <main className="mx-auto max-w-xl p-4">
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">La carga rápida es solo para supervisores.</div>
      </main>
    );
  }

  const status = lookup?.status;
  const badge = status ? BADGE[status] : null;
  const isNew = status === "catalog" || status === "none";
  const isExisting = status === "exists" || status === "exists_no_price";
  const canSave = isNew || isExisting;
  const existing = lookup && (lookup.status === "exists" || lookup.status === "exists_no_price") ? lookup.product : null;

  return (
    <main className="mx-auto max-w-4xl space-y-4 p-3 sm:p-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Carga rápida</h1>
          <p className="text-sm text-neutral-500">Escaneá, poné el precio y Enter. Esc limpia. Los precios de SEPA nunca se usan.</p>
        </div>
        <div className="flex gap-2 text-center text-xs" data-testid="counters">
          <div className="rounded-xl border bg-white px-3 py-2"><div className="text-xl font-bold text-emerald-700" data-testid="count-created">{counters.created}</div>creados</div>
          <div className="rounded-xl border bg-white px-3 py-2"><div className="text-xl font-bold text-blue-700" data-testid="count-updated">{counters.updated}</div>precios nuevos</div>
          <div className="rounded-xl border bg-white px-3 py-2"><div className="text-xl font-bold text-neutral-700" data-testid="count-unchanged">{counters.unchanged}</div>sin cambios</div>
          <button type="button" className="self-end text-[11px] text-neutral-400 underline" onClick={() => setCounters({ created: 0, updated: 0, unchanged: 0 })}>reiniciar</button>
        </div>
      </header>

      {flash && (
        <div key={flash.at} role="status" data-testid="flash" className={`rounded-xl px-4 py-3 text-sm font-medium ${Number.isNaN(flash.price) ? "bg-amber-100 text-amber-900" : "bg-emerald-600 text-white"}`}>
          {Number.isNaN(flash.price)
            ? flash.name
            : flash.kind === "alta" ? `✓ Creado: ${flash.name} — ${money(flash.price)}`
            : flash.kind === "precio" ? `✓ Precio actualizado: ${flash.name} — ${money(flash.old)} → ${money(flash.price)}`
            : `✓ Sin cambios: ${flash.name} — ${money(flash.price)}`}
        </div>
      )}

      <section className="space-y-4 rounded-2xl border bg-white p-4 shadow-sm sm:p-5">
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-neutral-700">Código de barras</span>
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
            className="w-full rounded-xl border-2 border-neutral-300 px-4 py-4 font-mono text-2xl tracking-wider outline-none focus:border-black"
          />
        </label>

        {looking && <div className="text-sm text-neutral-500">Buscando…</div>}

        {lookup && badge && (
          <div className="space-y-4" data-testid="result" data-status={status}>
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded-full px-3 py-1 text-xs font-bold text-white ${badge.cls}`} data-testid="badge">{badge.text}</span>
              <span className="text-sm text-neutral-600">{badge.help}</span>
            </div>

            {lookup.status === "catalog" && (
              <div className="text-xs text-neutral-500" data-testid="sepa-ref">
                SEPA: {[lookup.catalog.nombre, lookup.catalog.marca, [lookup.catalog.cantidad, lookup.catalog.unidad].filter(Boolean).join(" ")].filter(Boolean).join(" · ")}
              </div>
            )}

            {existing && (
              <div className="rounded-xl bg-neutral-50 p-3">
                <div className="text-lg font-semibold" data-testid="existing-name">{existing.name}</div>
                <div className="text-sm text-neutral-600" data-testid="existing-price">
                  Código {existing.sku}{existing.exact ? "" : " (equivalente)"} · Precio actual <b>{existing.price > 0 ? money(existing.price) : "sin precio"}</b>
                  {existing.price_updated_at && existing.price > 0 ? ` · actualizado el ${dateAR(existing.price_updated_at)}` : ""}
                </div>
              </div>
            )}

            {(lookup.status === "inactive" || lookup.status === "conflict") && (
              <ul className="divide-y rounded-xl border" data-testid="product-list">
                {lookup.products.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                    <span><b>{p.name}</b> · código {p.sku} · {p.price > 0 ? money(p.price) : "sin precio"} {p.active ? "" : "· desactivado"}</span>
                    {lookup.status === "inactive" && (
                      <button type="button" disabled={saving} onClick={() => void reactivate(p)} className="rounded-lg bg-orange-600 px-3 py-1.5 font-semibold text-white disabled:opacity-50">
                        Reactivar
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {lookup.status === "scale" && (
              <div className="rounded-xl bg-purple-50 p-3 text-sm text-purple-900">PLU {lookup.plu} · importe de la etiqueta {money(lookup.label_price)}</div>
            )}

            {canSave && (
              <div className="grid gap-3 sm:grid-cols-3">
                {isNew && (
                  <label className="block sm:col-span-2">
                    <span className="mb-1 block text-sm font-medium text-neutral-700">Nombre</span>
                    <input
                      ref={nameRef}
                      data-testid="name"
                      value={name}
                      onChange={(e) => { setName(e.target.value); setNameTouched(true); }}
                      onKeyDown={onNameKeyDown}
                      maxLength={200}
                      autoComplete="off"
                      className="w-full rounded-xl border px-3 py-3 text-lg"
                    />
                    {lookup.status === "catalog" && nameTouched && name !== lookup.suggested_name && (
                      <span className="text-xs text-neutral-500">Editado a mano: se guarda tal cual.</span>
                    )}
                  </label>
                )}
                <label className={`block ${isNew ? "" : "sm:col-span-3"}`}>
                  <span className="mb-1 block text-sm font-medium text-neutral-700">
                    {isExisting && status === "exists" ? "Precio nuevo (Enter vacío = igual)" : "Precio de venta"}
                  </span>
                  <div className="flex items-center rounded-xl border-2 border-neutral-300 px-3 focus-within:border-black">
                    <span className="text-neutral-400">$</span>
                    <input
                      ref={priceRef}
                      data-testid="price"
                      value={price}
                      onChange={(e) => setPrice(e.target.value)}
                      onKeyDown={onPriceKeyDown}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder={existing && existing.price > 0 ? String(existing.price).replace(".", ",") : "0"}
                      className="w-full bg-transparent px-2 py-3 text-2xl font-semibold outline-none"
                    />
                  </div>
                </label>
              </div>
            )}

            {canSave && (
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" data-testid="save" disabled={saving} onClick={() => void save()} className="rounded-xl bg-black px-6 py-3 font-semibold text-white disabled:opacity-50">
                  {saving ? "Guardando…" : "Guardar (Enter)"}
                </button>
                <button type="button" onClick={resetForNext} className="rounded-xl border px-4 py-3 text-sm">Siguiente (Esc)</button>
              </div>
            )}
          </div>
        )}

        {error && <div role="alert" data-testid="error" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}
      </section>

      {recent.length > 0 && (
        <section className="rounded-2xl border bg-white p-4">
          <div className="mb-2 flex items-center justify-between text-sm">
            <span className="font-semibold">Últimos guardados</span>
            <span className="text-xs text-neutral-400">{lastMs.lookup !== undefined ? `búsqueda ${lastMs.lookup} ms` : ""}{lastMs.save !== undefined ? ` · guardado ${lastMs.save} ms` : ""}</span>
          </div>
          <ul className="divide-y text-sm" data-testid="recent">
            {recent.filter((r) => !Number.isNaN(r.price)).map((r) => (
              <li key={r.at} className="flex justify-between py-1.5">
                <span><span className="mr-2 text-xs uppercase text-neutral-400">{r.kind === "alta" ? "alta" : r.kind === "precio" ? "precio" : "igual"}</span>{r.name}</span>
                <span className="font-medium">{r.kind === "precio" ? `${money(r.old)} → ${money(r.price)}` : money(r.price)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="text-xs text-neutral-400">
        El precio es el mismo para todas las sucursales. No cambia stock, costos ni ofertas. Para pesables, PLU o stock inicial usá <Link href="/catalogo" className="underline">Catálogo</Link>.
      </p>
    </main>
  );
}
