"use client";

import Icon from "@/app/_components/ui/Icon";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getPosEmployee } from "@/lib/posSession";
import { exportLabelsPDF } from "@/app/_utils/labelsPdf";
import toast from "react-hot-toast";

type ProductRow = {
  id: string;
  sku: string;
  name: string;
  price: number;
  effective_price: number;
  has_offer: boolean;
  offer_type: string | null;
  offer_value: number | null;
  qty_buy?: number | null;
  qty_pay?: number | null;
  is_weighted?: boolean | null;
  active?: boolean | null;
};

type LabelItem = {
  product: ProductRow;
  qty: number;
};

type Store = { id: string; name: string };
type Supplier = { id: string; name: string };

function fmt(n: number) {
  return n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function EtiquetasPage() {
  const router = useRouter();
  const [stores, setStores] = useState<Store[]>([]);
  const [storeId, setStoreId] = useState("");
  const [query, setQuery] = useState("");

  // Filtro por proveedor para "Todo el catálogo" — mismo criterio que
  // /products: "" = Todos, "none" = sin proveedor, o el supplier_id.
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [supplierId, setSupplierId] = useState("");
  const [results, setResults] = useState<ProductRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingAll, setLoadingAll] = useState(false);
  const [items, setItems] = useState<LabelItem[]>([]);
  const [generatingPdf, setGeneratingPdf] = useState(false);
  // Solo afecta el dibujo del PDF: deja el recuadro del precio en blanco.
  const [blankPrice, setBlankPrice] = useState(false);

  // "Todo el catálogo": traer todo lo que tiene precio, o solo lo que
  // cambió de precio recientemente (para no reimprimir todo de nuevo).
  const [catalogMode, setCatalogMode] = useState<"all" | "recent">("all");
  const [recentValue, setRecentValue] = useState(24);
  const [recentUnit, setRecentUnit] = useState<"hours" | "days">("hours");

  useEffect(() => {
    const emp = getPosEmployee();
    if (emp?.role !== "supervisor") { router.replace("/ventas"); return; }
    loadStores(emp.store_id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    fetch("/api/suppliers")
      .then((r) => r.json())
      .then((j) => { if (Array.isArray(j?.suppliers)) setSuppliers(j.suppliers); })
      .catch(() => {});
  }, []);

  async function loadStores(preferredStoreId: string | null) {
    try {
      const res = await fetch("/api/stores", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Error cargando sucursales");
      const list = Array.isArray(data?.stores) ? data.stores : [];
      if (list.length) {
        setStores(list);
        const match = preferredStoreId && list.find((s: Store) => s.id === preferredStoreId);
        setStoreId(match ? preferredStoreId! : list[0]?.id ?? "");
      }
    } catch (e: any) {
      toast.error(e?.message || "Error cargando sucursales");
    }
  }

  async function searchProducts() {
    if (!storeId) return;
    setLoading(true);
    try {
      const res = await fetch("/api/products/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ store_id: storeId, query: query || null, limit: 40 }),
      });
      const data = await res.json();
      const rows: ProductRow[] = Array.isArray(data)
        ? (data as ProductRow[]).filter((r) => r.active !== false)
        : [];

      // Lector de código de barras: si el texto ingresado matchea un SKU exacto, agregar directo
      const trimmed = query.trim();
      const exact = trimmed ? rows.find((r) => r.sku === trimmed) : undefined;
      if (exact) {
        addProduct(exact);
        setQuery("");
        setResults([]);
        return;
      }

      setResults(rows);
    } catch (e: any) {
      toast.error(e?.message || "Error buscando productos");
    } finally {
      setLoading(false);
    }
  }

  async function loadAllProducts() {
    if (!storeId) return;

    // En modo "recientes", ventana en horas (admite fracciones) — el
    // backend/RPC filtra por products.price_updated_at (ver
    // sql/products_price_updated_at.sql).
    const recentHours =
      catalogMode === "recent"
        ? Math.max(0.1, recentUnit === "days" ? recentValue * 24 : recentValue)
        : null;

    setLoadingAll(true);
    try {
      const res = await fetch("/api/products/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          store_id: storeId,
          query: null,
          all: true,
          ...(recentHours != null ? { recent_hours: recentHours } : {}),
          ...(supplierId ? { supplier_id: supplierId } : {}),
        }),
      });
      const data = await res.json();
      // Excluye productos sin precio cargado (price <= 0): imprimir una
      // etiqueta "$0" no sirve — el usuario los tenía que sacar a mano.
      // En modo "sin precio" sí entran: el precio se escribe a mano.
      const rows: ProductRow[] = Array.isArray(data)
        ? (data as ProductRow[]).filter((r) => r.active !== false && (blankPrice || Number(r.price) > 0))
        : [];
      const supplierSuffix = supplierScopeLabel ? ` de ${supplierScopeLabel}` : "";

      if (rows.length === 0) {
        toast(
          catalogMode === "recent"
            ? `No hay productos${supplierSuffix} con precio actualizado en ese rango`
            : `No se encontraron productos activos${supplierSuffix}${blankPrice ? "" : " con precio cargado"}`
        );
        return;
      }
      setItems(rows.map((p) => ({ product: p, qty: 1 })));
      toast.success(`${rows.length} productos${supplierSuffix} cargados`);
    } catch (e: any) {
      toast.error(e?.message || "Error cargando catálogo");
    } finally {
      setLoadingAll(false);
    }
  }

  function addProduct(p: ProductRow) {
    setItems((prev) => {
      const existing = prev.find((i) => i.product.id === p.id);
      if (existing) {
        return prev.map((i) => i.product.id === p.id ? { ...i, qty: i.qty + 1 } : i);
      }
      return [...prev, { product: p, qty: 1 }];
    });
    toast.success(`${p.name} agregado`);
  }

  function updateQty(id: string, qty: number) {
    if (qty < 1) return;
    setItems((prev) => prev.map((i) => i.product.id === id ? { ...i, qty } : i));
  }

  function removeItem(id: string) {
    setItems((prev) => prev.filter((i) => i.product.id !== id));
  }

  async function generatePdf() {
    const expanded = items.flatMap((item) => Array.from({ length: item.qty }, () => item.product));
    // Si se cargaron productos $0 en modo "sin precio" y después se lo
    // desactivó, avisar antes de imprimir etiquetas con "$0,00".
    const zeroCount = blankPrice ? 0 : items.filter((i) => !(Number(i.product.price) > 0)).length;
    if (zeroCount > 0 && !window.confirm(`${zeroCount} producto${zeroCount === 1 ? "" : "s"} de la lista no tiene${zeroCount === 1 ? "" : "n"} precio y va${zeroCount === 1 ? "" : "n"} a salir con "$0,00". ¿Imprimir igual?`)) return;
    setGeneratingPdf(true);
    try {
      const date = new Date().toISOString().slice(0, 10);
      await exportLabelsPDF(
        expanded,
        `etiquetas-${date}${blankPrice ? "-sin-precio" : ""}.pdf`,
        { blankPrice }
      );
    } catch (e: any) {
      toast.error(e?.message || "Error generando el PDF");
    } finally {
      setGeneratingPdf(false);
    }
  }

  const totalLabels = items.reduce((sum, i) => sum + i.qty, 0);

  // Etiqueta del botón de generación masiva — deja explícito a QUÉ alcance
  // (proveedor / todo el catálogo) y bajo qué modo va a traer TODOS los
  // productos que cumplan (sin el límite de 40 del buscador de al lado).
  const supplierScopeLabel =
    supplierId === "none" ? "sin proveedor" : suppliers.find((s) => s.id === supplierId)?.name ?? null;
  const bulkScopeText = supplierScopeLabel ? supplierScopeLabel : "todo el catálogo";
  const bulkModeText =
    catalogMode === "recent" ? "actualizados recientemente" : blankPrice ? "todos, incluso sin precio" : "con precio";

  return (
    <div className="max-w-7xl mx-auto px-3 py-4">
        <h1 className="text-2xl font-semibold mb-4">Etiquetas de góndola</h1>

        <select
          className="border rounded-lg px-3 py-2 w-full sm:w-auto sm:self-start mb-4"
          value={storeId}
          onChange={(e) => setStoreId(e.target.value)}
          aria-label="Sucursal"
        >
          {stores.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 mb-4">
          {/* Generación masiva: TODO el catálogo o TODO un proveedor, sin
              límite de resultados — separado del buscador de al lado, que
              siempre tiene un tope de 40 (a propósito, para agregar de a
              uno) y NO respeta este filtro de proveedor/modo. */}
          <div className="rounded-md border-2 border-[#B9CFE8] bg-blue-50/60 p-3 space-y-2">
            <div className="text-sm font-semibold text-blue-900">
              Generar etiquetas de todo el catálogo o de un proveedor
            </div>

            <select
              className="border rounded-lg px-3 py-2 w-full bg-white"
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
              aria-label="Proveedor"
            >
              <option value="">Proveedor: Todos</option>
              <option value="none">Proveedor: Sin proveedor</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>Proveedor: {s.name}</option>
              ))}
            </select>

            <div className="flex items-center gap-1.5 rounded-lg border bg-white px-2 py-1.5 text-sm w-full">
              <select
                className="bg-transparent text-sm outline-none"
                value={catalogMode}
                onChange={(e) => setCatalogMode(e.target.value as "all" | "recent")}
                aria-label="Rango"
              >
                <option value="all">{blankPrice ? "Todos (incluso sin precio)" : "Todos con precio"}</option>
                <option value="recent">Actualizados recientemente</option>
              </select>
              {catalogMode === "recent" && (
                <>
                  <input
                    type="number"
                    min={1}
                    className="w-14 border rounded px-1.5 py-0.5 text-sm text-right"
                    value={recentValue}
                    onChange={(e) => setRecentValue(Math.max(1, parseInt(e.target.value) || 1))}
                    aria-label="Cantidad"
                  />
                  <select
                    className="bg-transparent text-sm outline-none"
                    value={recentUnit}
                    onChange={(e) => setRecentUnit(e.target.value as "hours" | "days")}
                    aria-label="Unidad"
                  >
                    <option value="hours">horas</option>
                    <option value="days">días</option>
                  </select>
                </>
              )}
            </div>

            <label className="flex items-center gap-2 text-sm text-blue-900 cursor-pointer select-none">
              <input
                type="checkbox"
                className="w-4 h-4"
                checked={blankPrice}
                onChange={(e) => setBlankPrice(e.target.checked)}
              />
              Imprimir sin precio (incluye productos con precio $0)
            </label>

            <button
              className="w-full px-4 py-2.5 rounded-lg bg-[#1A5FA8] text-white font-semibold hover:bg-[#154C87] disabled:opacity-60 flex items-center justify-center gap-2"
              onClick={loadAllProducts}
              disabled={loadingAll || !storeId}
              title="Trae TODOS los productos que cumplan el filtro (sin límite de 40) y arma una etiqueta por cada uno"
            >
              <Icon name="ti-stack-2" size={18} />
              {loadingAll ? "Cargando…" : `Generar etiquetas de ${bulkScopeText} (${bulkModeText})`}
            </button>
          </div>

          {/* Agregar productos sueltos: buscador de a uno, capado a 40 */}
          <div className="rounded-md border bg-white p-3 space-y-2">
            <div className="text-sm font-semibold">Agregar productos sueltos</div>
            <div className="flex gap-2">
              <input
                className="border rounded-lg px-3 py-2 flex-1 min-w-0"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar por nombre o SKU"
                onKeyDown={(e) => { if (e.key === "Enter") searchProducts(); }}
              />
              <button
                className="px-4 py-2 rounded-lg bg-[#1A5FA8] text-white hover:bg-[#154C87] disabled:opacity-60 shrink-0"
                onClick={searchProducts}
                disabled={loading || !storeId}
              >
                Buscar
              </button>
            </div>
            <p className="text-xs text-[#5B6470]">
              Muestra hasta 40 resultados para agregar de a uno — no usa el filtro de proveedor de la izquierda.
            </p>
          </div>
        </div>

        {items.length > 0 && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border-2 border-[#F3B8C9] bg-[#FCE8EE] px-4 py-3">
            <div className="text-sm text-[#9F1239]">
              <b>{totalLabels}</b> {totalLabels === 1 ? "etiqueta lista" : "etiquetas listas"} para imprimir
            </div>
            <label className="flex items-center gap-2 text-sm text-[#9F1239] cursor-pointer select-none">
              <input
                type="checkbox"
                className="w-4 h-4"
                checked={blankPrice}
                onChange={(e) => setBlankPrice(e.target.checked)}
              />
              Imprimir sin precio (dejar espacio en blanco para escribir a mano)
            </label>
            <button
              className="px-5 py-2 rounded-lg bg-[#CC2020] text-white font-semibold hover:bg-[#a81a1a] disabled:opacity-60 flex items-center gap-2"
              onClick={generatePdf}
              disabled={generatingPdf}
            >
              <Icon name="ti-file-type-pdf" size={18} />
              {generatingPdf
                ? "Generando…"
                : `Generar PDF${blankPrice ? " sin precio" : ""} (${totalLabels} ${totalLabels === 1 ? "etiqueta" : "etiquetas"})`}
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Search results */}
          <div className="border rounded-md bg-white overflow-hidden">
            <div className="px-4 py-3 text-sm font-semibold bg-[#F7F8FA] border-b">
              Resultados ({results.length}{results.length === 40 ? "+" : ""})
              <span className="text-xs font-normal text-[#5B6470] ml-2">— clic para agregar, máx. 40</span>
            </div>
            <div className="max-h-[480px] overflow-auto divide-y">
              {results.length === 0 ? (
                <p className="px-4 py-4 text-sm text-[#5B6470]">
                  {loading ? "Buscando…" : "Buscá un producto arriba"}
                </p>
              ) : (
                results.map((p) => (
                  <button
                    key={p.id}
                    className="w-full text-left px-4 py-3 hover:bg-[#F7F8FA] transition-colors"
                    onClick={() => addProduct(p)}
                  >
                    <div className="font-medium text-sm">{p.name}</div>
                    <div className="text-xs text-[#5B6470] mt-0.5 flex items-center gap-2">
                      <span>SKU {p.sku}</span>
                      {p.has_offer ? (
                        <>
                          <span className="line-through">${fmt(p.price)}</span>
                          <span className="text-[#9F1239] font-semibold">${fmt(p.effective_price)}</span>
                          <span className="bg-[#FCE8EE] text-[#9F1239] text-xs px-1.5 py-0.5 rounded-full">OFERTA</span>
                        </>
                      ) : (
                        <span>${fmt(p.price)}</span>
                      )}
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>

          {/* Label list */}
          <div className="border rounded-md bg-white overflow-hidden">
            <div className="px-4 py-3 text-sm font-semibold bg-[#F7F8FA] border-b flex items-center justify-between">
              <span>Lista de etiquetas</span>
              {items.length > 0 && (
                <button
                  className="text-xs font-normal text-[#9F1239] hover:text-red-800 flex items-center gap-1"
                  onClick={() => {
                    if (window.confirm(`¿Eliminar los ${items.length} producto${items.length === 1 ? "" : "s"} de la lista de etiquetas?`)) setItems([]);
                  }}
                >
                  <Icon name="ti-trash" size={18} />
                  Eliminar todos
                </button>
              )}
            </div>
            <div className="max-h-[480px] overflow-auto divide-y">
              {items.length === 0 ? (
                <p className="px-4 py-4 text-sm text-[#5B6470]">
                  Agregá productos desde el panel izquierdo
                </p>
              ) : (
                items.map((item) => (
                  <div key={item.product.id} className="px-4 py-3 flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="font-medium text-sm truncate">{item.product.name}</div>
                      <div className="text-xs text-[#5B6470] mt-0.5 flex items-center gap-2">
                        {item.product.has_offer ? (
                          <>
                            <span className="line-through">${fmt(item.product.price)}</span>
                            <span className="text-[#9F1239] font-semibold">${fmt(item.product.effective_price)}</span>
                          </>
                        ) : (
                          <span>${fmt(item.product.price)}</span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        className="w-7 h-7 rounded-full border text-lg leading-none hover:bg-[#F3F4F6]"
                        onClick={() => updateQty(item.product.id, item.qty - 1)}
                        disabled={item.qty <= 1}
                      >−</button>
                      <input
                        type="number"
                        min={1}
                        max={99}
                        value={item.qty}
                        onChange={(e) => updateQty(item.product.id, Math.max(1, parseInt(e.target.value) || 1))}
                        className="w-12 text-center border rounded-lg py-1 text-sm"
                      />
                      <button
                        className="w-7 h-7 rounded-full border text-lg leading-none hover:bg-[#F3F4F6]"
                        onClick={() => updateQty(item.product.id, item.qty + 1)}
                      >+</button>
                      <button
                        className="ml-1 w-7 h-7 rounded-full flex items-center justify-center bg-[#FCE8EE] text-[#9F1239] hover:bg-red-200 hover:text-red-800 transition-colors"
                        onClick={() => removeItem(item.product.id)}
                        title="Quitar producto"
                      >
                        <Icon name="ti-x" size={14} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
            {items.length > 0 && (
              <div className="px-4 py-3 border-t bg-[#F7F8FA] text-sm text-[#5B6470]">
                Total: <b>{totalLabels}</b> {totalLabels === 1 ? "etiqueta" : "etiquetas"} · 46×36mm, 32 por hoja A4
              </div>
            )}
          </div>
        </div>

    </div>
  );
}
