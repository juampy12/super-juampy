// Fase 8.1 — Barrido de catálogo: lib/moneyExact.ts contra PostgreSQL (numeric exacto).
// Uso: node --experimental-strip-types tests/money/barrido_catalogo.mjs <base> [--antes] [--precios precios.csv]
//   --precios: toma los precios de un archivo (una columna «price», sin nombres de productos) en vez de la tabla products.
// Compara, centavo por centavo, cada combinación de precio real × promoción × cantidad.
import { execFileSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
const here = path.dirname(fileURLToPath(import.meta.url));
const { lineSubtotalCents, percentUnitCents, toCents } = await import(pathToFileURL(path.join(here, "../../lib/moneyExact.ts")).href);
const args = process.argv.slice(2);
const DB = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--precios") ?? "sj_f8real";
const iP = args.indexOf("--precios");
const PRECIOS = iP >= 0 ? (await import("node:fs")).readFileSync(args[iP + 1], "utf8").split(/\r?\n/).slice(1).map((l) => l.trim()).filter(Boolean) : null;
if (PRECIOS && !PRECIOS.every((x) => /^\d+(\.\d{1,2})?$/.test(x))) throw new Error("precios.csv: valores inválidos");
const ANTES = process.argv.includes("--antes"); // fórmula de coma flotante de la fase 8 (para comparar)
const rm = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const antes = (k, param, q, price) => { const P = Number(price), Q = Number(q), v = Number(param);
  if (k === "second") { const g = Math.floor(Q / 2), rem = Q - g * 2; return rm((g * (2 - v / 100) + rem) * P); }
  if (k === "nxm") { const qb = Math.floor(v / 10), qp = v % 10, g = Math.floor(Q / qb), rem = Q - g * qb; return rm((g * qp + rem) * P); }
  if (k === "percent") return rm(Math.max(0, P * (1 - v / 100)));
  return rm(Q * P); };
const sql = `
WITH precios AS (${PRECIOS ? `SELECT unnest(ARRAY[${PRECIOS.join(",")}]::numeric[]) AS price` : "SELECT DISTINCT price FROM products WHERE active AND price > 0"}),
segunda AS (SELECT 'second'::text k, pct::numeric param, q::numeric qty, p.price,
   round((floor(q/2.0)*(2 - pct/100.0) + (q - floor(q/2.0)*2)) * p.price, 2) r
   FROM precios p, unnest(array[10,12.5,15,20,25,30,33,40,50,60,70,75,80]::numeric[]) pct, generate_series(1,12) q),
nxm AS (SELECT 'nxm'::text, (qb*10+qp)::numeric, q::numeric, p.price,
   round((floor(q::numeric/qb)*qp + (q - floor(q::numeric/qb)*qb)) * p.price, 2)
   FROM precios p, (VALUES (2,1),(3,2),(4,3),(6,5)) g(qb,qp), generate_series(1,12) q),
porc AS (SELECT 'percent'::text, pct, 1::numeric, p.price, round(p.price * (1 - (pct / 100.0)), 2)
   FROM precios p, unnest(array[5,7,10,12.5,15,20,25,30,33,40,50,70,100]::numeric[]) pct),
plano AS (SELECT 'plain'::text, 0::numeric, q, p.price, round(q * p.price, 2)
   FROM precios p, unnest(array[1,2,3,7,11,0.001,0.125,0.255,0.333,0.5,1.234,2.5,9.999]::numeric[]) q)
SELECT * FROM segunda UNION ALL SELECT * FROM nxm UNION ALL SELECT * FROM porc UNION ALL SELECT * FROM plano`;
const out = execFileSync("psql", ["-h", "127.0.0.1", "-p", "54329", "-U", "postgres", "-d", DB, "-At", "-F", "|", "-c", sql], { maxBuffer: 1 << 30 }).toString();
let n = 0, bad = 0; const ej = []; const porTipo = {};
for (const line of out.split("\n")) {
  if (!line) continue;
  const [k, param, qty, price, r] = line.split("|");
  const pc = toCents(price);
  let lib;
  if (k === "second") lib = lineSubtotalCents(pc, qty, { type: "second_unit_pct", pct: Number(param) });
  else if (k === "nxm") lib = lineSubtotalCents(pc, qty, { type: "nxm", qtyBuy: Math.floor(Number(param) / 10), qtyPay: Number(param) % 10 });
  else if (k === "percent") lib = percentUnitCents(pc, Number(param));
  else lib = lineSubtotalCents(pc, qty);
  if (ANTES) lib = toCents(antes(k, param, qty, price));
  const sqlC = toCents(r);
  n++; porTipo[k] = (porTipo[k] ?? 0) + 1;
  if (lib !== sqlC) { bad++; if (ej.length < 10) ej.push({ k, param, qty, price, sql: r, lib: Number(lib) / 100 }); }
}
console.log(JSON.stringify({ origen_precios: PRECIOS ? `archivo (${PRECIOS.length} precios)` : `tabla products de ${DB}`, metodo: ANTES ? "fase 8 (coma flotante)" : "fase 8.1 (centavos exactos)", base: DB, combinaciones: n, porTipo, diferencias: bad, ejemplos: ej }, null, 1));
process.exit(bad === 0 && n > 0 ? 0 : 1);
