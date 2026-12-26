"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { getPosEmployee } from "@/lib/posSession";

type Store = { id: string; name: string };
type Supplier = { id: string; name: string };

type Row = {
  id: string;
  sku: string | null;
  name: string;
  stock: number | null;
  is_weighted?: boolean | null;
  active?: boolean | null;
};

type DbCheck = {
  loading: boolean;
  stock: number | null; // null = sin fila en product_stocks
  updated_at: string | null;
  error: string | null;
};

export default function StockPage() {
  const [stores, setStores] = useState<Store[]>([]);
  const [storeId, setStoreId] = useState<string>("");

  // único buscador (sirve para nombre o SKU)
  const [query, setQuery] = useState<string>("");

  // Filtro por proveedor — "" = Todos, "none" = sin proveedor asignado,
  // cualquier otro valor = supplier_id. Se combina con búsqueda/sucursal,
  // igual que en /products (products_with_stock ya acepta p_supplier_id).
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [supplierId, setSupplierId] = useState<string>("");

  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  // A1: un cajero necesita código + PIN de supervisor para guardar stock.
  // El servidor es quien valida; esto solo junta los datos.
  const [authOpen, setAuthOpen] = useState(false);
  const [supCode, setSupCode] = useState("");
  const [supPin, setSupPin] = useState("");

  // Fase 4: paginación en el SERVIDOR. `rows` es solo la página actual y
  // `total` la cantidad de productos que cumplen el filtro.
  const pageSize = 200;
  const [page, setPage] = useState<number>(0);
  const [total, setTotal] = useState<number>(0);
  const [lastMs, setLastMs] = useState<number | null>(null);

  // cambios: product_id -> stock nuevo (string para permitir vacío)
  const [newStockById, setNewStockById] = useState<Record<string, string>>({});
  // Fase 4: foto del producto al momento de editarlo, para que los cambios
  // sobrevivan al cambiar de página o de búsqueda, y sucursal a la que
  // pertenecen (nunca se guardan en otra).
  const [editSnapById, setEditSnapById] = useState<Record<string, Row>>({});
  const [editStoreId, setEditStoreId] = useState<string>("");

  // ✅ verificación contra DB (product_stocks) bajo demanda
  const [dbCheckById, setDbCheckById] = useState<Record<string, DbCheck>>({});

  // ref para enfocar el primer input de la página actual
  const firstInputRef = useRef<HTMLInputElement | null>(null);

  // ✅ evita que respuestas viejas pisen las nuevas (race condition)
  const searchSeq = useRef(0);

  const hasAnyTypedChanges = useMemo(() => {
    return Object.values(newStockById).some((v) => v !== undefined && v !== "");
  }, [newStockById]);

  function getStoreName(id: string) {
    const s = stores.find((x) => x.id === id);
    return s?.name ?? id.slice(0, 8);
  }

  function confirmDiscardIfNeeded(actionLabel: string, storeIdForMsg?: string) {
    if (!hasAnyTypedChanges) return true;
    const storeLabel = storeIdForMsg ? `\nSucursal: ${getStoreName(storeIdForMsg)}\n` : "\n";
    return window.confirm(
      `Tenés cambios de stock sin guardar.${storeLabel}\nSi continuás, se van a limpiar.\n\n¿Querés continuar con: ${actionLabel}?`
    );
  }

  async function loadStores() {
    const res = await fetch("/api/stores", { cache: "no-store" });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.error ?? `Error ${res.status}`);

    const data = (json?.stores ?? []) as Store[];
    setStores(data);
    if (!storeId && data.length) setStoreId(data[0].id);
  }

  // ✅ Verificar stock real en DB (product_stocks) para ESTA sucursal
  async function checkDbStock(productId: string) {
    if (!storeId) return;

    setDbCheckById((prev) => ({
      ...prev,
      [productId]: { loading: true, stock: null, updated_at: null, error: null },
    }));

    try {
      const params = new URLSearchParams({ store_id: storeId, product_id: productId });
      const res = await fetch(`/api/stock/check?${params.toString()}`, { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error ?? `Error ${res.status}`);

      const row = json?.data ?? null;

      setDbCheckById((prev) => ({
        ...prev,
        [productId]: {
          loading: false,
          stock: row ? Number(row.stock) : null,
          updated_at: row ? row.updated_at : null,
          error: null,
        },
      }));
    } catch (e: any) {
      setDbCheckById((prev) => ({
        ...prev,
        [productId]: { loading: false, stock: null, updated_at: null, error: e?.message ?? String(e) },
      }));
    }
  }

  /**
   * search (fase 4): pide UNA página al servidor (page_mode). Los cambios
   * tipeados se conservan siempre (están guardados con su foto del producto);
   * solo se descartan al cambiar de sucursal, con confirmación.
   * storeOverride: permite buscar contra una sucursal específica (snapshot)
   */
  async function search(opts?: {
    forceQuery?: string | null;
    storeOverride?: string;
    page?: number;
  }): Promise<{ count: number }> {
    const effectiveStoreId = (opts?.storeOverride ?? storeId) || "";
    if (!effectiveStoreId) return { count: 0 };

    const forceQuery = opts?.forceQuery ?? undefined;
    const targetPage = Math.max(0, opts?.page ?? 0);

    // ✅ cada búsqueda tiene un id; si llega una respuesta vieja, se ignora
    const mySeq = ++searchSeq.current;

    setLoading(true);
    try {
      const q = forceQuery !== undefined ? forceQuery : query?.trim() ? query.trim() : null;

      const res = await fetch("/api/products/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          store_id: effectiveStoreId,
          query: q,
          page_mode: true,
          page: targetPage,
          page_size: pageSize,
          ...(supplierId ? { supplier_id: supplierId } : {}),
        }),
      });
      if (!res.ok) throw new Error(`Error ${res.status}`);

      const json = (await res.json()) as { store_id?: string; total?: number; rows?: any[]; ms?: number };

      // ✅ si esta respuesta no es la última, ignorar (evita pisadas)
      if (mySeq !== searchSeq.current) return { count: rows.length };
      // ✅ nunca mostrar el stock de otra sucursal
      if (json.store_id !== effectiveStoreId) throw new Error("La respuesta no corresponde a la sucursal elegida");
      const data = json.rows ?? [];

      const mappedAll: Row[] = data.map((x) => ({
        id: x.id,
        sku: x.sku ?? null,
        name: x.name,
        stock:
          x.stock == null
            ? null
            : typeof x.stock === "number"
            ? x.stock
            : Number(x.stock),
        is_weighted: x.is_weighted ?? null,
        active: typeof x.active === "boolean" ? x.active : x.active ?? null,
      }));

      // el servidor ya devuelve solo activos
      const filtered = mappedAll.filter((r) => r.active !== false);

      setRows(filtered);
      setTotal(Number(json.total) || 0);
      setPage(targetPage);
      setLastMs(typeof json.ms === "number" ? json.ms : null);

      setTimeout(() => {
        if (mySeq !== searchSeq.current) return;
        firstInputRef.current?.focus();
      }, 50);

      return { count: filtered.length };
    } catch (e: any) {
      if (mySeq === searchSeq.current) {
        alert(`Error buscando productos: ${e?.message ?? e}`);
      }
      return { count: rows.length };
    } finally {
      if (mySeq === searchSeq.current) setLoading(false);
    }
  }

  async function goPrevPage() {
    if (page === 0) return;
    await search({ page: page - 1 });
  }

  async function goNextPage() {
    if ((page + 1) * pageSize >= total) return;
    await search({ page: page + 1 });
  }

  async function runSearchSmart() {
    const t = query.trim();
    await search({ forceQuery: t || null, page: 0 });
  }

  function setRowNewStock(r: Row, value: string) {
    setNewStockById((prev) => ({ ...prev, [r.id]: value }));
    setEditSnapById((prev) => (prev[r.id] ? prev : { ...prev, [r.id]: r }));
    setEditStoreId(storeId);
  }

  function clearRowNewStock(productId: string) {
    setNewStockById((prev) => {
      const next = { ...prev };
      delete next[productId];
      return next;
    });
    setEditSnapById((prev) => {
      const next = { ...prev };
      delete next[productId];
      return next;
    });
  }

  function copyRowCurrentToNew(r: Row) {
    const current = Number(r.stock ?? 0);
    setRowNewStock(r, String(current));
  }

  const pageRows = rows;

  function copyVisiblePageToNew() {
    setNewStockById((prev) => {
      const next = { ...prev };
      for (const r of pageRows) {
        const existing = next[r.id];
        if (existing !== undefined && existing !== "") continue;
        next[r.id] = String(Number(r.stock ?? 0));
      }
      return next;
    });
    setEditSnapById((prev) => {
      const next = { ...prev };
      for (const r of pageRows) if (!next[r.id]) next[r.id] = r;
      return next;
    });
    setEditStoreId(storeId);
  }

  // Cambios de TODAS las páginas: se calculan con la foto de cada producto
  // (o con la fila de la página actual, si está a la vista y es más nueva).
  const changes = useMemo(() => {
    const list: Array<{ id: string; name: string; current: number; next: number; delta: number }> = [];
    const visible = new Map(rows.map((r) => [r.id, r]));
    for (const [id, v] of Object.entries(newStockById)) {
      if (v === undefined || v === "") continue;
      const parsed = Number(v);
      if (!Number.isFinite(parsed)) continue;
      const r = visible.get(id) ?? editSnapById[id];
      if (!r) continue;
      const current = Number(r.stock ?? 0);
      if (parsed === current) continue;
      list.push({ id, name: r.name, current, next: parsed, delta: parsed - current });
    }
    return list;
  }, [rows, newStockById, editSnapById]);

  const changesCount = changes.length;

  const changesSummary = useMemo(() => {
    let up = 0;
    let down = 0;
    for (const c of changes) {
      if (c.delta > 0) up += 1;
      if (c.delta < 0) down += 1;
    }
    return { up, down };
  }, [changes]);

  function requestSave() {
    if (!storeId) return;
    if (changesCount === 0) {
      alert("No hay cambios para guardar.");
      return;
    }
    if (getPosEmployee()?.role === "supervisor") {
      void saveAll();
      return;
    }
    setSupCode("");
    setSupPin("");
    setAuthOpen(true);
  }

  async function saveAll(supervisor?: { code: string; pin: string }, mode: "estricto" | "conservar_ventas" | "conteo_exacto" = "estricto") {
    if (!storeId) return;
    if (changesCount === 0) {
      alert("No hay cambios para guardar.");
      return;
    }

    // ✅ snapshot para que NO haya dudas de a qué sucursal se guardó
    const storeIdSnap = storeId;
    const storeNameSnap = getStoreName(storeIdSnap);
    // ✅ fase 4: los cambios se tipearon en ESTA sucursal (nunca se mezclan)
    if (editStoreId && editStoreId !== storeIdSnap) {
      alert("Los cambios tipeados son de otra sucursal. Se descartan por seguridad: volvé a cargarlos.");
      setNewStockById({});
      setEditSnapById({});
      return;
    }

    if (mode === "estricto") {
      const ok = window.confirm(
        `Sucursal: ${storeNameSnap}\n\nVas a guardar ${changesCount} cambio(s) de stock.\n\n↑ ${changesSummary.up}  ↓ ${changesSummary.down}\n\n¿Confirmás?`
      );
      if (!ok) return;
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/stock/adjust`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          store_id: storeIdSnap,
          reason: "Ajuste manual (Inventario)",
          // Fase 4.1: "expected" = stock que mostraba la pantalla cuando se contó.
          changes: changes.map((c) => ({ product_id: c.id, stock: c.next, expected: c.current })),
          mode,
          ...(supervisor ? { supervisor_code: supervisor.code, supervisor_pin: supervisor.pin } : {}),
        }),
      });

      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean; error?: string; conflict?: boolean;
        conflicts?: Array<{ product_id: string; seen: number; current: number; counted: number; moved: number }>;
        results?: Array<{ product_id: string; stored: number }>;
      };
      if (res.status === 409 && json?.conflict) {
        // Fase 4.1: otra caja vendió (o alguien ajustó) mientras se contaba.
        // No se guardó nada; el supervisor elige cómo aplicar el conteo.
        const list = json.conflicts ?? [];
        const lines = list.slice(0, 8).map((k) => {
          const name = changes.find((c) => c.id === k.product_id)?.name ?? k.product_id.slice(0, 8);
          return `• ${name}: veías ${k.seen}, ahora hay ${k.current} (${k.moved > 0 ? "+" : ""}${k.moved}); contaste ${k.counted} → quedaría ${Math.max(0, k.counted + k.moved)}`;
        });
        setSaving(false);
        const keep = window.confirm(
          `El stock cambió mientras contabas (se vendió o se ajustó):\n\n${lines.join("\n")}${list.length > 8 ? "\n…" : ""}\n\n` +
            "ACEPTAR = aplicar el conteo descontando lo que se movió después de contar (recomendado si contaste antes de esas ventas).\n" +
            "CANCELAR = ver otras opciones.",
        );
        if (keep) return await saveAll(supervisor, "conservar_ventas");
        const exact = window.confirm("¿Aplicar el número contado tal cual? (solo si contaste DESPUÉS de esas ventas)\n\nCANCELAR = no guardar nada y revisar.");
        if (exact) return await saveAll(supervisor, "conteo_exacto");
        return;
      }
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error ?? `${res.status} ${res.statusText}`);
      }

      // ✅ UI inmediata
      const stored = new Map((json?.results ?? []).map((r) => [r.product_id, Number(r.stored)]));
      const nextById = new Map(changes.map((c) => [c.id, stored.get(c.id) ?? c.next]));
      setRows((prev) =>
        prev.map((r) => (nextById.has(r.id) ? { ...r, stock: nextById.get(r.id)! } : r))
      );

      // limpiamos inputs “Stock nuevo”
      setNewStockById({});
      setEditSnapById({});
      setDbCheckById({});

      // refrescar la página actual desde el servidor (con snapshot de sucursal)
      await search({ storeOverride: storeIdSnap, page });

      alert(`Stock guardado correctamente ✅\nSucursal: ${storeNameSnap}`);
    } catch (e: any) {
      alert(`Error guardando stock: ${e?.message ?? e}`);
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    loadStores();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    fetch("/api/suppliers")
      .then((r) => r.json())
      .then((j) => { if (Array.isArray(j?.suppliers)) setSuppliers(j.suppliers); })
      .catch(console.error);
  }, []);

  // ✅ Al cambiar sucursal: limpiar UI vieja y recargar seguro
  useEffect(() => {
    if (!storeId) return;

    // invalida búsquedas en vuelo
    searchSeq.current += 1;

    // limpiar “mezcla visual”
    setRows([]);
    setTotal(0);
    setPage(0);
    setDbCheckById({});

    // cargar
    void search({ storeOverride: storeId, page: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId]);

  // Cambiar de proveedor: recarga con el mismo criterio (búsqueda actual) —
  // se combina con lo que ya esté elegido, no lo pisa. No pide confirmación
  // de descarte porque, a diferencia de cambiar de sucursal, no cambia el
  // contexto de guardado.
  useEffect(() => {
    if (!storeId) return;
    void search({ storeOverride: storeId, page: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supplierId]);

  // Fase 4: aviso del navegador si se cierra/recarga con ajustes sin guardar.
  useEffect(() => {
    if (changes.length === 0) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [changes.length]);

  const canGoNext = useMemo(() => {
    if (loading || saving) return false;
    return (page + 1) * pageSize < total;
  }, [loading, saving, page, total]);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="mx-auto max-w-6xl space-y-4 overflow-x-hidden p-3 sm:p-4">
      <div className="flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold">Inventario</h1>
          <p className="text-sm text-gray-600">
            Nota: se muestran <b>solo productos activos</b>. <br />
            Tip: si ves un stock raro, tocá <b>“Ver DB”</b> para confirmar el valor real en <b>product_stocks</b>.
          </p>

          {storeId ? (
            <div className="inline-flex items-center gap-2 text-xs rounded-full border px-3 py-1 bg-white">
              <span className="text-neutral-500">Sucursal actual:</span>
              <b>{getStoreName(storeId)}</b>
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap gap-2 items-center">
          <button
            className="px-3 py-2 rounded-lg border hover:bg-gray-50 disabled:opacity-50"
            onClick={() => search({ page })}
            disabled={loading || saving || !storeId}
          >
            Recargar
          </button>

          <button
            className="px-3 py-2 rounded-lg bg-black text-white hover:opacity-90 disabled:opacity-50"
            onClick={requestSave}
            disabled={saving || loading || changesCount === 0 || !storeId}
          >
            {saving ? "Guardando..." : `Guardar (${changesCount})`}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="p-3 rounded-xl border bg-white space-y-2">
          <div className="text-sm font-medium">Sucursal</div>
          <select
            className="w-full border rounded-lg px-3 py-2"
            value={storeId}
            onChange={(e) => {
              const next = e.target.value;
              if (!confirmDiscardIfNeeded("Cambiar sucursal", storeId)) return;
              setNewStockById({});
              setEditSnapById({});
              setEditStoreId("");
              setDbCheckById({});
              setStoreId(next);
            }}
            disabled={saving}
          >
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>

          <div className="text-xs text-gray-500">
            Tip: antes de guardar, mirá que diga <b>“Sucursal actual”</b> arriba.
          </div>
        </div>

        <div className="p-3 rounded-xl border bg-white space-y-2">
          <div className="text-sm font-medium">Proveedor</div>
          <select
            className="w-full border rounded-lg px-3 py-2"
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
            disabled={saving}
          >
            <option value="">Todos</option>
            <option value="none">Sin proveedor</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>

          <div className="text-xs text-gray-500">
            Se combina con la búsqueda y la sucursal elegida.
          </div>
        </div>

        <div className="p-3 rounded-xl border bg-white space-y-2">
          <div className="text-sm font-medium">Buscar (nombre / SKU)</div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              className="w-full border rounded-lg px-3 py-2"
              placeholder="Ej: coca / 779..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") runSearchSmart();
              }}
              disabled={!storeId || saving}
            />
            <button
              className="rounded-lg border px-3 py-2 hover:bg-gray-50 disabled:opacity-50 sm:w-auto"
              onClick={runSearchSmart}
              disabled={loading || saving || !storeId}
            >
              Buscar
            </button>
          </div>
          <div className="text-xs text-gray-500">
            Tip: si escaneás un código (solo números), busca rápido.
          </div>
        </div>
      </div>

      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
        <div className="text-sm text-gray-600">
          {loading ? (
            "Cargando..."
          ) : (
            <>
              Productos: <b data-testid="stock-total">{total.toLocaleString("es-AR")}</b> (activos)
              {lastMs !== null && <span className="ml-1 text-xs text-gray-400">· {lastMs} ms</span>}
            </>
          )}
          {changesCount > 0 && (
            <span className="ml-2" data-testid="pending-changes">
              • Cambios sin guardar: <b>{changesCount}</b> (↑ {changesSummary.up} / ↓ {changesSummary.down})
            </span>
          )}
        </div>

        <div className="flex gap-2">
          <button
            className="px-3 py-2 rounded-lg border hover:bg-gray-50 disabled:opacity-50"
            onClick={copyVisiblePageToNew}
            disabled={loading || saving || pageRows.length === 0}
          >
            Copiar visibles (actual → nuevo)
          </button>
        </div>
      </div>

      {changesCount > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="pending-banner">
          <b>{changesCount} ajuste{changesCount > 1 ? "s" : ""} sin guardar</b> en {getStoreName(editStoreId || storeId)}
          {(() => {
            const visible = new Set(rows.map((r) => r.id));
            const elsewhere = changes.filter((c) => !visible.has(c.id));
            return elsewhere.length > 0 ? (
              <span>
                {" "}— {elsewhere.length} en otras páginas o búsquedas: {elsewhere.slice(0, 4).map((c) => `${c.name} (${c.current} → ${c.next})`).join(", ")}
                {elsewhere.length > 4 ? "…" : ""}
              </span>
            ) : null;
          })()}
          . Se conservan al cambiar de página; tocá <b>Guardar</b> para aplicarlos.
        </div>
      )}

      <div className="space-y-3 md:hidden">
        {pageRows.length === 0 ? (
          <div className="rounded-2xl border bg-white p-4 text-center text-sm text-gray-500">
            {loading ? "Cargando..." : "Sin resultados."}
          </div>
        ) : (
          pageRows.map((r, idx) => {
            const current = Number(r.stock ?? 0);
            const typed = newStockById[r.id];
            const parsed = typed === undefined || typed === "" ? null : Number(typed);
            const delta = parsed === null || !Number.isFinite(parsed) ? null : parsed - current;
            const db = dbCheckById[r.id];
            const dbMismatch = db && !db.loading && db.error == null && db.stock != null && Number.isFinite(db.stock) && db.stock !== current;
            return (
              <article key={r.id} className="rounded-2xl border bg-white p-3 shadow-sm">
                <div className="font-semibold leading-snug">{r.name}</div>
                <div className="mt-1 text-xs text-gray-500">SKU: {r.sku ?? "-"}{r.is_weighted ? " · Pesable" : ""}</div>
                <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
                  <div className="rounded-xl bg-neutral-50 p-2">
                    <div className="text-[11px] uppercase tracking-wide text-neutral-500">Stock actual</div>
                    <div className={`text-xl font-semibold ${current < 0 ? "text-red-700" : ""}`}>{current}</div>
                    {dbMismatch ? <div className="mt-1 text-xs text-amber-700">No coincide con DB</div> : null}
                    {db && !db.loading && db.error == null ? <div className="text-xs text-gray-500">DB: {db.stock === null ? "sin fila" : db.stock}</div> : null}
                  </div>
                  <label className="rounded-xl bg-neutral-50 p-2 text-[11px] uppercase tracking-wide text-neutral-500">
                    Stock nuevo
                    <input
                      ref={idx === 0 ? firstInputRef : undefined}
                      className="mt-1 w-full rounded-lg border px-2 py-2 text-right text-base normal-case tabular-nums"
                      inputMode="numeric"
                      placeholder="(vacío)"
                      value={typed ?? ""}
                      onChange={(e) => setRowNewStock(r, e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Escape") clearRowNewStock(r.id); }}
                    />
                  </label>
                </div>
                <div className="mt-3 flex items-center justify-between gap-2">
                  <div className="text-sm">
                    Δ {delta === null || !Number.isFinite(delta) ? <span className="text-gray-400">—</span> : delta === 0 ? <span className="text-gray-600">0</span> : delta > 0 ? <span className="text-green-700">+{delta}</span> : <span className="text-red-700">{delta}</span>}
                  </div>
                  <div className="flex gap-2">
                    <button className="rounded-lg border px-3 py-2 text-sm" onClick={() => checkDbStock(r.id)} disabled={loading || saving || !storeId || (db?.loading ?? false)}>{db?.loading ? "..." : "Ver DB"}</button>
                    <button className="rounded-lg border px-3 py-2 text-sm" onClick={() => copyRowCurrentToNew(r)}>=</button>
                    <button className="rounded-lg border px-3 py-2 text-sm" onClick={() => clearRowNewStock(r.id)}>×</button>
                  </div>
                </div>
                {db?.error ? <div className="mt-2 text-xs text-red-600">{db.error}</div> : null}
              </article>
            );
          })
        )}
      </div>

      <div className="hidden rounded-xl border overflow-hidden bg-white md:block">
        <div className="overflow-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50">
              <tr>
                <th className="p-2 text-left">Producto</th>
                <th className="p-2 text-left">SKU</th>
                <th className="p-2 text-right">Stock actual</th>
                <th className="p-2 text-right">Stock nuevo</th>
                <th className="p-2 text-right">Δ</th>
                <th className="p-2 text-right">Ver DB</th>
                <th className="p-2"></th>
              </tr>
            </thead>
            <tbody>
              {pageRows.map((r, idx) => {
                const current = Number(r.stock ?? 0);
                const typed = newStockById[r.id];
                const parsed = typed === undefined || typed === "" ? null : Number(typed);
                const delta = parsed === null || !Number.isFinite(parsed) ? null : parsed - current;

                const db = dbCheckById[r.id];
                const dbMismatch =
                  db && !db.loading && db.error == null && db.stock != null && Number.isFinite(db.stock) && db.stock !== current;

                return (
                  <tr key={r.id} className="border-t">
                    <td className="p-2">
                      <div className="font-medium">{r.name}</div>
                      {r.is_weighted ? <div className="text-xs text-gray-500">Pesable</div> : null}
                    </td>

                    <td className="p-2 text-gray-700">{r.sku ?? "-"}</td>

                    <td className="p-2 text-right tabular-nums">
                      <div className="flex flex-wrap items-center justify-end gap-1">
                        <span className={current < 0 ? "text-red-700 font-semibold" : "text-black"}>
                          {current}
                        </span>
                        {current < 0 ? (
                          <span className="text-[11px] px-2 py-0.5 rounded-full border bg-red-50 text-red-700 whitespace-nowrap">
                            NEGATIVO
                          </span>
                        ) : null}
                        {dbMismatch ? (
                          <span className="text-[11px] px-2 py-0.5 rounded-full border bg-yellow-50 text-yellow-800 whitespace-nowrap">
                            NO COINCIDE
                          </span>
                        ) : null}
                      </div>
                      {db && !db.loading && db.error == null ? (
                        <div className="text-[11px] text-gray-500 text-right">
                          DB: {db.stock === null ? "sin fila" : db.stock}
                        </div>
                      ) : null}
                    </td>

                    <td className="p-2 text-right">
                      <input
                        ref={idx === 0 ? firstInputRef : undefined}
                        className="w-28 text-right border rounded-lg px-2 py-1 tabular-nums"
                        inputMode="numeric"
                        placeholder="(vacío)"
                        value={typed ?? ""}
                        onChange={(e) => setRowNewStock(r, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") clearRowNewStock(r.id);
                        }}
                      />
                    </td>

                    <td className="p-2 text-right tabular-nums">
                      {delta === null || !Number.isFinite(delta) ? (
                        <span className="text-gray-400">—</span>
                      ) : delta === 0 ? (
                        <span className="text-gray-500">0</span>
                      ) : delta > 0 ? (
                        <span className="text-green-700">+{delta}</span>
                      ) : (
                        <span className="text-red-700">{delta}</span>
                      )}
                    </td>

                    <td className="p-2 text-right">
                      <button
                        className="px-2 py-1 rounded-lg border hover:bg-gray-50 disabled:opacity-50"
                        onClick={() => checkDbStock(r.id)}
                        disabled={loading || saving || !storeId || (db?.loading ?? false)}
                        title="Consulta product_stocks directo para esta sucursal"
                      >
                        {db?.loading ? "..." : "Ver DB"}
                      </button>
                      {db?.error ? (
                        <div className="text-[11px] text-red-600 mt-1 max-w-[220px] text-right">
                          {db.error}
                        </div>
                      ) : null}
                      {db && !db.loading && db.error == null && db.updated_at ? (
                        <div className="text-[11px] text-gray-500 mt-1 text-right">
                          upd: {db.updated_at}
                        </div>
                      ) : null}
                    </td>

                    <td className="p-2 text-right">
                      <div className="flex gap-2 justify-end">
                        <button
                          className="px-2 py-1 rounded-lg border hover:bg-gray-50"
                          onClick={() => copyRowCurrentToNew(r)}
                          title="Copiar actual → nuevo"
                        >
                          =
                        </button>
                        <button
                          className="px-2 py-1 rounded-lg border hover:bg-gray-50"
                          onClick={() => clearRowNewStock(r.id)}
                          title="Limpiar"
                        >
                          ×
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}

              {pageRows.length === 0 && (
                <tr>
                  <td className="p-6 text-center text-gray-500" colSpan={7}>
                    {loading ? "Cargando..." : "Sin resultados."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between gap-2 p-3 border-t bg-gray-50">
          <div className="text-xs text-gray-600">
            Página <b data-testid="stock-page">{page + 1}</b> de <b>{totalPages}</b>
          </div>
          <div className="flex gap-2">
            <button
              className="px-3 py-2 rounded-lg border hover:bg-white disabled:opacity-50"
              onClick={goPrevPage}
              disabled={loading || saving || page === 0}
            >
              ← Anterior
            </button>
            <button
              className="px-3 py-2 rounded-lg border hover:bg-white disabled:opacity-50"
              onClick={goNextPage}
              disabled={!canGoNext}
            >
              Siguiente →
            </button>
          </div>
        </div>
      </div>
      {authOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="stock-auth-title">
          <form
            className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              const code = supCode.trim();
              const pin = supPin.trim();
              if (!code || !pin) return;
              setAuthOpen(false);
              setSupPin("");
              void saveAll({ code, pin });
            }}
          >
            <h2 id="stock-auth-title" className="text-lg font-semibold">Autorización de supervisor</h2>
            <p className="text-sm text-gray-600">Modificar el stock requiere que un supervisor ingrese su código y PIN.</p>
            <input className="w-full rounded-lg border px-3 py-2" placeholder="Código de supervisor" autoComplete="off" value={supCode} onChange={(e) => setSupCode(e.target.value)} autoFocus />
            <input className="w-full rounded-lg border px-3 py-2" placeholder="PIN" type="password" inputMode="numeric" autoComplete="off" value={supPin} onChange={(e) => setSupPin(e.target.value)} />
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" className="px-3 py-2 rounded-lg border" onClick={() => { setAuthOpen(false); setSupPin(""); }}>Cancelar</button>
              <button type="submit" className="px-3 py-2 rounded-lg bg-black text-white disabled:opacity-50" disabled={!supCode.trim() || !supPin.trim()}>Autorizar y guardar</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
