"use client";
import { formatARS } from "@/lib/format";

import { useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";

function n(v: any, d = 0) {
  const x = Number(v);
  return Number.isFinite(x) ? x : d;
}
function money(v: number) {
  return formatARS(Math.round(v * 100) / 100);
}
function calcFinalPrice(costNet: number, vatRate: number, markupRate: number) {
  const withVat = costNet * (1 + vatRate / 100);
  const withMarkup = withVat * (1 + markupRate / 100);
  return Math.round(withMarkup * 100) / 100;
}
function isSupervisorClient() {
  try {
    const v =
      localStorage.getItem("pos_role") ||
      localStorage.getItem("role") ||
      localStorage.getItem("user_role") ||
      "";
    return String(v).toLowerCase() === "supervisor";
  } catch {
    return false;
  }
}

type ProductMini = {
  id: string;
  sku: string | null;
  plu: string | null;
  name: string;
  price: number | null;
  active: boolean | null;
  is_weighted?: boolean | null;
};

type CatalogRef = {
  ean: string;
  nombre: string | null;
  marca: string | null;
  cantidad: string | null;
  unidad: string | null;
};

// Resultado de consultar el código escaneado en el alta. `code` es el código
// tal como se consultó: si el campo SKU ya no dice eso, el resultado no aplica.
type CodeLookup =
  | { code: string; kind: "exists"; product: ProductMini }
  | { code: string; kind: "catalog"; catalog: CatalogRef; suggestedName: string }
  // Fase 3: más de un producto ACTIVO con códigos equivalentes (no se elige ninguno).
  | { code: string; kind: "conflict"; products: ProductMini[] };

const LOOKUP_TIMEOUT_MS = 3000;

function catalogRefLine(c: CatalogRef) {
  const marca = (c.marca ?? "").trim();
  const presentacion = [c.cantidad, c.unidad]
    .map((x) => String(x ?? "").trim())
    .filter(Boolean)
    .join(" ");
  return [marca, presentacion].filter(Boolean).join(" · ");
}

export default function CatalogoPage() {
  // 🔒 roles (client-only, sin romper hydration)
  const [isSupervisor, setIsSupervisor] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setIsSupervisor(isSupervisorClient());
    setReady(true);
  }, []);

  // =========================
  // UI: tabs
  // =========================
  const [tab, setTab] = useState<"crear" | "editar">("crear");

  // =========================
  // CREAR PRODUCTO
  // =========================
  const [creating, setCreating] = useState(false);

  const [name, setName] = useState("");
  const [isOwn, setIsOwn] = useState(true);
  const [sku, setSku] = useState("");

  const [cost, setCost] = useState(0);
  const [vat, setVat] = useState(21);
  const [margin, setMargin] = useState(40);
  const [unitsCase, setUnitsCase] = useState<number | "">(1);

  const [useFinal, setUseFinal] = useState(false);
  const [finalManual, setFinalManual] = useState(0);

  const [isWeighted, setIsWeighted] = useState(false);
  const [initialStock, setInitialStock] = useState(0);
  const [stockStoreId, setStockStoreId] = useState("");
  const [stores, setStores] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/stores");
        const json = await res.json().catch(() => ({}));
        setStores(json?.stores ?? []);
      } catch {
        // silencioso: el selector queda vacío, no bloquea la carga
      }
    })();
  }, []);

  // Refs para navegar el form a pura tecla (SKU escaneado -> Enter -> siguiente campo)
  const skuRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const costRef = useRef<HTMLInputElement>(null);
  const vatRef = useRef<HTMLInputElement>(null);
  const marginRef = useRef<HTMLInputElement>(null);
  const unitsCaseRef = useRef<HTMLInputElement>(null);
  const finalPriceRef = useRef<HTMLInputElement>(null);
  const stockRef = useRef<HTMLInputElement>(null);

  // Consulta del código escaneado (ya existe / está en el catálogo SEPA).
  // Es solo una ayuda: nunca frena el alta ni muestra errores.
  const [lookup, setLookup] = useState<CodeLookup | null>(null);
  const [reactivating, setReactivating] = useState(false);
  const lookupSeqRef = useRef(0);
  const lookupAbortRef = useRef<AbortController | null>(null);

  // Invalida cualquier consulta en vuelo y borra el resultado anterior.
  function clearLookup() {
    lookupSeqRef.current++;
    lookupAbortRef.current?.abort();
    lookupAbortRef.current = null;
    setLookup(null);
  }

  async function lookupCode(rawCode: string) {
    const code = rawCode.trim();
    clearLookup();
    if (!code) return;

    const seq = lookupSeqRef.current;
    const ctrl = new AbortController();
    lookupAbortRef.current = ctrl;
    const timer = setTimeout(() => ctrl.abort(), LOOKUP_TIMEOUT_MS);

    try {
      const res = await fetch(`/api/products/catalog-lookup?code=${encodeURIComponent(code)}`, {
        signal: ctrl.signal,
      });
      // Sin conexión el service worker responde 503 {offline:true} en vez de
      // rechazar: hay que mirar la respuesta, no alcanza con el catch.
      if (!res.ok) return;
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean; status?: string; product?: ProductMini; products?: ProductMini[];
        catalog?: CatalogRef; suggested_name?: string;
      } | null;
      if (!json?.ok) return;
      // El código cambió (o se limpió el form) mientras llegaba la respuesta.
      if (seq !== lookupSeqRef.current) return;

      if (json.status === "exists" && json.product?.id) {
        setLookup({ code, kind: "exists", product: json.product });
      } else if (json.status === "conflict" && Array.isArray(json.products)) {
        setLookup({ code, kind: "conflict", products: json.products });
      } else if (json.status === "catalog" && json.catalog) {
        const catalog = json.catalog;
        // Fase 3: nombre + marca + presentación (lib/productNaming.ts), sin duplicar.
        const suggested = String(json.suggested_name ?? catalog.nombre ?? "").trim();
        setLookup({ code, kind: "catalog", catalog, suggestedName: suggested });
        // Nunca pisar un nombre que ya se empezó a escribir.
        if (suggested) setName((prev) => (prev.trim() ? prev : suggested));
      }
    } catch {
      // red caída, timeout o abort: se sigue con alta manual
    } finally {
      clearTimeout(timer);
    }
  }

  function handleSkuKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && !e.ctrlKey) {
      // El foco salta primero; la consulta corre en paralelo.
      focusNext(e, nameRef);
      void lookupCode(sku);
    }
  }

  function editExisting(p: ProductMini) {
    setTab("editar");
    setShowInactive(p.active === false);
    setQ(p.sku ?? "");
    setResults([p]);
    pick(p);
  }

  async function reactivateExisting(p: ProductMini) {
    if (!isSupervisor) {
      toast.error("Solo supervisor puede reactivar productos.");
      return;
    }
    const ok = window.confirm(`¿Reactivar este producto?\n\n${p.name}`);
    if (!ok) return;

    setReactivating(true);
    try {
      const res = await fetch("/api/products/update-active", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: p.id, active: true }),
      });
      const json = await res.json().catch(() => ({}));
      if (!json?.ok) {
        toast.error(`Error reactivando: ${json?.error ?? "desconocido"}`);
        return;
      }
      toast.success(`${p.name} reactivado`);
      setLookup((prev) =>
        prev?.kind === "exists" && prev.product.id === p.id
          ? { ...prev, product: { ...prev.product, active: true } }
          : prev
      );
    } catch {
      toast.error("No se pudo reactivar. Revisá la conexión.");
    } finally {
      setReactivating(false);
    }
  }

  function focusNext(e: React.KeyboardEvent, nextRef: React.RefObject<HTMLElement | null>) {
    if (e.key === "Enter" && !e.ctrlKey) {
      e.preventDefault();
      nextRef.current?.focus();
    }
  }

  function submitOnEnter(e: React.KeyboardEvent) {
    if (e.key === "Enter" && !e.ctrlKey) {
      e.preventDefault();
      void createProduct();
    }
  }

  function handleFormKeyDown(e: React.KeyboardEvent<HTMLFormElement>) {
    if (e.ctrlKey && e.key === "Enter") {
      e.preventDefault();
      void createProduct();
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    void createProduct();
  }

  const calcPrice = useMemo(
    () => calcFinalPrice(n(cost, 0), n(vat, 21), n(margin, 0)),
    [cost, vat, margin]
  );
  const finalPrice = useFinal ? n(finalManual, 0) : calcPrice;
  const unitsCaseNum = Math.max(1, n(unitsCase, 1));
  const priceCase = finalPrice * unitsCaseNum;

  // Reset completo (botón "Limpiar"): también borra IVA/Margen/Sucursal
  const resetAll = () => {
    clearLookup();
    setName("");
    setIsOwn(true);
    setSku("");
    setCost(0);
    setVat(21);
    setMargin(40);
    setUnitsCase(1);
    setUseFinal(false);
    setFinalManual(0);
    setIsWeighted(false);
    setInitialStock(0);
    setStockStoreId("");
  };

  // Reset tras crear: IVA%, Margen% y Sucursal persisten (mismo remito, misma sucursal)
  const resetAfterCreate = () => {
    clearLookup();
    setName("");
    setIsOwn(true);
    setSku("");
    setCost(0);
    setUnitsCase(1);
    setUseFinal(false);
    setFinalManual(0);
    setIsWeighted(false);
    setInitialStock(0);
  };

  const createProduct = async () => {
    if (!isSupervisor) {
      toast.error("Solo supervisor puede crear productos.");
      return;
    }
    if (!name.trim()) {
      toast.error("Falta el nombre");
      return;
    }
    if (!isOwn && !sku.trim()) {
      toast.error("Si NO es producto propio, el SKU/código de barras es obligatorio.");
      return;
    }
    if (n(initialStock, 0) > 0 && !stockStoreId) {
      toast.error("Elegí una sucursal para el stock inicial.");
      return;
    }

    setCreating(true);
    try {
      const wantsStock = n(initialStock, 0) > 0;
      const res = await fetch("/api/products/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          sku: sku.trim() || null,
          is_own_product: isOwn,

          cost_net: n(cost, 0),
          vat_rate: n(vat, 21),
          markup_rate: n(margin, 0),
          units_per_case: unitsCaseNum,

          use_final_price: useFinal,
          final_price: useFinal ? n(finalManual, 0) : null,

          is_weighted: isWeighted,

          initial_stock: wantsStock ? n(initialStock, 0) : null,
          stock_store_id: wantsStock ? stockStoreId : null,
        }),
      });

      const json = await res.json().catch(() => ({}));
      if (!json?.ok) {
        toast.error(`Error creando producto: ${json?.error ?? "desconocido"}`);
        return;
      }

      toast.success(`Creado: ${json.product?.name ?? name.trim()}`);
      if (json?.stock_warning) {
        toast.error(`El producto se creó, pero el stock inicial falló: ${json.stock_warning}`);
      }
      resetAfterCreate();
      skuRef.current?.focus();
    } finally {
      setCreating(false);
    }
  };

  // =========================
  // EDITAR / DESACTIVAR
  // =========================
  const [q, setQ] = useState("");
  const [showInactive, setShowInactive] = useState(false);

  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<ProductMini[]>([]);
  const [selected, setSelected] = useState<ProductMini | null>(null);
  const [editName, setEditName] = useState("");
  const [editPlu, setEditPlu] = useState("");
  const [editWeighted, setEditWeighted] = useState(false);
  const [working, setWorking] = useState(false);

  function pick(p: ProductMini) {
    setSelected(p);
    setEditName(p.name ?? "");
    setEditPlu(p.plu ?? "");
    setEditWeighted(Boolean(p.is_weighted));
  }

  // ✅ NUEVO: cargar TODOS los desactivados al tildar
  async function loadInactiveOnly() {
    setSearching(true);
    setResults([]);
    setSelected(null);
    try {
      const res = await fetch("/api/products/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active: "false", limit: 300 }),
      });
      const json = await res.json();
      if (!res.ok) { toast.error("Error buscando: " + (json.error ?? res.status)); return; }

      const list = (json.data ?? []) as ProductMini[];
      setResults(list);
      if (list.length === 1) pick(list[0]);
      if (list.length === 0) toast("No hay productos desactivados.");
    } finally {
      setSearching(false);
    }
  }

  async function searchProducts() {
    const term = q.trim();

    // ✅ Regla pedida:
    // - Si showInactive está tildado: SOLO desactivados
    //    - si term vacío: traer TODOS desactivados
    //    - si term con texto: filtrar desactivados por sku o nombre
    // - Si showInactive NO está tildado: SOLO activos (requiere término)
    if (showInactive && !term) {
      await loadInactiveOnly();
      return;
    }

    if (!term) {
      toast.error("Escribí SKU o nombre para buscar");
      return;
    }

    setSearching(true);
    setResults([]);
    setSelected(null);

    try {
      const desiredActive = showInactive ? "false" : "true";
      // El endpoint maneja SKU exacto primero (si es numérico) con fallback a nombre
      const res = await fetch("/api/products/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ q: term, active: desiredActive, limit: 50 }),
      });
      const json = await res.json();
      if (!res.ok) { toast.error("Error buscando: " + (json.error ?? res.status)); return; }

      const list = (json.data ?? []) as ProductMini[];
      setResults(list);
      if (list.length === 1) pick(list[0]);
      if (list.length === 0) toast("No se encontraron productos.");
    } finally {
      setSearching(false);
    }
  }

  async function saveProductName() {
    if (!isSupervisor) {
      toast.error("Solo supervisor puede editar productos.");
      return;
    }
    if (!selected?.id) return;

    const newName = editName.trim();
    if (!newName) {
      toast.error("El nombre no puede quedar vacío");
      return;
    }
    if (newName !== selected.name) {
      const ok = window.confirm(
        `¿Cambiar el nombre del producto?\n\nAntes: ${selected.name}\nAhora: ${newName}\n\n¿Confirmás?`
      );
      if (!ok) return;
    }

    setWorking(true);
    try {
      const res = await fetch("/api/products/update-name", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: selected.id, name: newName }),
      });

      const json = await res.json().catch(() => ({}));
      if (!json?.ok) {
        toast.error(`Error guardando: ${json?.error ?? "desconocido"}`);
        return;
      }

      const updated = json.product as ProductMini;
      setSelected(updated);
      setResults((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      toast.success("Nombre actualizado");
    } finally {
      setWorking(false);
    }
  }

  async function savePlu() {
    if (!isSupervisor) { toast.error("Solo supervisor puede editar productos."); return; }
    if (!selected?.id) return;

    // Fase 7B: pesable + PLU se guardan juntos. Con PLU queda pesable; si se
    // destilda "pesable", se quita el PLU. Un PLU mal cargado hace que la
    // balanza no encuentre el producto en caja.
    const oldPlu = selected.plu ?? "";
    const newPlu = editWeighted ? editPlu.trim() : "";
    const oldWeighted = Boolean(selected.is_weighted);
    if (newPlu !== oldPlu || editWeighted !== oldWeighted) {
      const ok = window.confirm(
        `¿Cambiar la configuración de balanza de "${selected.name}"?\n\n` +
        `Pesable: ${oldWeighted ? "sí" : "no"} → ${editWeighted ? "sí" : "no"}\n` +
        `PLU: ${oldPlu || "(sin PLU)"} → ${newPlu || "(sin PLU)"}\n\n` +
        `Si el PLU no coincide con el de la balanza, este producto no se va a encontrar en caja.\n\n¿Confirmás?`
      );
      if (!ok) return;
    }

    setWorking(true);
    try {
      const res = await fetch("/api/products/update-plu", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: selected.id, plu: newPlu || null, is_weighted: editWeighted }),
      });
      const json = await res.json().catch(() => ({}));
      if (!json?.ok) { toast.error(`No se guardó: ${json?.error ?? "error desconocido"}`); return; }

      const updated = { ...selected, plu: json.plu ?? null, is_weighted: Boolean(json.is_weighted) };
      setSelected(updated);
      setEditPlu(updated.plu ?? "");
      setEditWeighted(Boolean(updated.is_weighted));
      setResults((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      toast.success(updated.is_weighted ? `Pesable con PLU ${updated.plu ?? "(sin PLU)"}` : "Ya no es pesable");
    } finally {
      setWorking(false);
    }
  }

  async function deactivateProduct() {
    if (!isSupervisor) {
      toast.error("Solo supervisor puede desactivar productos.");
      return;
    }
    if (!selected?.id) return;

    const ok = window.confirm(
      `¿Desactivar este producto?\n\n${selected.name}\nSKU: ${
        selected.sku ?? "—"
      }\n\nNo se borra, solo se oculta.`
    );
    if (!ok) return;

    setWorking(true);
    try {
      const res = await fetch("/api/products/deactivate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: selected.id }),
      });

      const json = await res.json().catch(() => ({}));
      if (!json?.ok) {
        toast.error(`Error desactivando: ${json?.error ?? "desconocido"}`);
        return;
      }

      const updated = json.product as ProductMini;
      setSelected(updated);

      // ✅ si estamos viendo activos, lo sacamos para no confundir
      if (!showInactive) {
        setResults((prev) => prev.filter((p) => p.id !== updated.id));
        setSelected(null);
      } else {
        // si estamos viendo desactivados, refrescamos la lista de desactivados
        await loadInactiveOnly();
      }

      toast.success("Producto desactivado");
    } finally {
      setWorking(false);
    }
  }

  async function reactivateProduct() {
    if (!isSupervisor) {
      toast.error("Solo supervisor puede reactivar productos.");
      return;
    }
    if (!selected?.id) return;

    const ok = window.confirm(`¿Reactivar este producto?\n\n${selected.name}`);
    if (!ok) return;

    setWorking(true);
    try {
      const res = await fetch("/api/products/update-active", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: selected.id, active: true }),
      });

      const json = await res.json().catch(() => ({}));
      if (!json?.ok) {
        toast.error(`Error reactivando: ${json?.error ?? "desconocido"}`);
        return;
      }

      // ✅ si estoy viendo desactivados, lo saco de la lista (porque ya no es desactivado)
      if (showInactive) {
        setResults((prev) => prev.filter((p) => p.id !== selected.id));
        setSelected(null);
      } else {
        const updated = json.product as ProductMini;
        setSelected(updated);
        setResults((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      }

      toast.success("Producto reactivado");
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl p-4">
      {!ready ? (
        <div className="border rounded bg-white p-4 text-sm text-[#5B6470]">
          Cargando…
        </div>
      ) : (
        <>
          <div className="mb-4">
            <h1 className="text-2xl font-semibold">Catálogo</h1>
            <p className="text-sm text-[#5B6470]">
              Crear, editar nombre y desactivar productos (sin borrar historial).
            </p>
          </div>

          {!isSupervisor && (
            <div className="mb-4 rounded border border-[#F0C46C] bg-[#FFF1D6] p-3 text-sm">
              Estás como <b>empleado</b>. Solo un <b>supervisor</b> puede crear,
              editar o desactivar productos.
            </div>
          )}

          {/* Tabs */}
          <div className="mb-4 inline-flex rounded-md border bg-white p-1">
            <button
              className={`px-4 py-2 rounded-lg text-sm font-medium ${
                tab === "crear" ? "bg-[#1A5FA8] text-white" : "hover:bg-[#F3F4F6]"
              }`}
              onClick={() => setTab("crear")}
              type="button"
            >
              Crear producto
            </button>
            <button
              className={`px-4 py-2 rounded-lg text-sm font-medium ${
                tab === "editar" ? "bg-[#1A5FA8] text-white" : "hover:bg-[#F3F4F6]"
              }`}
              onClick={() => setTab("editar")}
              type="button"
            >
              Editar / Desactivar
            </button>
          </div>

          {/* ===== CREAR ===== */}
          {tab === "crear" && (
            <form
              className="border rounded-md bg-white p-4"
              onSubmit={handleSubmit}
              onKeyDown={handleFormKeyDown}
            >
              <div className="text-lg font-semibold mb-3">Crear producto</div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="md:col-span-2">
                  <label className="text-sm text-[#5B6470]">
                    SKU / código de barras {isOwn ? "(opcional)" : "* obligatorio"}
                  </label>
                  <input
                    ref={skuRef}
                    autoFocus
                    className="border rounded px-3 py-2 w-full"
                    value={sku}
                    onChange={(e) => {
                      setSku(e.target.value);
                      clearLookup();
                    }}
                    onKeyDown={handleSkuKeyDown}
                    placeholder={
                      isOwn ? "Escanear o dejar vacío para autogenerar" : "Escanear código de barras"
                    }
                  />
                  {lookup?.kind === "exists" && (
                    <div className="mt-2 rounded border border-[#F0C46C] bg-[#FFF1D6] p-3 text-sm">
                      <div>
                        Este código ya existe{lookup.product.active === false ? " y está " : ": "}
                        {lookup.product.active === false && <b>desactivado</b>}
                        {lookup.product.active === false && ": "}
                        <b>{lookup.product.name}</b>
                        {lookup.product.sku && lookup.product.sku !== lookup.code
                          ? ` (SKU ${lookup.product.sku})`
                          : ""}
                        {lookup.product.price != null ? ` — ${money(n(lookup.product.price, 0))}` : ""}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {lookup.product.active === false && (
                          <button
                            className="px-3 py-1 rounded bg-[#1E7D3A] text-white hover:bg-[#186A31] disabled:opacity-50"
                            disabled={reactivating || !isSupervisor}
                            onClick={() => void reactivateExisting(lookup.product)}
                            type="button"
                          >
                            {reactivating ? "Reactivando..." : "Reactivar"}
                          </button>
                        )}
                        <button
                          className="px-3 py-1 rounded bg-white border hover:bg-[#F3F4F6]"
                          onClick={() => editExisting(lookup.product)}
                          type="button"
                        >
                          Ver en Editar / Desactivar
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="md:col-span-2 flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={isOwn}
                    onChange={(e) => setIsOwn(e.target.checked)}
                  />
                  <span className="text-sm">
                    Producto propio (si no tiene código de barras, se genera SKU
                    automático)
                  </span>
                </div>

                <div className="md:col-span-2">
                  <label className="text-sm text-[#5B6470]">Nombre *</label>
                  <input
                    ref={nameRef}
                    className="border rounded px-3 py-2 w-full"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => focusNext(e, costRef)}
                    placeholder="Ej: Pan hamburguesa x6"
                  />
                  {lookup?.kind === "conflict" && (
                    <div className="mt-2 rounded border border-[#F3B8C9] bg-[#FCE8EE] p-3 text-sm" data-testid="code-conflict">
                      <div className="font-medium">
                        Hay {lookup.products.length} productos activos con este código (o equivalente con ceros). No se elige ninguno: revisalos en Editar / Desactivar.
                      </div>
                      <ul className="mt-1 list-disc pl-5">
                        {lookup.products.map((p) => (
                          <li key={p.id}>
                            {p.name} (SKU {p.sku}){p.price != null ? ` — ${money(n(p.price, 0))}` : ""}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {lookup?.kind === "catalog" && (
                    <div className="text-xs text-[#5B6470] mt-1">
                      Catálogo SEPA: {catalogRefLine(lookup.catalog) || lookup.catalog.nombre || lookup.catalog.ean}
                    </div>
                  )}
                </div>

                <div>
                  <label className="text-sm text-[#5B6470]">Costo</label>
                  <input
                    ref={costRef}
                    type="number"
                    className="border rounded px-3 py-2 w-full text-right"
                    value={cost}
                    onChange={(e) => setCost(n(e.target.value, 0))}
                    onFocus={(e) => e.target.select()}
                    onKeyDown={(e) => focusNext(e, vatRef)}
                  />
                </div>

                <div>
                  <label className="text-sm text-[#5B6470]">IVA %</label>
                  <input
                    ref={vatRef}
                    type="number"
                    className="border rounded px-3 py-2 w-full text-right"
                    value={vat}
                    onChange={(e) => setVat(n(e.target.value, 21))}
                    onFocus={(e) => e.target.select()}
                    onKeyDown={(e) => focusNext(e, marginRef)}
                  />
                </div>

                <div>
                  <label className="text-sm text-[#5B6470]">Margen %</label>
                  <input
                    ref={marginRef}
                    type="number"
                    className="border rounded px-3 py-2 w-full text-right"
                    value={margin}
                    onChange={(e) => setMargin(n(e.target.value, 0))}
                    onFocus={(e) => e.target.select()}
                    onKeyDown={(e) => focusNext(e, unitsCaseRef)}
                  />
                </div>

                <div>
                  <label className="text-sm text-[#5B6470]">Unidades por bulto/caja</label>
                  <input
                    ref={unitsCaseRef}
                    type="number"
                    className="border rounded px-3 py-2 w-full text-right"
                    value={unitsCase}
                    onChange={(e) => {
                      const v = e.target.value;
                      setUnitsCase(v === "" ? "" : Math.max(1, n(v, 1)));
                    }}
                    onFocus={(e) => e.target.select()}
                    onBlur={(e) => {
                      if (e.target.value === "") setUnitsCase(1);
                    }}
                    onKeyDown={(e) => focusNext(e, finalPriceRef)}
                  />
                  <div className="text-xs text-[#5B6470] mt-1">
                    Si comprás por unidad, dejá 1. Si el proveedor vende por
                    caja/pack, poné cuántas unidades trae (ej: caja x6 → 6).
                  </div>
                  {unitsCaseNum > 1 && cost > 0 && (
                    <div className="text-xs text-[#5B6470] mt-1">
                      Costo por bulto/caja: <b>{money(cost * unitsCaseNum)}</b>
                    </div>
                  )}
                </div>

                <div className="md:col-span-2 flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={useFinal}
                    onChange={(e) => setUseFinal(e.target.checked)}
                  />
                  <span className="text-sm">Precio final manual</span>
                </div>

                <div className="md:col-span-2">
                  <label className="text-sm text-[#5B6470]">Precio final</label>
                  <input
                    ref={finalPriceRef}
                    type="number"
                    className="border rounded px-3 py-2 w-full text-right font-semibold"
                    value={useFinal ? finalManual : calcPrice}
                    onChange={(e) => {
                      setFinalManual(n(e.target.value, 0));
                      setUseFinal(true);
                    }}
                    onKeyDown={(e) => focusNext(e, stockRef)}
                  />
                  <div className="text-xs text-[#5B6470] mt-1">
                    Precio caja estimado: <b>{money(priceCase)}</b>
                  </div>
                </div>

                <div className="md:col-span-2 flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={isWeighted}
                    onChange={(e) => setIsWeighted(e.target.checked)}
                  />
                  <span className="text-sm">
                    Se vende por peso (kg) — el precio de arriba es <b>por kilo</b>
                  </span>
                </div>

                <div>
                  <label className="text-sm text-[#5B6470]">Sucursal (stock inicial)</label>
                  <select
                    className="border rounded px-3 py-2 w-full"
                    value={stockStoreId}
                    onChange={(e) => setStockStoreId(e.target.value)}
                  >
                    <option value="">Elegir sucursal…</option>
                    {stores.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                    <option value="all">Todas las sucursales activas</option>
                  </select>
                </div>

                <div>
                  <label className="text-sm text-[#5B6470]">Stock inicial (opcional)</label>
                  <input
                    ref={stockRef}
                    type="number"
                    className="border rounded px-3 py-2 w-full text-right"
                    value={initialStock}
                    onChange={(e) => setInitialStock(Math.max(0, n(e.target.value, 0)))}
                    onFocus={(e) => e.target.select()}
                    onKeyDown={submitOnEnter}
                  />
                </div>

                <div className="md:col-span-2 flex gap-2 justify-end mt-2">
                  <button
                    className="px-4 py-2 rounded bg-[#F3F4F6] hover:bg-gray-200"
                    onClick={resetAll}
                    type="button"
                  >
                    Limpiar
                  </button>

                  <button
                    className="px-4 py-2 rounded bg-[#1A5FA8] text-white hover:bg-[#154C87] disabled:opacity-50"
                    disabled={creating || !isSupervisor}
                    type="submit"
                  >
                    {creating ? "Creando..." : "Crear producto (Enter)"}
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* ===== EDITAR / DESACTIVAR ===== */}
          {tab === "editar" && (
            <div className="border rounded-md bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-lg font-semibold">Editar / Desactivar</div>
                  <div className="text-xs text-[#5B6470]">
                    Buscá por SKU (ej: 4002) o por nombre (ej: pan hamburguesa)
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={showInactive}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setShowInactive(checked);
                      setSelected(null);
                      setResults([]);
                      if (checked) {
                        setQ("");
                        void loadInactiveOnly(); // ✅ auto-carga desactivados
                      }
                    }}
                  />
                  Ver desactivados
                </label>
              </div>

              <div className="mt-3 flex gap-2">
                <input
                  className="border rounded px-3 py-2 flex-1"
                  placeholder={
                    showInactive
                      ? "Buscar dentro de desactivados (opcional)..."
                      : "Buscar por SKU o nombre..."
                  }
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void searchProducts();
                  }}
                />
                <button
                  className="px-4 py-2 rounded bg-[#1A5FA8] text-white disabled:opacity-60"
                  onClick={() => void searchProducts()}
                  disabled={searching}
                  type="button"
                >
                  {searching ? "..." : "Buscar"}
                </button>
              </div>

              {results.length > 0 && (
                <div className="mt-3 border rounded-md overflow-hidden">
                  {results.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => pick(p)}
                      className={`w-full text-left px-3 py-2 border-b last:border-b-0 hover:bg-[#F7F8FA] ${
                        selected?.id === p.id ? "bg-[#F7F8FA]" : ""
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium text-sm truncate">
                            {p.name}
                          </div>
                          <div className="text-xs text-[#5B6470]">
                            SKU: {p.sku ?? "—"} · {formatARS(p.price ?? 0)}
                            {" · "}
                            {p.active ? (
                              <span className="text-[#1E7D3A] font-semibold">
                                ACTIVO
                              </span>
                            ) : (
                              <span className="text-[#9F1239] font-semibold">
                                DESACTIVADO
                              </span>
                            )}
                          </div>
                        </div>
                        <span className="text-xs text-[#5B6470]">Seleccionar</span>
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {selected && (
                <div className="mt-4 grid gap-3 md:grid-cols-2">
                  <div className="md:col-span-2">
                    <label className="text-sm text-[#5B6470]">Nombre</label>
                    <div className="flex gap-2">
                      <input
                        className="border rounded px-3 py-2 flex-1"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                      />
                      <button
                        className="px-4 py-2 rounded bg-[#1A5FA8] text-white disabled:opacity-50 shrink-0"
                        onClick={() => void saveProductName()}
                        disabled={working || !isSupervisor}
                        type="button"
                      >
                        {working ? "..." : "Guardar"}
                      </button>
                    </div>
                  </div>

                  <div className="md:col-span-2">
                    <label className="flex items-center gap-2 text-sm text-[#3B424B] mb-1">
                      <input
                        type="checkbox"
                        checked={editWeighted}
                        onChange={(e) => setEditWeighted(e.target.checked)}
                        disabled={!isSupervisor}
                        data-testid="catalog-weighted"
                      />
                      Se vende por balanza (pesable)
                    </label>
                    <label className="text-sm text-[#5B6470]">
                      PLU (balanza){" "}
                      <span className="text-xs text-[#68707C]">— el número del producto en la balanza (1 a 5 dígitos), ej: 9</span>
                    </label>
                    <div className="flex gap-2">
                      <input
                        className="border rounded px-3 py-2 w-32 disabled:bg-[#F3F4F6]"
                        value={editWeighted ? editPlu : ""}
                        onChange={(e) => setEditPlu(e.target.value.replace(/[^0-9]/g, "").slice(0, 5))}
                        inputMode="numeric"
                        placeholder={editWeighted ? "ej: 9" : "no pesable"}
                        disabled={!editWeighted}
                        data-testid="catalog-plu"
                      />
                      <button
                        className="px-4 py-2 rounded bg-[#1A5FA8] text-white disabled:opacity-50"
                        onClick={() => void savePlu()}
                        disabled={working || !isSupervisor}
                        type="button"
                      >
                        {working ? "..." : "Guardar balanza"}
                      </button>
                    </div>
                  </div>

                  <div className="text-sm text-[#3B424B]">
                    <div>
                      <b>SKU:</b> {selected.sku ?? "—"}
                    </div>
                    <div>
                      <b>Precio:</b> {formatARS(selected.price ?? 0)}
                    </div>
                    <div>
                      <b>Estado:</b>{" "}
                      {selected.active ? (
                        <span className="text-[#1E7D3A] font-semibold">
                          ACTIVO
                        </span>
                      ) : (
                        <span className="text-[#9F1239] font-semibold">
                          DESACTIVADO
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-end gap-2 justify-end">

                    {selected.active ? (
                      <button
                        className="px-4 py-2 rounded bg-[#9F1239] text-white disabled:opacity-50"
                        onClick={() => void deactivateProduct()}
                        disabled={working || !isSupervisor}
                        type="button"
                      >
                        Desactivar
                      </button>
                    ) : (
                      <button
                        className="px-4 py-2 rounded bg-[#1E7D3A] text-white disabled:opacity-50"
                        onClick={() => void reactivateProduct()}
                        disabled={working || !isSupervisor}
                        type="button"
                        title="Reactivar producto"
                      >
                        Reactivar
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
