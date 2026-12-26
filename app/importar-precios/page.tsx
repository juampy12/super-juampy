"use client";
import Icon from "@/app/_components/ui/Icon";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { getPosEmployee } from "@/lib/posSession";
import { normalizeSku } from "@/lib/sku";

type ExcelRow = Record<string, string | number | null>;

type DetectedColumns = {
  skuCol: string | null;
  priceCols: string[];
};

type ProductMatch = {
  sku: string;
  sourceName: string;
  dbId: string;
  dbName: string;
  currentPrice: number;
  importedPrice: number;
  finalPrice: number;
  diffPct: number;
  sinExistencia: boolean;
  rawBulkPrice: number;
  detectedUnits: number | null;
  unitsResolved: number | null;
  unitsUnresolved: boolean;
};

type NotFoundItem = {
  sku: string;
  name: string;
  costNet: number;
  sinExistencia: boolean;
  rawBulkPrice: number;
  detectedUnits: number | null;
  unitsResolved: number | null;
  unitsUnresolved: boolean;
};

type ApplySummary = {
  updated: number;
  notFound: number;
  errors: string[];
  supplierAssigned?: number;
  unitsSkipped?: number;
  zeroPriceSkipped?: number;
};

type Supplier = { id: string; name: string };

type AddSummary = {
  created: number;
  updated: number;
  errors: string[];
};

type PdfParseStats = {
  totalLines: number;
  linesWithEan: number;
  linesWithPrices: number;
  skippedNoPrice: number;
  skippedNoName: number;
  skippedDupe: number;
  sinExistencia: number;
  totalFound: number;
};

function detectColumns(headers: string[]): DetectedColumns {
  const skuKeywords = ["barra", "ean", "codigo", "código"];
  const priceKeywords = ["precio"];

  const skuCol =
    headers.find((h) => skuKeywords.some((k) => h.toLowerCase().includes(k))) ?? null;

  const priceCols = headers.filter((h) =>
    priceKeywords.some((k) => h.toLowerCase().includes(k))
  );

  return { skuCol, priceCols };
}

function parsePrice(v: string | number | null | undefined): number {
  if (v === null || v === undefined || v === "") return 0;
  const n = Number(String(v).replace(/[^0-9.,]/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
}

// Detecta "X 24U" / "X24U" / "x 12 u" en la descripción del proveedor.
// Ancla en la X seguida de U (no en el número solo) para no confundir
// la cantidad de unidades con un peso ("35GR") u otro número suelto.
// Si hay 0 o más de 1 match, NO adivina — devuelve null (fila "sin detectar").
const UNIT_COUNT_RE = /\bX\s*(\d{1,3})\s*U\b/gi;

function detectUnitsPerCase(description: string): number | null {
  const matches = [...description.matchAll(UNIT_COUNT_RE)];
  if (matches.length !== 1) return null;
  const n = Number(matches[0][1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function applyIva(cost: number, ivaMode: "incluido" | "sumar21"): number {
  return ivaMode === "sumar21" ? Math.round(cost * 1.21 * 100) / 100 : cost;
}

type UnitDerivation = {
  detectedUnits: number | null;
  unitsResolved: number | null;
  unitsUnresolved: boolean;
  effectiveCost: number;
};

// Combina las dos opciones de "precio por bulto": divide por las unidades
// (detectadas en la descripción o corregidas a mano) y después suma IVA si
// corresponde. Si dividir está activo y no hay unidades resueltas, NUNCA
// devuelve una división dudosa: unitsUnresolved queda en true y effectiveCost
// cae de vuelta al precio de lista sin dividir (solo cosmético — esa fila
// se excluye de "Aplicar precios" más abajo).
function deriveUnitPricing(
  rawPrice: number,
  description: string,
  divideByUnits: boolean,
  ivaMode: "incluido" | "sumar21",
  override: number | null
): UnitDerivation {
  if (!divideByUnits) {
    return { detectedUnits: null, unitsResolved: null, unitsUnresolved: false, effectiveCost: applyIva(rawPrice, ivaMode) };
  }
  const detectedUnits = detectUnitsPerCase(description);
  const resolved = override ?? detectedUnits;
  const unitsUnresolved = !resolved || resolved <= 0;
  const effectiveCost = unitsUnresolved
    ? applyIva(rawPrice, ivaMode)
    : applyIva(rawPrice / (resolved as number), ivaMode);
  return {
    detectedUnits,
    unitsResolved: unitsUnresolved ? null : resolved,
    unitsUnresolved,
    effectiveCost,
  };
}

// Costo de un producto NUEVO: el precio de la columna elegida por el usuario
// (mismo criterio que para productos existentes), con Precio/CI y Precio/SI
// como respaldo si esa columna viniera vacía para esa fila puntual.
function costForNewProduct(row: ExcelRow, priceCol: string): number {
  const chosen = parsePrice(row[priceCol]);
  if (chosen > 0) return chosen;
  const ci = parsePrice(row["Precio/CI"]);
  if (ci > 0) return ci;
  return parsePrice(row["Precio/SI"]);
}

function saleFromCost(costNet: number, marginPct: number): number {
  return Math.round(costNet * (1 + marginPct / 100) * 100) / 100;
}

function findRowBySku(rows: ExcelRow[], skuCol: string | null, sku: string): ExcelRow | undefined {
  if (!skuCol) return undefined;
  return rows.find((r) => String(r[skuCol] ?? "").trim() === sku);
}

// Precio de venta fijo tomado de la columna elegida por el usuario (ej. el
// "precio sugerido" de un proveedor) — 0 si no hay columna elegida o la
// fila no trae valor ahí.
function fixedSalePriceFromRow(row: ExcelRow | undefined, salePriceCol: string): number {
  if (!salePriceCol || !row) return 0;
  return parsePrice(row[salePriceCol]);
}

// Precio de venta para un producto nuevo: el fijo del Excel si existe,
// si no el cálculo de siempre (costo × margen).
function resolveNewProductPrice(
  row: ExcelRow | undefined,
  salePriceCol: string,
  costNet: number,
  marginPct: number
): number {
  const fixed = fixedSalePriceFromRow(row, salePriceCol);
  return fixed > 0 ? fixed : saleFromCost(costNet, marginPct);
}

// Margen implícito de un precio de venta fijo respecto al costo — para que
// el markup_rate guardado sea coherente con el precio real del proveedor
// (no 0 ni el margen global, que no tienen relación con un precio ya fijado).
function impliedMarkupRate(price: number, costNet: number): number {
  if (costNet <= 0) return 0;
  return Math.round((price / costNet - 1) * 100 * 100) / 100;
}

const PDF_HEADERS = ["Cod.Barra", "Detalle", "Precio/SI", "Precio/CI"];

// Foto de la vista previa tal como quedó al generarla — "Restablecer vista
// previa" vuelve a esto sin releer el archivo ni consultar la base.
type PreviewSnapshot = {
  matched: ProductMatch[];
  notFound: NotFoundItem[];
  newProductPrices: Record<string, number>;
  newProductNames: Record<string, string>;
  margin: number;
  ivaMode: "incluido" | "sumar21";
  divideByUnits: boolean;
  saveCost: boolean;
  updateNames: boolean;
  priceCol: string;
  salePriceCol: string;
  unitOverrides: Record<string, number>;
};

// CSV para Excel en español: separador ";" y coma decimal.
function csvCell(v: string | number): string {
  const s = typeof v === "number" ? v.toFixed(2).replace(".", ",") : v;
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Aplicar precios en lotes: cada request hace un solo UPDATE en lote server-side,
// pero igual lo dividimos acá para mostrar progreso real y no perder todo el
// trabajo si un lote individual tarda demasiado.
const APPLY_CHUNK_SIZE = 500;
const APPLY_CHUNK_TIMEOUT_MS = 25_000;

export default function ImportarPreciosPage() {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState<"upload" | "preview" | "done">("upload");
  const [loading, setLoading] = useState(false);
  const [loadingMsg, setLoadingMsg] = useState("");

  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<ExcelRow[]>([]);
  const [detected, setDetected] = useState<DetectedColumns>({ skuCol: null, priceCols: [] });
  const [fileType, setFileType] = useState<"excel" | "pdf" | null>(null);

  const [priceCol, setPriceCol] = useState("");
  const [margin, setMargin] = useState(0);
  const [saveCost, setSaveCost] = useState(false);
  const [updateNames, setUpdateNames] = useState(false);

  // Columna opcional del Excel con el precio de venta ya fijado (ej. el
  // "precio sugerido" de un proveedor) — si está elegida y la fila trae un
  // valor > 0, se usa tal cual para productos nuevos en vez de calcular
  // costo × margen. "" = ninguna, comportamiento de siempre.
  const [salePriceCol, setSalePriceCol] = useState("");

  // "Precio por bulto": el precio de la lista viene por bulto/caja, no por
  // unidad, y la cantidad de unidades está en la descripción (ej. "X 24U").
  // ivaMode indica si ese precio de lista ya trae IVA o hay que sumarlo.
  const [divideByUnits, setDivideByUnits] = useState(false);
  const [ivaMode, setIvaMode] = useState<"incluido" | "sumar21">("incluido");
  // Correcciones manuales por SKU cuando no se detectan las unidades solas.
  const [unitOverrides, setUnitOverrides] = useState<Record<string, number>>({});

  const [matched, setMatched] = useState<ProductMatch[]>([]);
  const [notFound, setNotFound] = useState<NotFoundItem[]>([]);

  // Estado para agregar productos nuevos
  const [selectedNew, setSelectedNew] = useState<Set<string>>(new Set());
  const [newProductPrices, setNewProductPrices] = useState<Record<string, number>>({});
  const [newProductNames, setNewProductNames] = useState<Record<string, string>>({});
  const [addSummary, setAddSummary] = useState<AddSummary | null>(null);

  const [applySummary, setApplySummary] = useState<ApplySummary | null>(null);

  // Proveedor de esta importación — opcional, no se resetea al cargar
  // un archivo nuevo (solo al arrancar una importación desde cero con
  // "Nueva importación") para no tener que reescribirlo entre lotes
  // sucesivos del mismo proveedor.
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [supplierName, setSupplierName] = useState("");
  const [assignSummary, setAssignSummary] = useState<{ updated: number } | null>(null);

  // Diagnóstico del parser PDF
  const [pdfStats, setPdfStats] = useState<PdfParseStats | null>(null);

  // Total de productos únicos en el archivo (se fija al construir la vista previa)
  const [totalInFile, setTotalInFile] = useState(0);
  // Sección de nuevos expandida/colapsada
  const [isNewExpanded, setIsNewExpanded] = useState(true);
  const previewSnapshotRef = useRef<PreviewSnapshot | null>(null);

  useEffect(() => {
    const emp = getPosEmployee();
    if (emp?.role !== "supervisor") router.replace("/ventas");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    fetch("/api/suppliers")
      .then((r) => r.json())
      .then((j) => { if (Array.isArray(j?.suppliers)) setSuppliers(j.suppliers); })
      .catch(() => {});
  }, []);

  // Resuelve el nombre tipeado en el combobox a un supplier_id: si ya
  // existe (comparación case-insensitive) usa ese id, si no lo crea.
  // Devuelve null si el campo está vacío (= no asignar proveedor).
  async function resolveSupplierId(): Promise<string | null> {
    const name = supplierName.trim();
    if (!name) return null;

    const existing = suppliers.find((s) => s.name.toLowerCase() === name.toLowerCase());
    if (existing) return existing.id;

    const res = await fetch("/api/suppliers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json?.ok) throw new Error(json?.error ?? "Error creando proveedor");

    setSuppliers((prev) => [...prev, json.supplier].sort((a, b) => a.name.localeCompare(b.name)));
    return json.supplier.id as string;
  }

  // Asigna supplier_id en lotes vía /api/products/assign-supplier —
  // no toca precio/costo/margen, independiente de bulk-price-import.
  async function assignSupplierToIds(ids: string[], supplierId: string | null): Promise<number> {
    let total = 0;
    for (let i = 0; i < ids.length; i += APPLY_CHUNK_SIZE) {
      const chunk = ids.slice(i, i + APPLY_CHUNK_SIZE);
      const res = await fetch("/api/products/assign-supplier", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productIds: chunk, supplier_id: supplierId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) throw new Error(json?.error ?? `Error HTTP ${res.status}`);
      total += json.updated ?? 0;
    }
    return total;
  }

  async function assignSupplierOnly() {
    if (matched.length === 0) return;
    const name = supplierName.trim();
    if (!name) { alert("Elegí o escribí un proveedor primero."); return; }
    if (!window.confirm(`¿Asignar proveedor "${name}" a ${matched.length} productos SIN tocar precios?`)) return;

    setLoading(true);
    setLoadingMsg("Asignando proveedor...");
    try {
      const supplierId = await resolveSupplierId();
      const updated = await assignSupplierToIds(matched.map((m) => m.dbId), supplierId);
      setAssignSummary({ updated });
    } catch (e: any) {
      alert(`Error asignando proveedor: ${e?.message ?? e}`);
    } finally {
      setLoading(false);
      setLoadingMsg("");
    }
  }

  function loadRows(parsed: ExcelRow[], hdrs: string[], type: "excel" | "pdf") {
    const det = detectColumns(hdrs);
    setHeaders(hdrs);
    setRows(parsed);
    setDetected(det);
    setPriceCol(type === "pdf" ? "Precio/SI" : (det.priceCols[0] ?? ""));
    setFileType(type);
    setMatched([]);
    setNotFound([]);
    setSelectedNew(new Set());
    setNewProductPrices({});
    setNewProductNames({});
    setAddSummary(null);
    setApplySummary(null);
    setAssignSummary(null);
    setUnitOverrides({});
  }

  // Recalcula unidades/costo unitario/costo final para todas las filas ya
  // construidas (matched + notFound) sin volver a golpear la base de datos —
  // se usa cuando se togglea "Precio por bulto", el modo de IVA, o se corrige
  // a mano la cantidad de unidades de una fila puntual.
  function recomputeUnitFields(
    divide: boolean,
    iva: "incluido" | "sumar21",
    overrides: Record<string, number>
  ) {
    setMatched((prev) =>
      prev.map((m) => {
        const deriv = deriveUnitPricing(m.rawBulkPrice, m.sourceName, divide, iva, overrides[m.sku] ?? null);
        const finalPrice = Math.round(deriv.effectiveCost * (1 + margin / 100) * 100) / 100;
        const diffPct =
          m.currentPrice > 0
            ? Math.round(((finalPrice - m.currentPrice) / m.currentPrice) * 10000) / 100
            : 0;
        return {
          ...m,
          importedPrice: deriv.effectiveCost,
          finalPrice,
          diffPct,
          detectedUnits: deriv.detectedUnits,
          unitsResolved: deriv.unitsResolved,
          unitsUnresolved: deriv.unitsUnresolved,
        };
      })
    );
    setNotFound((prev) => {
      const next = prev.map((nf) => {
        const deriv = deriveUnitPricing(nf.rawBulkPrice, nf.name, divide, iva, overrides[nf.sku] ?? null);
        return {
          ...nf,
          costNet: deriv.effectiveCost,
          detectedUnits: deriv.detectedUnits,
          unitsResolved: deriv.unitsResolved,
          unitsUnresolved: deriv.unitsUnresolved,
        };
      });
      setNewProductPrices((prevPrices) => {
        const nextPrices = { ...prevPrices };
        for (const nf of next) {
          const row = findRowBySku(rows, detected.skuCol, nf.sku);
          nextPrices[nf.sku] = resolveNewProductPrice(row, salePriceCol, nf.costNet, margin);
        }
        return nextPrices;
      });
      return next;
    });
  }

  function handleDivideByUnitsChange(checked: boolean) {
    setDivideByUnits(checked);
    if (checked) setSaveCost(true); // el costo por unidad es el objetivo de esta opción
    if (step === "preview") recomputeUnitFields(checked, ivaMode, unitOverrides);
  }

  function handleIvaModeChange(mode: "incluido" | "sumar21") {
    setIvaMode(mode);
    if (step === "preview") recomputeUnitFields(divideByUnits, mode, unitOverrides);
  }

  function handleUnitOverrideChange(sku: string, raw: string) {
    const trimmed = raw.trim();
    const next = { ...unitOverrides };
    if (!trimmed) {
      delete next[sku];
    } else {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n > 0) next[sku] = Math.round(n);
      else delete next[sku];
    }
    setUnitOverrides(next);
    recomputeUnitFields(divideByUnits, ivaMode, next);
  }

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const ext = file.name.split(".").pop()?.toLowerCase();
    if (ext === "pdf") await handlePdf(file);
    else handleExcel(file);
  }

  async function handlePdf(file: File) {
    setLoading(true);
    setLoadingMsg("Procesando PDF...");
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/products/parse-pdf", { method: "POST", body: formData });
      const json = await res.json().catch(() => ({}));
      if (!json?.ok) { alert(`Error procesando el PDF: ${json?.error ?? "desconocido"}`); return; }
      const parsed: ExcelRow[] = json.rows ?? [];
      if (parsed.length === 0) { alert("No se encontraron productos con código de barras válido."); return; }
      setPdfStats(json.parseStats ?? null);
      loadRows(parsed, PDF_HEADERS, "pdf");
    } catch (e: any) {
      alert(`Error: ${e?.message ?? e}`);
    } finally {
      setLoading(false);
      setLoadingMsg("");
    }
  }

  function handleExcel(file: File) {
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const XLSX = await import("xlsx");
        const data = new Uint8Array(ev.target!.result as ArrayBuffer);
        const wb = XLSX.read(data, { type: "array" });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const parsed: ExcelRow[] = XLSX.utils.sheet_to_json(ws, { defval: null });
        if (parsed.length === 0) { alert("El archivo está vacío o no tiene datos legibles."); return; }
        loadRows(parsed, Object.keys(parsed[0]), "excel");
      } catch {
        alert("Error al leer el archivo. Verificá que sea un Excel válido.");
      }
    };
    reader.readAsArrayBuffer(file);
  }

  async function buildPreview() {
    if (!detected.skuCol) { alert("No se detectó columna de código de barras."); return; }
    if (!priceCol) { alert("Seleccioná una columna de precio."); return; }

    setLoading(true);
    setLoadingMsg("Buscando productos en la base de datos...");
    try {
      const skuSet = new Set<string>();
      const skuToRow: Record<string, ExcelRow> = {};

      for (const row of rows) {
        const raw: string | number | null = row[detected.skuCol!];
        if (!raw && raw !== 0) continue;
        const sku = String(raw).trim();
        if (sku) { skuSet.add(sku); skuToRow[sku] = row; }
      }

      const skus = Array.from(skuSet);
      if (skus.length === 0) { alert("No se encontraron códigos de barras en el archivo."); return; }
      setTotalInFile(skus.length);

      const batchSize = 500;
      const dbProducts: { id: string; sku: string; name: string; price: number }[] = [];

      for (let i = 0; i < skus.length; i += batchSize) {
        const batch = skus.slice(i, i + batchSize);
        const res = await fetch("/api/products/catalog", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ skus: batch, active: "true" }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? "Error al buscar productos");
        dbProducts.push(...((json.data ?? []) as typeof dbProducts));
      }

      // Indexado por SKU normalizado (sin ceros a la izquierda) — el endpoint
      // ya resuelve el match así del lado del servidor, pero devuelve el SKU
      // tal cual está guardado en la base; si acá se vuelve a indexar por el
      // string literal se pierde esa normalización y un código del Excel con
      // distinto padding de ceros cae como "no encontrado" aunque el
      // servidor sí lo haya matcheado.
      const dbByNormSku: Record<string, typeof dbProducts[0]> = {};
      for (const p of dbProducts) { if (p.sku) dbByNormSku[normalizeSku(p.sku)] = p; }

      const matchedList: ProductMatch[] = [];
      const notFoundList: NotFoundItem[] = [];
      const initPrices: Record<string, number> = {};
      const initNames: Record<string, string> = {};
      // Si dos códigos distintos del Excel (ej. "004166" y "4166") normalizan
      // al mismo producto, solo se toma el primero — mandar el mismo dbId dos
      // veces en el mismo lote de bulk-price-import es ambiguo para el
      // UPDATE ... FROM unnest().
      const claimedDbIds = new Set<string>();

      for (const sku of skus) {
        const row = skuToRow[sku];
        const sourceName = String(row["Detalle"] ?? row["detalle"] ?? "").trim();
        const rawBulkPrice = parsePrice(row[priceCol]);
        const sinExistencia = row["Existencia"] === "S/E";

        const db = dbByNormSku[normalizeSku(sku)];
        if (db && claimedDbIds.has(db.id)) continue;

        if (db) {
          claimedDbIds.add(db.id);
          const deriv = deriveUnitPricing(rawBulkPrice, sourceName, divideByUnits, ivaMode, unitOverrides[sku] ?? null);
          const importedPrice = deriv.effectiveCost;
          const finalPrice = Math.round(importedPrice * (1 + margin / 100) * 100) / 100;
          const currentPrice = db.price ?? 0;
          const diffPct =
            currentPrice > 0
              ? Math.round(((finalPrice - currentPrice) / currentPrice) * 10000) / 100
              : 0;
          matchedList.push({
            sku, sourceName, dbId: db.id, dbName: db.name, currentPrice, importedPrice, finalPrice, diffPct, sinExistencia,
            rawBulkPrice,
            detectedUnits: deriv.detectedUnits,
            unitsResolved: deriv.unitsResolved,
            unitsUnresolved: deriv.unitsUnresolved,
          });
        } else {
          const rawCost = costForNewProduct(row, priceCol);
          const deriv = deriveUnitPricing(rawCost, sourceName, divideByUnits, ivaMode, unitOverrides[sku] ?? null);
          const costNet = deriv.effectiveCost;
          notFoundList.push({
            sku, name: sourceName, costNet, sinExistencia,
            rawBulkPrice: rawCost,
            detectedUnits: deriv.detectedUnits,
            unitsResolved: deriv.unitsResolved,
            unitsUnresolved: deriv.unitsUnresolved,
          });
          initPrices[sku] = resolveNewProductPrice(row, salePriceCol, costNet, margin);
          initNames[sku] = sourceName;
        }
      }

      matchedList.sort((a, b) => Math.abs(b.diffPct) - Math.abs(a.diffPct));

      setMatched(matchedList);
      setNotFound(notFoundList);
      setSelectedNew(new Set());
      setNewProductPrices(initPrices);
      setNewProductNames(initNames);
      setAddSummary(null);
      setApplySummary(null);
      setAssignSummary(null);
      setIsNewExpanded(true);
      previewSnapshotRef.current = {
        matched: matchedList,
        notFound: notFoundList,
        newProductPrices: initPrices,
        newProductNames: initNames,
        margin,
        ivaMode,
        divideByUnits,
        saveCost,
        updateNames,
        priceCol,
        salePriceCol,
        unitOverrides: { ...unitOverrides },
      };
      setStep("preview");
    } catch (e: any) {
      alert(`Error consultando la base de datos: ${e?.message ?? e}`);
    } finally {
      setLoading(false);
      setLoadingMsg("");
    }
  }

  async function applyPrices() {
    if (matched.length === 0) return;

    // "Precio por bulto" activo: nunca aplicamos una división dudosa — las
    // filas sin unidades resueltas quedan afuera de esta tanda (se avisa
    // antes de confirmar y en el resumen final).
    const afterUnits = divideByUnits ? matched.filter((m) => !m.unitsUnresolved) : matched;
    const skippedByUnits = matched.length - afterUnits.length;

    // Precio final $0 (celda vacía o con formato irreconocible en el Excel):
    // nunca se aplica una fila así — mismo criterio que las unidades sin
    // detectar arriba.
    const applicable = afterUnits.filter((m) => m.finalPrice > 0);
    const skippedByZeroPrice = afterUnits.length - applicable.length;

    if (applicable.length === 0) {
      alert("Ningún producto tiene un precio válido para aplicar — revisá las unidades y los precios en 0 en la vista previa.");
      return;
    }

    // Margen 0% + "guardar como costo": el precio de venta queda IGUAL al
    // costo y se pisa el markup_rate guardado de cada producto a 0 — es el
    // caso más fácil de aplicar sin querer porque el margen arranca en 0 por
    // default en cada archivo nuevo.
    const marginZeroTrap = saveCost && margin <= 0;

    const supplierName_ = supplierName.trim();
    const confirmMsg =
      (marginZeroTrap
        ? `⚠️ Margen en 0% con "Guardar también como costo" tildado: el precio de venta va a quedar IGUAL AL COSTO (sin ganancia) y se va a reemplazar el margen guardado de ${applicable.length} producto(s) por 0%.\n\n`
        : "") +
      (supplierName_
        ? `¿Aplicar precios a ${applicable.length} productos y asignarles el proveedor "${supplierName_}"?`
        : `¿Aplicar precios a ${applicable.length} productos?`) +
      (skippedByUnits > 0
        ? `\n\n⚠️ ${skippedByUnits} producto(s) sin unidades detectadas quedan AFUERA de esta tanda.`
        : "") +
      (skippedByZeroPrice > 0
        ? `\n\n⚠️ ${skippedByZeroPrice} producto(s) quedarían en $0,00 (precio vacío o no reconocido en el archivo) y quedan AFUERA de esta tanda.`
        : "");
    if (!window.confirm(confirmMsg)) return;

    const chunks: ProductMatch[][] = [];
    for (let i = 0; i < applicable.length; i += APPLY_CHUNK_SIZE) {
      chunks.push(applicable.slice(i, i + APPLY_CHUNK_SIZE));
    }

    setLoading(true);
    let totalUpdated = 0;
    const allErrors: string[] = [];

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      setLoadingMsg(
        chunks.length > 1
          ? `Aplicando ${totalUpdated} de ${applicable.length}...`
          : "Aplicando precios..."
      );

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), APPLY_CHUNK_TIMEOUT_MS);
      try {
        const updates = chunk.map((m) => ({
          productId: m.dbId,
          price: m.finalPrice,
          ...(saveCost ? { cost_net: m.importedPrice, markup_rate: margin } : {}),
          ...(updateNames && m.sourceName.trim() ? { name: m.sourceName.trim() } : {}),
          ...(divideByUnits && m.unitsResolved ? { units_per_case: m.unitsResolved } : {}),
        }));
        const res = await fetch("/api/products/bulk-price-import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ updates }),
          signal: controller.signal,
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json?.ok) throw new Error(json?.error ?? `Error HTTP ${res.status}`);

        totalUpdated += json.updated ?? 0;
        if (json.errors?.length) allErrors.push(...json.errors);
      } catch (e: any) {
        const reason =
          e?.name === "AbortError" ? "se agotó el tiempo de espera" : e?.message ?? "error desconocido";
        allErrors.push(
          `Lote ${i + 1}/${chunks.length} (${chunk.length} productos): ${reason}`
        );
        alert(
          `Se aplicaron ${totalUpdated} de ${applicable.length} precios antes de que fallara el lote ${i + 1}/${chunks.length}: ${reason}.\n\n` +
          `Los precios ya aplicados quedan guardados — podés reintentar la importación para completar el resto.`
        );
        break;
      } finally {
        clearTimeout(timeoutId);
      }
    }

    // Si hay proveedor tipeado, se asigna a todos los "encontrados" de esta
    // importación como paso independiente — no afecta el resultado de
    // precios de arriba, y corre aunque algún lote de precio haya fallado.
    let supplierAssigned: number | undefined;
    if (supplierName.trim()) {
      setLoadingMsg("Asignando proveedor...");
      try {
        const supplierId = await resolveSupplierId();
        supplierAssigned = await assignSupplierToIds(matched.map((m) => m.dbId), supplierId);
      } catch (e: any) {
        allErrors.push(`Proveedor: ${e?.message ?? e}`);
      }
    }

    setLoading(false);
    setLoadingMsg("");
    setApplySummary({
      updated: totalUpdated,
      notFound: notFound.length,
      errors: allErrors,
      supplierAssigned,
      unitsSkipped: skippedByUnits > 0 ? skippedByUnits : undefined,
      zeroPriceSkipped: skippedByZeroPrice > 0 ? skippedByZeroPrice : undefined,
    });
    setStep("done");
  }

  async function handleAddNew() {
    if (selectedNew.size === 0) return;
    if (!window.confirm(`¿Agregar ${selectedNew.size} producto(s) a la base de datos?`)) return;

    setLoading(true);
    setLoadingMsg("Agregando productos...");
    try {
      // Con "Precio por bulto" activo, nunca agregamos un producto nuevo con
      // una división dudosa — mismo criterio que en la tabla de encontrados.
      const eligibleSkus = Array.from(selectedNew).filter((sku) => {
        if (!divideByUnits) return true;
        const nf = notFound.find((n) => n.sku === sku);
        return !nf?.unitsUnresolved;
      });

      const products = eligibleSkus.map((sku) => {
        const nf = notFound.find((n) => n.sku === sku);
        const price = newProductPrices[sku] ?? 0;
        const costNet = nf?.costNet ?? 0;
        const row = findRowBySku(rows, detected.skuCol, sku);
        const hasFixedPrice = fixedSalePriceFromRow(row, salePriceCol) > 0;
        return {
          sku,
          name: (newProductNames[sku] ?? nf?.name ?? "").trim(),
          price,
          cost_net: costNet,
          markup_rate: hasFixedPrice ? impliedMarkupRate(price, costNet) : margin,
        };
      }).filter((p) => p.name && p.price > 0);

      if (products.length === 0) {
        alert("Completá el nombre y precio de todos los productos seleccionados.");
        return;
      }

      const supplierId = await resolveSupplierId();

      const res = await fetch("/api/products/bulk-create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ products, supplier_id: supplierId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!json?.ok) { alert(`Error: ${json?.error ?? "desconocido"}`); return; }

      setAddSummary({ created: json.created, updated: json.updated, errors: json.errors ?? [] });

      // Quitar los procesados de la lista de no encontrados
      const processedSkus = new Set(products.map((p) => p.sku));
      setNotFound((prev) => prev.filter((nf) => !processedSkus.has(nf.sku)));
      setSelectedNew(new Set());
    } catch (e: any) {
      alert(`Error: ${e?.message ?? e}`);
    } finally {
      setLoading(false);
      setLoadingMsg("");
    }
  }

  // Solo pantalla: vuelve la vista previa a como estaba al generarla. No
  // deshace nada ya aplicado a la base.
  function restorePreview() {
    const snap = previewSnapshotRef.current;
    if (!snap) return;
    if (!window.confirm("¿Restablecer la vista previa? Se pierden los cambios hechos en esta pantalla (margen, IVA, columnas, unidades, precios y nombres editados, selección).")) return;
    setMatched(snap.matched);
    setNotFound(snap.notFound);
    setNewProductPrices(snap.newProductPrices);
    setNewProductNames(snap.newProductNames);
    setSelectedNew(new Set());
    setMargin(snap.margin);
    setIvaMode(snap.ivaMode);
    setDivideByUnits(snap.divideByUnits);
    setSaveCost(snap.saveCost);
    setUpdateNames(snap.updateNames);
    setPriceCol(snap.priceCol);
    setSalePriceCol(snap.salePriceCol);
    setUnitOverrides(snap.unitOverrides);
  }

  // Respaldo de los precios que "Aplicar" va a pisar, tomado de la vista
  // previa (precio actual en la base al momento de generarla). Solo lectura.
  function downloadBackupCsv(rowsToBackup: ProductMatch[]) {
    const lines = [
      ["codigo_barras", "nombre", "precio_anterior", "precio_nuevo", "id_producto"].join(";"),
      ...rowsToBackup.map((m) =>
        [csvCell(m.sku), csvCell(m.dbName), csvCell(m.currentPrice), csvCell(m.finalPrice), csvCell(m.dbId)].join(";")
      ),
    ];
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const stamp = new Date().toLocaleString("sv-SE", { timeZone: "America/Argentina/Cordoba" })
      .slice(0, 16).replace(" ", "_").replace(":", "");
    a.href = url;
    a.download = `respaldo-precios-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function reset() {
    previewSnapshotRef.current = null;
    setStep("upload");
    setHeaders([]);
    setRows([]);
    setDetected({ skuCol: null, priceCols: [] });
    setPriceCol("");
    setSalePriceCol("");
    setMargin(0);
    setSaveCost(false);
    setUpdateNames(false);
    setMatched([]);
    setNotFound([]);
    setSelectedNew(new Set());
    setNewProductPrices({});
    setNewProductNames({});
    setAddSummary(null);
    setApplySummary(null);
    setAssignSummary(null);
    setSupplierName("");
    setDivideByUnits(false);
    setIvaMode("incluido");
    setUnitOverrides({});
    setTotalInFile(0);
    setPdfStats(null);
    setIsNewExpanded(true);
    setFileType(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  function handleMarginChange(val: number) {
    setMargin(val);
    if (step === "preview") {
      setMatched((prev) =>
        prev.map((m) => {
          const finalPrice = Math.round(m.importedPrice * (1 + val / 100) * 100) / 100;
          const diffPct =
            m.currentPrice > 0
              ? Math.round(((finalPrice - m.currentPrice) / m.currentPrice) * 10000) / 100
              : 0;
          return { ...m, finalPrice, diffPct };
        })
      );
      setNewProductPrices((prev) => {
        const next = { ...prev };
        for (const nf of notFound) {
          const row = findRowBySku(rows, detected.skuCol, nf.sku);
          next[nf.sku] = resolveNewProductPrice(row, salePriceCol, nf.costNet, val);
        }
        return next;
      });
    }
  }

  function handleSalePriceColChange(col: string) {
    setSalePriceCol(col);
    if (step === "preview") {
      setNewProductPrices((prev) => {
        const next = { ...prev };
        for (const nf of notFound) {
          const row = findRowBySku(rows, detected.skuCol, nf.sku);
          next[nf.sku] = resolveNewProductPrice(row, col, nf.costNet, margin);
        }
        return next;
      });
    }
  }

  const fmt = (n: number) =>
    n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // Con "Precio por bulto" activo, las filas sin unidades resueltas no se
  // pueden seleccionar para agregar — mismo criterio de "nunca aplicar una
  // división dudosa" que en la tabla de encontrados.
  const selectableNotFound = divideByUnits ? notFound.filter((nf) => !nf.unitsUnresolved) : notFound;
  const allNewSelected =
    selectableNotFound.length > 0 && selectedNew.size === selectableNotFound.length;
  const someNewSelected = selectedNew.size > 0 && !allNewSelected;

  // Solo tiene sentido contar esto con "Precio por bulto" activo — combina
  // matched + notFound porque ambas tablas se ven afectadas por la división.
  const unitsResolvedCount =
    matched.filter((m) => !m.unitsUnresolved).length + notFound.filter((n) => !n.unitsUnresolved).length;
  const unitsUnresolvedCount =
    matched.filter((m) => m.unitsUnresolved).length + notFound.filter((n) => n.unitsUnresolved).length;
  const afterUnitsMatched = divideByUnits ? matched.filter((m) => !m.unitsUnresolved) : matched;
  const unitsExcludedCount = matched.length - afterUnitsMatched.length;
  // Precio final $0 (celda vacía o con formato irreconocible) — nunca se
  // aplica, mismo criterio que las unidades sin detectar.
  const applicableMatched = afterUnitsMatched.filter((m) => m.finalPrice > 0);
  const zeroPriceMatchedCount = afterUnitsMatched.length - applicableMatched.length;
  const excludedMatchedCount = matched.length - applicableMatched.length;

  return (
    <div className="mx-auto max-w-5xl p-4">
      <h1 className="text-2xl font-semibold mb-1">Importar precios</h1>
      <p className="text-[#5B6470] text-sm mb-6">
        Actualizá precios en masa desde un archivo Excel o PDF del proveedor.
      </p>

      {/* ── Step: Upload ───────────────────────────────────────────────── */}
      {step === "upload" && (
        <div className="border rounded-lg p-6 bg-white max-w-xl">
          <h2 className="font-semibold text-lg mb-4">1. Subir archivo</h2>

          <div className="mb-4">
            <label className="block text-sm font-medium text-[#3B424B] mb-2">
              Archivo de precios (.xlsx, .xls o .pdf)
            </label>
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls,.pdf"
              onChange={handleFile}
              disabled={loading}
              className="block w-full text-sm border rounded px-3 py-2 cursor-pointer disabled:opacity-50"
            />
            {loading && (
              <p className="mt-2 text-sm text-[#1A5FA8] animate-pulse">{loadingMsg}</p>
            )}
          </div>

          {headers.length > 0 && !loading && (
            <div className="mt-4 space-y-4">
              <div className="bg-[#F7F8FA] rounded p-3 text-sm">
                <p className="font-medium mb-1">
                  Archivo {fileType === "pdf" ? "PDF" : "Excel"} cargado:
                </p>
                <p>
                  <span className="font-medium">Código de barras: </span>
                  {detected.skuCol ? (
                    <span className="text-[#1E7D3A] font-semibold">{detected.skuCol}</span>
                  ) : (
                    <span className="text-[#9F1239]">No detectada</span>
                  )}
                </p>
                <p className="mt-1">
                  <span className="font-medium">Columnas de precio: </span>
                  {detected.priceCols.length > 0 ? (
                    <span className="text-[#1E7D3A]">{detected.priceCols.join(", ")}</span>
                  ) : (
                    <span className="text-[#9F1239]">No detectadas</span>
                  )}
                </p>
                <p className="mt-1 text-[#5B6470]">{rows.length} productos en el archivo</p>
                {pdfStats && (
                  <div className="mt-2 text-xs text-[#68707C] space-y-0.5">
                    <p>{pdfStats.linesWithEan} líneas con código de barras · {pdfStats.totalFound} con precio válido</p>
                    {pdfStats.sinExistencia > 0 && (
                      <p className="text-[#1A5FA8]">
                        {pdfStats.sinExistencia} marcadas "S/E" (Sin Existencia del proveedor) — se cargan igual
                      </p>
                    )}
                    {pdfStats.skippedNoPrice > 0 && (
                      <p className="text-[#8A5300]">
                        {pdfStats.skippedNoPrice} líneas con EAN sin precio reconocido
                        {pdfStats.skippedNoPrice > 0 && " — puede haber más productos en el PDF"}
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-[#3B424B] mb-1">
                  Columna de precio para actualizar existentes
                </label>
                <select
                  className="border rounded px-3 py-2 w-full"
                  value={priceCol}
                  onChange={(e) => setPriceCol(e.target.value)}
                >
                  <option value="">— Elegir columna —</option>
                  {headers.map((h) => (
                    <option key={h} value={h}>{h}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-[#3B424B] mb-1">
                  Columna de precio de venta fijo (opcional, solo para productos nuevos)
                </label>
                <select
                  className="border rounded px-3 py-2 w-full"
                  value={salePriceCol}
                  onChange={(e) => setSalePriceCol(e.target.value)}
                >
                  <option value="">Ninguna — calcular con margen</option>
                  {headers.map((h) => (
                    <option key={h} value={h}>{h}</option>
                  ))}
                </select>
                {salePriceCol && (
                  <p className="text-xs text-[#5B6470] mt-1">
                    Los productos nuevos con valor en "{salePriceCol}" van a usar ese precio tal
                    cual (no se calcula con margen). Sigue siendo editable fila por fila en la
                    vista previa.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-[#3B424B] mb-1">
                  Margen de ganancia a aplicar (%)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    className="border rounded px-3 py-2 w-28"
                    value={margin}
                    onChange={(e) => setMargin(Number(e.target.value))}
                  />
                  <span className="text-[#5B6470] text-sm">
                    {margin > 0 ? `+${margin}% sobre el precio importado` : "Sin margen adicional"}
                  </span>
                </div>
              </div>

              <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={saveCost}
                  onChange={(e) => setSaveCost(e.target.checked)}
                  className="w-4 h-4"
                />
                Guardar también como precio de costo (cost_net)
              </label>
              {saveCost && (
                <p className="text-xs text-[#5B6470]">
                  El precio importado del proveedor se guarda como costo; el precio de venta
                  queda en costo + margen.
                </p>
              )}

              <div className="border-t pt-4 space-y-3">
                <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={divideByUnits}
                    onChange={(e) => handleDivideByUnitsChange(e.target.checked)}
                    className="w-4 h-4"
                  />
                  Precio por bulto — dividir por unidades
                </label>
                {divideByUnits && (
                  <p className="text-xs text-[#5B6470]">
                    La columna de precio elegida arriba trae el precio del bulto/caja, no de la
                    unidad. Se detectan las unidades en la descripción (patrón "X 24U", "X12U",
                    etc.) y se calcula costo unitario = precio bulto ÷ unidades. Las filas donde no
                    se puede detectar quedan marcadas en la vista previa para corregir a mano.
                  </p>
                )}

                <div>
                  <label className="block text-sm font-medium text-[#3B424B] mb-1">
                    El precio de la lista es
                  </label>
                  <select
                    className="border rounded px-3 py-2 w-full"
                    value={ivaMode}
                    onChange={(e) => handleIvaModeChange(e.target.value as "incluido" | "sumar21")}
                  >
                    <option value="incluido">Con IVA incluido</option>
                    <option value="sumar21">Sin IVA — sumar 21%</option>
                  </select>
                </div>
              </div>

              <button
                onClick={buildPreview}
                disabled={loading || !detected.skuCol || !priceCol}
                className="bg-blue-700 text-white rounded px-5 py-2 font-medium disabled:opacity-50 w-full"
              >
                {loading ? loadingMsg : "Ver vista previa →"}
              </button>
            </div>
          )}

          {headers.length === 0 && !loading && (
            <div className="mt-4 space-y-4 text-sm text-[#5B6470]">
              <div>
                <p className="font-medium mb-1">Formato Excel (proveedor genérico):</p>
                <ul className="list-disc ml-5 space-y-0.5">
                  <li><strong>Cod.Barra</strong> — código de barras (SKU)</li>
                  <li><strong>Detalle</strong> — nombre del producto</li>
                  <li><strong>Precio/SI</strong> — precio sin IVA</li>
                  <li><strong>Precio/CI</strong> — precio con IVA</li>
                </ul>
              </div>
              <div>
                <p className="font-medium mb-1">Formato PDF (lista Empreto Haldemann):</p>
                <ul className="list-disc ml-5 space-y-0.5">
                  <li>Columnas: <strong>Codigo, Cod.Barra, Detalle, Bulto, Precio/SI, Precio/CI</strong></li>
                  <li>Se detectan automáticamente los EAN de 12-13 dígitos</li>
                </ul>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── Step: Preview ──────────────────────────────────────────────── */}
      {step === "preview" && (
        <div>
          <div className="flex items-center gap-3 mb-5 flex-wrap">
            <button onClick={() => setStep("upload")} className="text-sm text-[#5B6470] underline">
              ← Volver
            </button>
            <button
              onClick={restorePreview}
              disabled={loading}
              title="Vuelve la vista previa a como estaba al generarla (no deshace importaciones ya aplicadas)"
              className="text-sm text-[#5B6470] underline disabled:opacity-50"
            >
              ↺ Restablecer vista previa
            </button>
            <div className="flex items-center gap-2 text-sm flex-wrap">
              <span className="bg-[#F3F4F6] rounded-full px-3 py-1 font-semibold text-[#3B424B]">
                {totalInFile} en el {fileType === "pdf" ? "PDF" : "archivo"}
              </span>
              <span className="text-[#68707C]">·</span>
              <span className="bg-[#E6F4EA] text-[#1E7D3A] rounded-full px-3 py-1 font-semibold">
                {matched.length} encontrados en el sistema
              </span>
              <span className="text-[#68707C]">·</span>
              {notFound.length > 0 ? (
                <a
                  href="#productos-nuevos"
                  className="bg-[#E8F0FA] text-[#1A5FA8] rounded-full px-3 py-1 font-semibold hover:bg-blue-200 underline decoration-dotted"
                >
                  {notFound.length} nuevos no cargados ↓
                </a>
              ) : (
                <span className="bg-[#E8F0FA] text-[#1A5FA8] rounded-full px-3 py-1 font-semibold">
                  {notFound.length} nuevos no cargados
                </span>
              )}
              {divideByUnits && (
                <>
                  <span className="text-[#68707C]">·</span>
                  <span className="bg-[#F3F4F6] rounded-full px-3 py-1 font-semibold text-[#3B424B]">
                    {unitsResolvedCount} con unidades detectadas
                  </span>
                  {unitsUnresolvedCount > 0 && (
                    <span className="bg-[#FCE8EE] text-[#9F1239] rounded-full px-3 py-1 font-semibold">
                      {unitsUnresolvedCount} sin detectar (revisar)
                    </span>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Controls */}
          <div className="flex gap-4 mb-4 items-end flex-wrap">
            <div>
              <label className="block text-xs font-medium text-[#5B6470] mb-1">
                Columna de precio
              </label>
              <select
                className="border rounded px-3 py-2 text-sm"
                value={priceCol}
                onChange={(e) => {
                  const col = e.target.value;
                  setPriceCol(col);
                  setMatched((prev) =>
                    prev.map((m) => {
                      const row = rows.find(
                        (r) => String(r[detected.skuCol!] ?? "").trim() === m.sku
                      );
                      const rawBulkPrice = row ? parsePrice(row[col]) : m.rawBulkPrice;
                      const deriv = deriveUnitPricing(rawBulkPrice, m.sourceName, divideByUnits, ivaMode, unitOverrides[m.sku] ?? null);
                      const importedPrice = deriv.effectiveCost;
                      const finalPrice = Math.round(importedPrice * (1 + margin / 100) * 100) / 100;
                      const diffPct =
                        m.currentPrice > 0
                          ? Math.round(((finalPrice - m.currentPrice) / m.currentPrice) * 10000) / 100
                          : 0;
                      return {
                        ...m, importedPrice, finalPrice, diffPct, rawBulkPrice,
                        detectedUnits: deriv.detectedUnits, unitsResolved: deriv.unitsResolved, unitsUnresolved: deriv.unitsUnresolved,
                      };
                    })
                  );
                  setNotFound((prev) =>
                    prev.map((nf) => {
                      const row = rows.find(
                        (r) => String(r[detected.skuCol!] ?? "").trim() === nf.sku
                      );
                      const rawBulkPrice = row ? costForNewProduct(row, col) : nf.rawBulkPrice;
                      const deriv = deriveUnitPricing(rawBulkPrice, nf.name, divideByUnits, ivaMode, unitOverrides[nf.sku] ?? null);
                      return {
                        ...nf, costNet: deriv.effectiveCost, rawBulkPrice,
                        detectedUnits: deriv.detectedUnits, unitsResolved: deriv.unitsResolved, unitsUnresolved: deriv.unitsUnresolved,
                      };
                    })
                  );
                  setNewProductPrices((prev) => {
                    const next = { ...prev };
                    for (const nf of notFound) {
                      const row = rows.find(
                        (r) => String(r[detected.skuCol!] ?? "").trim() === nf.sku
                      );
                      const rawBulkPrice = row ? costForNewProduct(row, col) : nf.rawBulkPrice;
                      const deriv = deriveUnitPricing(rawBulkPrice, nf.name, divideByUnits, ivaMode, unitOverrides[nf.sku] ?? null);
                      next[nf.sku] = resolveNewProductPrice(row, salePriceCol, deriv.effectiveCost, margin);
                    }
                    return next;
                  });
                }}
              >
                {headers.map((h) => (
                  <option key={h} value={h}>{h}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#5B6470] mb-1">
                Margen adicional (%)
              </label>
              <input
                type="number"
                min={0}
                step={0.5}
                className="border rounded px-3 py-2 w-24 text-sm"
                value={margin}
                onChange={(e) => handleMarginChange(Number(e.target.value))}
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#5B6470] mb-1">
                Precio de venta fijo (nuevos)
              </label>
              <select
                className="border rounded px-3 py-2 text-sm"
                value={salePriceCol}
                onChange={(e) => handleSalePriceColChange(e.target.value)}
              >
                <option value="">Ninguna — calcular con margen</option>
                {headers.map((h) => (
                  <option key={h} value={h}>{h}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#5B6470] mb-1">
                Proveedor (opcional)
              </label>
              <input
                type="text"
                list="suppliers-datalist"
                value={supplierName}
                onChange={(e) => setSupplierName(e.target.value)}
                placeholder="Sin proveedor"
                className="border rounded px-3 py-2 w-48 text-sm"
              />
              <datalist id="suppliers-datalist">
                {suppliers.map((s) => (
                  <option key={s.id} value={s.name} />
                ))}
              </datalist>
            </div>

            <label className="flex items-center gap-2 text-sm cursor-pointer select-none pb-2">
              <input
                type="checkbox"
                checked={saveCost}
                onChange={(e) => setSaveCost(e.target.checked)}
                className="w-4 h-4"
              />
              Guardar también como costo
            </label>

            <label className="flex items-center gap-2 text-sm cursor-pointer select-none pb-2">
              <input
                type="checkbox"
                checked={updateNames}
                onChange={(e) => setUpdateNames(e.target.checked)}
                className="w-4 h-4"
              />
              Actualizar también el nombre desde la lista
            </label>

            <label className="flex items-center gap-2 text-sm cursor-pointer select-none pb-2">
              <input
                type="checkbox"
                checked={divideByUnits}
                onChange={(e) => handleDivideByUnitsChange(e.target.checked)}
                className="w-4 h-4"
              />
              Precio por bulto — dividir por unidades
            </label>

            {divideByUnits && (
              <div>
                <label className="block text-xs font-medium text-[#5B6470] mb-1">
                  Precio de lista
                </label>
                <select
                  className="border rounded px-3 py-2 text-sm"
                  value={ivaMode}
                  onChange={(e) => handleIvaModeChange(e.target.value as "incluido" | "sumar21")}
                >
                  <option value="incluido">Con IVA incluido</option>
                  <option value="sumar21">Sin IVA — sumar 21%</option>
                </select>
              </div>
            )}

            <button
              onClick={() => downloadBackupCsv(applicableMatched)}
              disabled={loading || applicableMatched.length === 0}
              title="Descarga el precio actual de los productos que se van a pisar, para poder restaurarlos si la importación sale mal"
              className="border border-emerald-700 text-[#1E7D3A] rounded px-4 py-2 text-sm font-medium disabled:opacity-50"
            >
              Descargar respaldo (CSV)
            </button>

            <button
              onClick={applyPrices}
              disabled={loading || applicableMatched.length === 0}
              className="bg-[#186A31] text-white rounded px-5 py-2 font-medium disabled:opacity-50"
            >
              {loading
                ? loadingMsg
                : `Aplicar precios a existentes (${applicableMatched.length}${
                    unitsExcludedCount > 0 ? ` · ${unitsExcludedCount} sin unidades` : ""
                  }${zeroPriceMatchedCount > 0 ? ` · ${zeroPriceMatchedCount} en $0` : ""})`}
            </button>

            <button
              onClick={assignSupplierOnly}
              disabled={loading || matched.length === 0 || !supplierName.trim()}
              title={!supplierName.trim() ? "Elegí o escribí un proveedor primero" : undefined}
              className="bg-white border border-blue-700 text-[#1A5FA8] rounded px-5 py-2 font-medium disabled:opacity-50"
            >
              {loading ? loadingMsg : `Asignar proveedor sin tocar precios (${matched.length})`}
            </button>
          </div>

          {assignSummary && (
            <p className="text-xs text-[#1A5FA8] mb-2">
              Proveedor asignado a {assignSummary.updated} producto(s) — los precios no se modificaron.
            </p>
          )}

          {updateNames && (
            <p className="text-xs text-[#8A5300] mb-2">
              "Actualizar también el nombre" está activo: al aplicar, el nombre de cada producto
              encontrado se va a pisar con el "Nombre en {fileType === "pdf" ? "PDF" : "archivo"}"
              de la tabla de abajo (solo si esa columna no viene vacía para esa fila).
            </p>
          )}

          {divideByUnits && unitsExcludedCount > 0 && (
            <p className="text-xs text-[#9F1239] mb-2 font-medium">
              {unitsExcludedCount} producto(s) sin unidades detectadas — no se van a aplicar
              hasta que corrijas la columna "Unidades" en la tabla de abajo (o los cargues aparte).
            </p>
          )}

          {zeroPriceMatchedCount > 0 && (
            <p className="text-xs text-[#9F1239] mb-2 font-medium">
              {zeroPriceMatchedCount} producto(s) quedarían en $0,00 (precio vacío o no reconocido
              en el archivo) — no se van a aplicar. Revisá esas filas en el Excel.
            </p>
          )}

          <p className="text-xs text-[#5B6470] mb-4">
            {margin > 0
              ? `Margen aplicado: ${margin}% — el precio de venta se calcula como precio de lista × ${(1 + margin / 100).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`
              : "Sin margen aplicado — el precio de venta es igual al precio de lista."}
          </p>

          {/* ── Productos nuevos para agregar (arriba: es lo que requiere ──
              acción del supervisor; la lista de encontrados es informativa) ── */}
          {notFound.length > 0 && (
            <div id="productos-nuevos" className="border rounded bg-white overflow-hidden mb-6 scroll-mt-4">
              {/* Header con toggle de expandir/colapsar */}
              <div className="bg-[#E8F0FA] border-b px-4 py-3">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <button
                    onClick={() => setIsNewExpanded((v) => !v)}
                    className="flex items-center gap-2 text-sm font-semibold text-[#1A5FA8] hover:text-blue-900 select-none"
                  >
                    <span className="text-xs">{isNewExpanded ? "▼" : "▶"}</span>
                    Productos nuevos no cargados ({notFound.length})
                  </button>
                  {isNewExpanded && (
                    <div className="flex items-center gap-3 flex-wrap">
                      <label className="flex items-center gap-1.5 text-sm cursor-pointer select-none text-[#1A5FA8]">
                        <input
                          type="checkbox"
                          checked={allNewSelected}
                          ref={(el) => { if (el) el.indeterminate = someNewSelected; }}
                          onChange={(e) => {
                            setSelectedNew(
                              e.target.checked ? new Set(selectableNotFound.map((nf) => nf.sku)) : new Set()
                            );
                          }}
                          className="w-4 h-4"
                        />
                        Seleccionar todos
                      </label>
                      {selectedNew.size > 0 && (
                        <span className="text-xs text-[#1A5FA8]">{selectedNew.size} seleccionados</span>
                      )}
                      <button
                        onClick={handleAddNew}
                        disabled={loading || selectedNew.size === 0}
                        className="bg-blue-700 text-white rounded px-4 py-2 text-sm font-medium disabled:opacity-50 whitespace-nowrap"
                      >
                        {loading && loadingMsg === "Agregando productos..."
                          ? "Agregando..."
                          : `Agregar seleccionados (${selectedNew.size})`}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {isNewExpanded && (
                <>
              {/* Resultado inline del agregar */}
              {addSummary && (
                <div className="bg-[#E6F4EA] border-b px-4 py-2 text-sm text-[#1E7D3A] flex items-center gap-2">
                  <Icon name="check" size={16} />
                  <span>
                    {addSummary.created > 0 && `${addSummary.created} producto(s) creado(s)`}
                    {addSummary.created > 0 && addSummary.updated > 0 && " · "}
                    {addSummary.updated > 0 && `${addSummary.updated} precio(s) actualizado(s)`}
                    {addSummary.errors.length > 0 && ` · ${addSummary.errors.length} error(es)`}
                  </span>
                </div>
              )}

              <table className="w-full text-sm">
                <thead className="bg-[#F7F8FA] text-xs text-[#5B6470] border-b">
                  <tr>
                    <th className="p-2 w-8"></th>
                    <th className="p-2 text-left">Código de barras</th>
                    <th className="p-2 text-left">Nombre</th>
                    {!divideByUnits && <th className="p-2 text-right text-[#68707C]">Costo</th>}
                    {divideByUnits && <th className="p-2 text-right text-[#68707C]">Precio bulto</th>}
                    {divideByUnits && <th className="p-2 text-center">Unidades</th>}
                    {divideByUnits && <th className="p-2 text-right text-[#68707C]">Costo unitario</th>}
                    <th className="p-2 text-right">
                      Precio de venta {margin > 0 ? `(costo + ${margin}%)` : "(sin margen)"}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {notFound.map((nf) => {
                    const isSelected = selectedNew.has(nf.sku);
                    const disabledForUnits = divideByUnits && nf.unitsUnresolved;
                    const salePriceRow = salePriceCol ? findRowBySku(rows, detected.skuCol, nf.sku) : undefined;
                    const hasFixedSalePrice = fixedSalePriceFromRow(salePriceRow, salePriceCol) > 0;
                    return (
                      <tr
                        key={nf.sku}
                        className={`border-t ${
                          disabledForUnits ? "bg-[#FCE8EE]" : isSelected ? "bg-[#E8F0FA]" : "hover:bg-[#F7F8FA]"
                        }`}
                      >
                        <td className="p-2 text-center">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={disabledForUnits}
                            title={disabledForUnits ? "Corregí las unidades para poder agregarlo" : undefined}
                            onChange={(e) => {
                              const next = new Set(selectedNew);
                              if (e.target.checked) next.add(nf.sku);
                              else next.delete(nf.sku);
                              setSelectedNew(next);
                            }}
                            className="w-4 h-4"
                          />
                        </td>
                        <td className="p-2 font-mono text-xs text-[#3B424B]">
                          <div className="flex items-center gap-1.5">
                            {nf.sku}
                            {nf.sinExistencia && (
                              <span
                                className="rounded-full bg-[#E8F0FA] text-[#1A5FA8] px-1.5 py-0.5 text-[10px] font-semibold font-sans"
                                title="El proveedor marcó esta línea como Sin Existencia (S/E) — no afecta la carga"
                              >
                                S/E
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="p-2">
                          <input
                            type="text"
                            value={newProductNames[nf.sku] ?? nf.name}
                            onChange={(e) =>
                              setNewProductNames((prev) => ({ ...prev, [nf.sku]: e.target.value }))
                            }
                            className="border rounded px-2 py-1 text-sm w-full min-w-[180px]"
                            placeholder="Nombre del producto"
                          />
                        </td>
                        {!divideByUnits && (
                          <td className="p-2 text-right text-[#68707C] text-xs">
                            {nf.costNet > 0 ? `$${fmt(nf.costNet)}` : "—"}
                          </td>
                        )}
                        {divideByUnits && (
                          <td className="p-2 text-right text-[#68707C] text-xs">${fmt(nf.rawBulkPrice)}</td>
                        )}
                        {divideByUnits && (
                          <td className="p-2 text-center">
                            <input
                              type="number"
                              min={1}
                              step={1}
                              value={unitOverrides[nf.sku] ?? nf.detectedUnits ?? ""}
                              onChange={(e) => handleUnitOverrideChange(nf.sku, e.target.value)}
                              placeholder="?"
                              className={`border rounded px-2 py-1 w-16 text-center text-sm ${
                                nf.unitsUnresolved ? "border-red-500 text-[#9F1239] bg-white" : ""
                              }`}
                            />
                            {nf.unitsUnresolved && (
                              <div className="text-[10px] text-[#9F1239] mt-0.5">sin detectar</div>
                            )}
                          </td>
                        )}
                        {divideByUnits && (
                          <td className="p-2 text-right text-[#68707C] text-xs">${fmt(nf.costNet)}</td>
                        )}
                        <td className="p-2 text-right">
                          <input
                            type="number"
                            min={0}
                            step={0.01}
                            value={newProductPrices[nf.sku] ?? 0}
                            onChange={(e) =>
                              setNewProductPrices((prev) => ({
                                ...prev,
                                [nf.sku]: Number(e.target.value),
                              }))
                            }
                            title={hasFixedSalePrice ? `Precio fijo tomado de "${salePriceCol}"` : undefined}
                            className={`border rounded px-2 py-1 w-28 text-right text-sm ${
                              isSelected && (newProductPrices[nf.sku] ?? 0) <= 0
                                ? "border-red-400"
                                : hasFixedSalePrice
                                ? "border-emerald-400"
                                : ""
                            }`}
                          />
                          {hasFixedSalePrice && (
                            <div className="text-[10px] text-[#1E7D3A] mt-0.5">fijo del archivo</div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
                </>
              )}
            </div>
          )}

          {/* Matched products */}
          {matched.length > 0 && (
            <div className="border rounded bg-white overflow-auto mb-6">
              <div className="bg-[#F7F8FA] px-4 py-2 border-b text-sm font-medium text-[#3B424B]">
                Productos encontrados en la base de datos ({matched.length})
              </div>
              <table className="w-full text-sm">
                <thead className="bg-[#F7F8FA] text-xs text-[#5B6470]">
                  <tr>
                    <th className="p-2 text-left">Producto (DB)</th>
                    <th className="p-2 text-left">Nombre en {fileType === "pdf" ? "PDF" : "archivo"}</th>
                    <th className="p-2 text-right">Precio actual</th>
                    {divideByUnits && <th className="p-2 text-right text-[#68707C]">Precio bulto</th>}
                    {divideByUnits && <th className="p-2 text-center">Unidades</th>}
                    <th className="p-2 text-right">{divideByUnits ? "Costo unitario" : "Precio importado"}</th>
                    {margin > 0 && <th className="p-2 text-right">Precio final (+{margin}%)</th>}
                    <th className="p-2 text-right">Diferencia</th>
                  </tr>
                </thead>
                <tbody>
                  {matched.map((m) => (
                    <tr key={m.sku} className={`border-t hover:bg-[#F7F8FA] ${m.unitsUnresolved || m.finalPrice <= 0 ? "bg-[#FCE8EE]" : ""}`}>
                      <td className="p-2">
                        <div className="font-medium flex items-center gap-1.5">
                          {m.dbName}
                          {m.sinExistencia && (
                            <span
                              className="rounded-full bg-[#E8F0FA] text-[#1A5FA8] px-1.5 py-0.5 text-[10px] font-semibold"
                              title="El proveedor marcó esta línea como Sin Existencia (S/E) — no afecta la carga"
                            >
                              S/E
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[#5B6470]">{m.sku}</div>
                      </td>
                      <td className="p-2 text-[#5B6470] text-xs">{m.sourceName || "—"}</td>
                      <td className="p-2 text-right">${fmt(m.currentPrice)}</td>
                      {divideByUnits && (
                        <td className="p-2 text-right text-[#68707C] text-xs">${fmt(m.rawBulkPrice)}</td>
                      )}
                      {divideByUnits && (
                        <td className="p-2 text-center">
                          <input
                            type="number"
                            min={1}
                            step={1}
                            value={unitOverrides[m.sku] ?? m.detectedUnits ?? ""}
                            onChange={(e) => handleUnitOverrideChange(m.sku, e.target.value)}
                            placeholder="?"
                            className={`border rounded px-2 py-1 w-16 text-center text-sm ${
                              m.unitsUnresolved ? "border-red-500 text-[#9F1239] bg-white" : ""
                            }`}
                          />
                          {m.unitsUnresolved && (
                            <div className="text-[10px] text-[#9F1239] mt-0.5">sin detectar</div>
                          )}
                        </td>
                      )}
                      <td className="p-2 text-right">${fmt(m.importedPrice)}</td>
                      {margin > 0 && (
                        <td className="p-2 text-right font-semibold">${fmt(m.finalPrice)}</td>
                      )}
                      <td
                        className={`p-2 text-right font-semibold ${
                          m.diffPct > 0 ? "text-[#9F1239]" : m.diffPct < 0 ? "text-[#1E7D3A]" : "text-[#68707C]"
                        }`}
                      >
                        {m.diffPct > 0 ? "+" : ""}{m.diffPct}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {notFound.length === 0 && matched.length === 0 && (
            <p className="text-[#5B6470] text-sm">
              No se encontraron productos. Verificá las columnas detectadas.
            </p>
          )}
        </div>
      )}

      {/* ── Step: Done ─────────────────────────────────────────────────── */}
      {step === "done" && applySummary && (
        <div className="max-w-lg border rounded-lg p-6 bg-white">
          <div className="mb-4 flex justify-center text-[#1E7D3A]"><Icon name="check" size={44} /></div>
          <h2 className="text-xl font-semibold text-center mb-6">Importación completada</h2>

          <div className="space-y-3 mb-6">
            <div className="flex justify-between items-center py-2 border-b">
              <span className="text-[#5B6470]">Precios actualizados</span>
              <span className="font-bold text-[#1E7D3A] text-lg">{applySummary.updated}</span>
            </div>
            <div className="flex justify-between items-center py-2 border-b">
              <span className="text-[#5B6470]">No encontrados (sin cambios)</span>
              <span className="font-bold text-[#8A5300] text-lg">{applySummary.notFound}</span>
            </div>
            {applySummary.supplierAssigned !== undefined && (
              <div className="flex justify-between items-center py-2 border-b">
                <span className="text-[#5B6470]">Proveedor asignado</span>
                <span className="font-bold text-[#1A5FA8] text-lg">{applySummary.supplierAssigned}</span>
              </div>
            )}
            {applySummary.unitsSkipped !== undefined && (
              <div className="flex justify-between items-center py-2 border-b">
                <span className="text-[#5B6470]">Sin unidades detectadas (no aplicados)</span>
                <span className="font-bold text-[#9F1239] text-lg">{applySummary.unitsSkipped}</span>
              </div>
            )}
            {applySummary.zeroPriceSkipped !== undefined && (
              <div className="flex justify-between items-center py-2 border-b">
                <span className="text-[#5B6470]">En $0,00 (no aplicados)</span>
                <span className="font-bold text-[#9F1239] text-lg">{applySummary.zeroPriceSkipped}</span>
              </div>
            )}
            {addSummary && (addSummary.created > 0 || addSummary.updated > 0) && (
              <div className="flex justify-between items-center py-2 border-b">
                <span className="text-[#5B6470]">Productos nuevos agregados</span>
                <span className="font-bold text-[#1A5FA8] text-lg">
                  {addSummary.created + addSummary.updated}
                </span>
              </div>
            )}
            {applySummary.errors.length > 0 && (
              <div className="py-2 border-b">
                <span className="text-[#5B6470]">Errores ({applySummary.errors.length})</span>
                <ul className="mt-1 text-xs text-[#9F1239] space-y-1">
                  {applySummary.errors.slice(0, 5).map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                  {applySummary.errors.length > 5 && (
                    <li>...y {applySummary.errors.length - 5} más</li>
                  )}
                </ul>
              </div>
            )}
          </div>

          <div className="flex gap-3">
            <button onClick={reset} className="flex-1 border rounded px-4 py-2 text-sm">
              Nueva importación
            </button>
            <a
              href="/products"
              className="flex-1 bg-blue-700 text-white rounded px-4 py-2 text-sm text-center"
            >
              Ver precios
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
