// Fase 3 — Nombre de producto a partir del catálogo SEPA.
// Arma "nombre + marca + presentación" sin duplicar lo que el nombre ya trae.
// Ejemplo: { nombre: "Yogur griego con cereal", marca: "Yogurísimo", cantidad: "162", unidad: "gr" }
//          → "Yogur griego con cereal Yogurísimo 162 g"
// Reglas:
//  - Unidades normalizadas solo si son inequívocas: g, kg, ml, L, u. Una unidad
//    desconocida no se agrega (mejor sin presentación que con una equivocada).
//  - No se convierten cantidades (1000 g queda 1000 g).
//  - Si el nombre ya tiene una cantidad con unidad (162g, 162 GR, x162, 1,5 L…)
//    no se agrega otra.
//  - Si el nombre ya contiene la marca (sin importar mayúsculas, acentos ni
//    espacios) no se repite.
//  - Textos en MAYÚSCULAS se pasan a minúsculas con inicial (marca: cada palabra).

export type SepaRef = {
  nombre?: string | null;
  marca?: string | null;
  cantidad?: string | number | null;
  unidad?: string | null;
};

const UNIT_ALIASES: Record<string, "g" | "kg" | "ml" | "L" | "u"> = {
  g: "g", gr: "g", grs: "g", gramo: "g", gramos: "g",
  kg: "kg", kgs: "kg", kilo: "kg", kilos: "kg", kilogramo: "kg", kilogramos: "kg",
  ml: "ml", cc: "ml", cm3: "ml", mililitro: "ml", mililitros: "ml",
  l: "L", lt: "L", lts: "L", litro: "L", litros: "L",
  u: "u", un: "u", uni: "u", unid: "u", unids: "u", unidad: "u", unidades: "u",
};

// Unidades que se reconocen dentro de un nombre (incluye las de arriba).
const UNIT_WORDS = Object.keys(UNIT_ALIASES).sort((a, b) => b.length - a.length).join("|");
// "162g", "162 gr", "1,5 L", "x162", "x 6 u", "6x200ml", "x 12"
const QTY_IN_NAME = new RegExp(
  `(\\d+(?:[.,]\\d+)?\\s*(?:${UNIT_WORDS})\\b)|(\\bx\\s*\\d+(?:[.,]\\d+)?\\b)|(\\d+\\s*x\\s*\\d+)`,
  "i"
);

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

/** Minúsculas sin acentos ni espacios, para comparar. */
export function foldText(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isAllCaps(s: string): boolean {
  const letters = s.replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g, "");
  return letters.length >= 2 && letters === letters.toUpperCase();
}

function sentenceCase(s: string): string {
  const lower = s.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[\s\-/])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());
}

/** "162.00" → "162"; "1.5" → "1,5"; inválido → null. */
export function formatQuantity(raw: string | number | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return null;
  const rounded = Math.round(n * 1000) / 1000;
  return String(rounded).replace(".", ",");
}

export function normalizeUnit(raw: string | null | undefined): "g" | "kg" | "ml" | "L" | "u" | null {
  if (!raw) return null;
  const k = raw.trim().toLowerCase().replace(/\.$/, "");
  return UNIT_ALIASES[k] ?? null;
}

/** Presentación normalizada ("162 g", "1,5 L", "x 6 u") o null si no es inequívoca. */
export function formatPresentation(cantidad: SepaRef["cantidad"], unidad: SepaRef["unidad"]): string | null {
  const q = formatQuantity(cantidad);
  const u = normalizeUnit(unidad);
  if (!q || !u) return null;
  if (u === "u") return q === "1" ? null : `x ${q} u`;
  return `${q} ${u}`;
}

export function nameHasQuantity(name: string): boolean {
  return QTY_IN_NAME.test(name);
}

export function nameHasBrand(name: string, brand: string): boolean {
  const b = foldText(brand);
  return b.length > 0 && foldText(name).includes(b);
}

/** Nombre final sugerido a partir de SEPA (no toca nombres ya guardados). */
export function buildProductName(ref: SepaRef): string {
  let nombre = collapse(String(ref.nombre ?? ""));
  const marcaRaw = collapse(String(ref.marca ?? ""));
  if (isAllCaps(nombre)) nombre = sentenceCase(nombre);
  const marca = isAllCaps(marcaRaw) ? titleCase(marcaRaw) : marcaRaw;

  const parts = [nombre];
  if (marca && !nameHasBrand(nombre, marca)) parts.push(marca);
  const base = collapse(parts.filter(Boolean).join(" "));
  const pres = formatPresentation(ref.cantidad, ref.unidad);
  if (pres && !nameHasQuantity(base)) return collapse(`${base} ${pres}`);
  return base;
}
