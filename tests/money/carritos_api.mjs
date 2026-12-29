// Fase 8.1 — Carritos aleatorios reproducibles a través de la API real (API → pos_confirm_sale → base).
// Uso: BASE=http://127.0.0.1:3100 N=300 SEED=12345 WORKERS=4 node tests/money/carritos_api.mjs
// Requiere la base de prueba con datos sintéticos (tests/e2e/reset_f7.sh) y la app levantada.
// El importe esperado se calcula acá con aritmética racional propia (independiente de lib/moneyExact.ts).
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const BASE = process.env.BASE ?? "http://127.0.0.1:3100";
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(BASE)) throw new Error("Solo contra 127.0.0.1");
const N = Number(process.env.N ?? 300);
const SEED = Number(process.env.SEED ?? 12345);
const WORKERS = Number(process.env.WORKERS ?? 4);
const DB = process.env.DB ?? "sj_test";
const psql = (q) => execFileSync("psql", ["-h", "127.0.0.1", "-p", "54329", "-U", "postgres", "-d", DB, "-At", "-q", "-F", "|", "-v", "ON_ERROR_STOP=1"], { input: q + ";\n", maxBuffer: 1 << 28 }).toString().trim();

// ---------- aritmética racional independiente (strings → BigInt) ----------
const dec = (s) => { const [i, f = ""] = String(s).split("."); const scale = f.length; return { n: BigInt(i + f), d: 10n ** BigInt(scale) }; };
const mul = (a, b) => ({ n: a.n * b.n, d: a.d * b.d });
const add = (a, b) => ({ n: a.n * b.d + b.n * a.d, d: a.d * b.d });
const sub = (a, b) => ({ n: a.n * b.d - b.n * a.d, d: a.d * b.d });
const int = (k) => ({ n: BigInt(k), d: 1n });
const toCentsHalfUp = (a) => { const num = a.n * 100n, den = a.d; return (2n * num + den) / (2n * den); }; // a ≥ 0
const fmt = (c) => (Number(c) / 100).toFixed(2);
function expectedLineCents(p, qtyStr) {
  const price = dec(p.price), q = dec(qtyStr);
  const qInt = Number(qtyStr);
  if (p.offer?.type === "nxm") {
    const g = Math.floor(qInt / p.offer.qb), rem = qInt - g * p.offer.qb;
    return toCentsHalfUp(mul(int(g * p.offer.qp + rem), price));
  }
  if (p.offer?.type === "second") {
    const g = Math.floor(qInt / 2), rem = qInt - g * 2;
    const billed = add(mul(int(g), sub(int(2), mul(dec(p.offer.v), { n: 1n, d: 100n }))), int(rem));
    return toCentsHalfUp(mul(billed, price));
  }
  if (p.offer?.type === "percent") {
    const unit = toCentsHalfUp(mul(price, sub(int(1), mul(dec(p.offer.v), { n: 1n, d: 100n }))));
    return toCentsHalfUp(mul({ n: unit, d: 100n }, q));
  }
  if (p.offer?.type === "fixed") return toCentsHalfUp(mul(dec(p.offer.v), q));
  return toCentsHalfUp(mul(price, q));
}

let seed = SEED; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];

async function call(path, { method = "GET", body, cookie } = {}) {
  // Un solo reintento si el servidor cerró una conexión ociosa (keep-alive de 5 s) que fetch quiso reusar.
  // Es seguro: cada venta lleva su clave de idempotencia, así que un reenvío no duplica.
  const once = () => fetch(BASE + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let res;
  try { res = await once(); } catch (e) { if (!/other side closed|ECONNRESET|socket/i.test(String(e?.cause?.message ?? e))) throw e; res = await once(); }
  const t = await res.text(); let j = null; try { j = JSON.parse(t); } catch {}
  return { status: res.status, json: j, set: res.headers.getSetCookie?.() ?? [] };
}
const login = async (code, pin) => (await call("/api/employee/login", { method: "POST", body: { code, pin } })).set.find((c) => c.startsWith("sj_pos_auth="))?.split(";")[0];

// ---------- preparación: cajas y productos sintéticos ----------
const S1 = "00000000-0000-4000-8000-0000000000a1", S2 = "00000000-0000-4000-8000-0000000000a2";
const R1 = "00000000-0000-4000-8000-0000000000b1", R2 = "00000000-0000-4000-8000-0000000000b2", R3 = "00000000-0000-4000-8000-0000000000b3";
const R4 = psql(`insert into registers(store_id,name,active) values ('${S2}','Caja 2 carritos',true) returning id`);
psql(`select create_employee_with_pin('TEST Carritos 4','T399','551188','cashier','${S2}','${R4}')`);
const cajas = [
  { code: "T201", pin: "739215", store: S1, reg: R1 }, { code: "T202", pin: "618404", store: S1, reg: R2 },
  { code: "T301", pin: "527793", store: S2, reg: R3 }, { code: "T399", pin: "551188", store: S2, reg: R4 },
];
for (const c of cajas) { c.cookie = await login(c.code, c.pin); await call("/api/cash-shifts", { method: "POST", cookie: c.cookie, body: { action: "open", opening_cash: 0 } }); }
const sup = await login("T900", "904417");

const kinds = ["none", "nxm32", "nxm21", "percent", "second", "fixed", "free", "second", "none_odd"];
const prods = [];
for (let i = 0; i < 54; i++) {
  const cents = 500 + Math.floor(rnd() * 999_500); // $5,00 a $10.000,00 con centavos cualesquiera
  const price = (cents / 100).toFixed(2);
  const kind = kinds[i % kinds.length];
  const id = psql(`insert into products(sku,name,price,active,is_weighted) values ('7781${String(SEED % 1000).padStart(3, "0")}${String(i).padStart(6, "0")}','CARRITO ${i}',${price},true,false) returning id`);
  for (const st of [S1, S2]) {
    psql(`insert into product_stocks(product_id,store_id,stock) values ('${id}','${st}',1000000)`);
    psql(`insert into stock_movements(store_id,product_id,qty,delta,reason) values ('${st}','${id}',1000000,1000000,'initial_load_100')`);
  }
  let offer = null;
  const ins = (type, value, qb, qp) => psql(`insert into product_offers(product_id,store_id,type,value,qty_buy,qty_pay,is_active,starts_at,ends_at) values ('${id}',null,'${type}',${value},${qb},${qp},true,now()-interval '1 day',now()+interval '1 day')`);
  if (kind === "nxm32") { ins("nxm", 0, 3, 2); offer = { type: "nxm", qb: 3, qp: 2 }; }
  if (kind === "nxm21") { ins("nxm", 0, 2, 1); offer = { type: "nxm", qb: 2, qp: 1 }; }
  if (kind === "percent") { const v = pick(["7", "15", "33", "12.5", "20"]); ins("percent", v, "null", "null"); offer = { type: "percent", v }; }
  if (kind === "second") { const v = pick(["50", "70", "25", "10", "33", "12.5"]); ins("second_unit_pct", v, 2, "null"); /* como /api/offers: qty_buy = 2 */ offer = { type: "second", v }; }
  if (kind === "fixed") { const v = (Math.floor(cents * 0.77) / 100).toFixed(2); ins("fixed_price", v, "null", "null"); offer = { type: "fixed", v }; }
  if (kind === "free") { ins("percent", 100, "null", "null"); offer = { type: "percent", v: "100" }; }
  prods.push({ id, price, offer, kind, weighted: false });
}
// pesables (carga manual en gramos) y uno con etiqueta de balanza
for (let i = 0; i < 4; i++) {
  const price = ((1000 + Math.floor(rnd() * 2_000_000)) / 100).toFixed(2);
  const id = psql(`insert into products(sku,name,price,active,is_weighted) values ('7782${String(SEED % 1000).padStart(3, "0")}${String(i).padStart(6, "0")}','CARRITO KG ${i}',${price},true,true) returning id`);
  for (const st of [S1, S2]) { psql(`insert into product_stocks(product_id,store_id,stock) values ('${id}','${st}',1000000)`); psql(`insert into stock_movements(store_id,product_id,qty,delta,reason) values ('${st}','${id}',1000000,1000000,'initial_load_100')`); }
  prods.push({ id, price, offer: null, kind: "kg", weighted: true });
}
const kgProds = prods.filter((p) => p.weighted);

// ---------- generación determinista de los N carritos ----------
const carts = [];
for (let n = 0; n < N; n++) {
  const lines = 1 + Math.floor(rnd() * 5);
  const cart = new Map();
  for (let k = 0; k < lines; k++) {
    const p = pick(prods);
    if (p.weighted) { const g = 1 + Math.floor(rnd() * 3500); cart.set(p, (cart.get(p) ?? 0) + g); } // gramos enteros
    else cart.set(p, (cart.get(p) ?? 0) + 1 + Math.floor(rnd() * 11));
  }
  const scale = rnd() < 0.15 ? { p: pick(kgProds), price: (Math.floor(100 + rnd() * 99_999) / 10).toFixed(1) } : null;
  const mode = Math.floor(rnd() * 5);
  const voidIt = rnd() < 0.05;
  carts.push({ n, cart, scale, mode, voidIt, caja: cajas[n % cajas.length] });
}

const registro = [];
const out = { ok: 0, rechazos: [], difLinea: [], difCabecera: [], difPago: [], anuladas: 0, anulacionFallida: [] };
async function run(c) {
  const qtyStr = (p, q) => (p.weighted ? (q / 1000).toFixed(3) : String(q));
  const items = [...c.cart].map(([p, q]) => ({ product_id: p.id, qty: Number(qtyStr(p, q)), unit_price: Number(p.price) }));
  const lineCents = [...c.cart].map(([p, q]) => expectedLineCents(p, qtyStr(p, q)));
  let expectedC = lineCents.reduce((a, b) => a + b, 0n);
  if (c.scale) { items.push({ product_id: c.scale.p.id, qty: 1, unit_price: Number(c.scale.price), source: "scale_barcode" }); expectedC += toCentsHalfUp(dec(c.scale.price)); }
  const expected = fmt(expectedC), E = Number(expected);
  let payment;
  if (c.mode === 0) payment = { method: "efectivo", total_paid: E, change: 0, breakdown: { cash: E } };
  if (c.mode === 1) { const paid = Math.ceil(E / 1000) * 1000 + 1000; payment = { method: "efectivo", total_paid: paid, change: Number(fmt(BigInt(paid * 100) - expectedC)), breakdown: { cash: paid } }; }
  if (c.mode === 2) payment = { method: "debito", total_paid: E, change: 0, breakdown: { debit: E } };
  if (c.mode === 3) payment = { method: "mp", total_paid: E, change: 0, breakdown: { mp: E } };
  if (c.mode === 4) { const cashC = expectedC / 2n; payment = { method: "mixto", total_paid: E, change: 0, breakdown: { cash: Number(fmt(cashC)), debit: Number(fmt(expectedC - cashC)) } }; }
  const r = await call("/api/pos/confirm", { method: "POST", cookie: c.caja.cookie, body: { store_id: c.caja.store, register_id: c.caja.reg, items, payment, idempotency_key: randomUUID(), total: E } });
  if (r.status !== 200) { out.rechazos.push({ n: c.n, status: r.status, error: r.json?.error, expected, cart: [...c.cart].map(([p, q]) => `${p.kind}:${p.price}x${qtyStr(p, q)}`) }); return; }
  const sid = r.json.saleId;
  // Se guarda lo esperado; la comparación contra la base se hace al final en una sola consulta.
  registro.push({ n: c.n, sid, expected, lines: [...c.cart].map(([p], i) => ({ pid: p.id, kind: p.kind, price: p.price, q: qtyStr(p, c.cart.get(p)), esperado: fmt(lineCents[i]) })) });
  if (c.voidIt) {
    const v = await call("/api/sales/void", { method: "POST", cookie: c.caja.cookie, body: { sale_id: sid, supervisor_code: "T900", pin: "904417", reason: "carritos 8.1" } });
    if (v.status === 200) out.anuladas++; else out.anulacionFallida.push({ n: c.n, status: v.status, error: v.json?.error });
  }
  out.ok++;
}
const queue = [...carts];
await Promise.all(Array.from({ length: WORKERS }, async () => { while (queue.length) await run(queue.shift()); }));

// ---------- comparación venta por venta (una sola consulta) ----------
const filas = psql(`select s.id, s.total, coalesce((select sum(subtotal) from sale_items i where i.sale_id=s.id),0),
  coalesce((payment->'breakdown'->>'cash')::numeric,0)+coalesce((payment->'breakdown'->>'debit')::numeric,0)+coalesce((payment->'breakdown'->>'mp')::numeric,0)-coalesce((payment->>'change')::numeric,0),
  coalesce((select string_agg(i.product_id||'='||i.subtotal, ',') from sale_items i where i.sale_id=s.id and coalesce(i.source,'')<>'scale_barcode'),'')
  from sales s where s.store_id in ('${S1}','${S2}')`).split("\n").filter(Boolean);
const porId = new Map(filas.map((l) => { const [id, total, suma, pagado, lineas] = l.split("|"); return [id, { total, suma, pagado, lineas: new Map(lineas ? lineas.split(",").map((x) => x.split("=")) : []) }]; }));
for (const reg of registro) {
  const f = porId.get(reg.sid);
  if (!f) { out.difCabecera.push({ n: reg.n, falta_en_base: reg.sid }); continue; }
  if (f.total !== reg.expected) out.difCabecera.push({ n: reg.n, base: f.total, esperado: reg.expected });
  if (f.suma !== f.total) out.difCabecera.push({ n: reg.n, cabecera: f.total, suma_lineas: f.suma });
  if (Number(f.pagado).toFixed(2) !== f.total) out.difPago.push({ n: reg.n, pagado_neto: f.pagado, total: f.total });
  for (const l of reg.lines) if (f.lineas.get(l.pid) !== l.esperado) out.difLinea.push({ n: reg.n, kind: l.kind, price: l.price, q: l.q, base: f.lineas.get(l.pid), esperado: l.esperado });
}

// ---------- controles globales ----------
const stockMal = psql(`select count(*) from product_stocks ps where ps.store_id in ('${S1}','${S2}') and ps.stock <> (select coalesce(sum(coalesce(m.delta,m.qty_delta)),0) from stock_movements m where m.product_id=ps.product_id and m.store_id=ps.store_id)`);
const negativos = psql(`select count(*) from product_stocks where stock < 0`);
const anulMal = psql(`select count(*) from sales s where s.status='anulada' and exists (select 1 from sale_items i where i.sale_id=s.id and coalesce(i.stock_deducted,0) > 0 and not exists (select 1 from stock_movements m where m.ref_item_id=i.id and m.reason<>'sale'))`);
const d = psql(`select (now() at time zone 'America/Argentina/Buenos_Aires')::date`);
const rep = { tickets: 0, total: 0 };
for (const st of [S1, S2]) { const r = await call(`/api/reports/summary?from=${d}&to=${d}&store_id=${st}`, { cookie: sup }); rep.tickets += Number(r.json?.kpis?.tickets ?? NaN); rep.total = Number((rep.total + Number(r.json?.kpis?.totalAmount ?? NaN)).toFixed(2)); }
const base = psql(`select count(*)||'|'||coalesce(sum(total),0) from sales where status='confirmed' and store_id in ('${S1}','${S2}')`).split("|");
// Cierres de caja: el control diario de cada caja tiene que dar exactamente lo cobrado.
const cajaMal = [];
for (const c of cajas) {
  const esperado = psql(`select coalesce(sum(coalesce((payment->'breakdown'->>'cash')::numeric,0)-coalesce((payment->>'change')::numeric,0)),0)||'|'||coalesce(sum(coalesce((payment->'breakdown'->>'debit')::numeric,0)),0)||'|'||coalesce(sum(coalesce((payment->'breakdown'->>'mp')::numeric,0)),0) from sales where status='confirmed' and register_id='${c.reg}'`).split("|").map(Number);
  const ctl = psql(`select coalesce(expected_cash,0)||'|'||coalesce(expected_debit,0)||'|'||coalesce(expected_mp,0) from register_cash_diff('${d}','${d}',null) where register_id='${c.reg}'`).split("|").map(Number);
  if (esperado.some((v, i) => Math.abs(v - (ctl[i] ?? NaN)) > 0.0001)) cajaMal.push({ caja: c.code, cobrado: esperado, control: ctl });
}
const result = {
  N, SEED, WORKERS, registradas: out.ok, rechazos: out.rechazos.length, difLinea: out.difLinea.length, difCabecera: out.difCabecera.length, difPago: out.difPago.length,
  anuladas: out.anuladas, anulacionFallida: out.anulacionFallida.length, filasStockDescuadradas: Number(stockMal), stockNegativo: Number(negativos), anulacionesSinDevolucion: Number(anulMal),
  cajasConDiferencia: cajaMal.length, cajasDetalle: cajaMal,
  reporte_vs_base: { reporte: rep, base: { tickets: Number(base[0]), total: Number(base[1]) }, coincide: rep.tickets === Number(base[0]) && Math.abs(rep.total - Number(base[1])) < 0.001 },
  ejemplos: { rechazos: out.rechazos.slice(0, 5), difLinea: out.difLinea.slice(0, 5), difCabecera: out.difCabecera.slice(0, 3), difPago: out.difPago.slice(0, 3), anulacionFallida: out.anulacionFallida.slice(0, 3) },
};
console.log(JSON.stringify(result, null, 1));
const okAll = result.rechazos === 0 && result.difLinea === 0 && result.difCabecera === 0 && result.difPago === 0 && result.anulacionFallida === 0 && result.filasStockDescuadradas === 0 && result.stockNegativo === 0 && result.anulacionesSinDevolucion === 0 && result.reporte_vs_base.coincide && result.cajasConDiferencia === 0;
process.exit(okAll ? 0 : 1);
