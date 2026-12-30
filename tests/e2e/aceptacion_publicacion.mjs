// Fase 8.1 — Pruebas de aceptación del procedimiento de publicación / reversión.
// Se corre después de cada etapa contra la app levantada en ese momento.
// ESPERA=nueva  → código 8.1 con las 5 migraciones: importes exactos.
// ESPERA=vieja  → código publicado hoy (con o sin 8c/8d/8e, SIN 8a): comportamiento de hoy.
// ESPERA=transicion → código 8.1 con 8c/8d/8e pero sin 8a todavía.
// Uso: BASE=http://127.0.0.1:3100 ESPERA=nueva DB=sj_test node tests/e2e/aceptacion_publicacion.mjs
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const BASE = process.env.BASE ?? "http://127.0.0.1:3100";
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(BASE)) throw new Error("Solo contra 127.0.0.1");
const ESPERA = process.env.ESPERA ?? "nueva";
const DB = process.env.DB ?? "sj_test";
const psql = (q) => execFileSync("psql", ["-h", "127.0.0.1", "-p", "54329", "-U", "postgres", "-d", DB, "-At", "-q", "-F", "|", "-v", "ON_ERROR_STOP=1"], { input: q + ";\n" }).toString().trim();
const S1 = "00000000-0000-4000-8000-0000000000a1", R1 = "00000000-0000-4000-8000-0000000000b1", GAS = "00000000-0000-4000-8000-000000000101";
const out = [];
const rec = (id, name, ok, detail) => out.push({ id, name, status: ok ? "OK" : "FALLA", detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
async function call(path, { method = "GET", body, cookie } = {}) {
  const once = () => fetch(BASE + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let res; try { res = await once(); } catch (e) { if (!/other side closed|ECONNRESET|socket/i.test(String(e?.cause?.message ?? e))) throw e; res = await once(); }
  const t = await res.text(); let j = null; try { j = JSON.parse(t); } catch {}
  return { status: res.status, json: j, set: res.headers.getSetCookie?.() ?? [] };
}
const login = async (c, p) => (await call("/api/employee/login", { method: "POST", body: { code: c, pin: p } })).set.find((x) => x.startsWith("sj_pos_auth="))?.split(";")[0];

// Se reutilizan entre etapas (el disparador products_code_guard no deja duplicar códigos, ni con ON CONFLICT).
const ensure = (sku, name, price) => psql(`select id from products where sku='${sku}' and active limit 1`) || psql(`insert into products(sku,name,price,active,is_weighted) values ('${sku}','${name}',${price},true,false) returning id`);
const crk = ensure("7790009096351", "ACEP Galletitas 2da 50", 1096.35);
const p32 = ensure("7790009000031", "ACEP Promo 3x2", 100);
for (const id of [crk, p32]) {
  if (psql(`select count(*) from product_stocks where product_id='${id}' and store_id='${S1}'`) === "0") {
    psql(`insert into product_stocks(product_id,store_id,stock) values ('${id}','${S1}',1000)`);
    psql(`insert into stock_movements(store_id,product_id,qty,delta,reason) values ('${S1}','${id}',1000,1000,'initial_load_100')`);
  }
}
if (psql(`select count(*) from product_offers where product_id='${crk}' and is_active`) === "0") psql(`insert into product_offers(product_id,store_id,type,value,qty_buy,qty_pay,is_active,starts_at,ends_at) values ('${crk}',null,'second_unit_pct',50,2,null,true,now()-interval '1 day',now()+interval '2 days')`);
if (psql(`select count(*) from product_offers where product_id='${p32}' and is_active`) === "0") psql(`insert into product_offers(product_id,store_id,type,value,qty_buy,qty_pay,is_active,starts_at,ends_at) values ('${p32}',null,'nxm',0,3,2,true,now()-interval '1 day',now()+interval '2 days')`);

const cash = await login("T201", "739215"), sup = await login("T900", "904417");
const TRANS0 = ESPERA === "transicion";
// En TRANSICIÓN las cajas están bloqueadas por mantenimiento: el cajero NO debe poder ingresar; el supervisor sí.
if (TRANS0) rec("A1", "Mantenimiento: el cajero no puede ingresar (caja bloqueada) y el supervisor sí", !cash && Boolean(sup), { cajero: Boolean(cash), supervisor: Boolean(sup) });
else rec("A1", "Ingreso de cajero y supervisor", Boolean(cash && sup), { cajero: Boolean(cash), supervisor: Boolean(sup) });
if (cash) await call("/api/cash-shifts", { method: "POST", cookie: cash, body: { action: "open", opening_cash: 0 } });
const sell = async (items, method, amount) => {
  const breakdown = method === "efectivo" ? { cash: amount } : method === "debito" ? { debit: amount } : { mp: amount };
  const r = await call("/api/pos/confirm", { method: "POST", cookie: cash, body: { store_id: S1, register_id: R1, items, payment: { method, total_paid: amount, change: 0, breakdown }, idempotency_key: randomUUID(), total: amount } });
  return { status: r.status, error: r.json?.error, id: r.json?.saleId, total: r.json?.saleId ? psql(`select total from sales where id='${r.json.saleId}'`) : null };
};
// En TRANSICIÓN (código nuevo, 8a todavía sin aplicar) la ventana sigue cerrada: no se cobra, solo se comprueba que todo responda.
const TRANS = ESPERA === "transicion";
const comun = TRANS ? { status: 200, total: "5000.00", id: null } : await sell([{ product_id: GAS, qty: 2, unit_price: 2500 }], "efectivo", 5000);
if (!TRANS) rec("A2", "Venta común en efectivo ($5.000)", comun.status === 200 && comun.total === "5000.00", comun);

// Importes según la versión en servicio.
const exp32 = ESPERA === "nueva" ? "200.00" : "200.01";
const expCrk = ESPERA === "nueva" ? "6029.93" : "6029.94";
if (!TRANS) {
const v32 = await sell([{ product_id: p32, qty: 3, unit_price: 100 }], "debito", Number(exp32));
rec("A3", `3x2 de $100 por débito: se cobra y registra $${exp32} (${ESPERA === "nueva" ? "exacto" : "comportamiento de la versión vieja"})`, v32.status === 200 && v32.total === exp32, v32);
const vCrk = await sell([{ product_id: crk, qty: 7, unit_price: 1096.35 }], "debito", Number(expCrk));
rec("A4", `7 galletitas con la 2da al 50% por débito: se cobra y registra $${expCrk}`, vCrk.status === 200 && vCrk.total === expCrk, vCrk);
if (ESPERA === "nueva") {
  const v11 = await sell([{ product_id: crk, qty: 11, unit_price: 1096.35 }], "mp", 9318.98);
  rec("A5", "11 galletitas por Mercado Pago: $9.318,98 exacto", v11.status === 200 && v11.total === "9318.98", v11);
}
// Anulación de la venta común.
const an = await call("/api/sales/void", { method: "POST", cookie: cash, body: { sale_id: comun.id, supervisor_code: "T900", pin: "904417", reason: "aceptación" } });
rec("A6", "Anulación con supervisor: queda anulada y devuelve el stock", an.status === 200 && psql(`select status from sales where id='${comun.id}'`) === "anulada", an.status);
}
// Reportes, historial e inicio.
const d = psql(`select (now() at time zone 'America/Argentina/Buenos_Aires')::date`);
const rep = await call(`/api/reports/summary?from=${d}&to=${d}&store_id=${S1}`, { cookie: sup });
const base = psql(`select count(*)||'|'||coalesce(sum(total),0) from sales where status='confirmed' and store_id='${S1}' and (created_at at time zone 'America/Argentina/Buenos_Aires')::date='${d}'`).split("|");
rec("A7", "Resumen de ventas del día = suma en la base", rep.status === 200 && Number(rep.json?.kpis?.tickets) === Number(base[0]) && Math.abs(Number(rep.json?.kpis?.totalAmount) - Number(base[1])) < 0.001, { api: rep.json?.kpis && { t: rep.json.kpis.tickets, $: rep.json.kpis.totalAmount }, base });
const hist = await call(`/api/sales?store_id=${S1}&from=${d}&to=${d}`, { cookie: sup });
rec("A8", "Historial de ventas responde", hist.status === 200, hist.status);
const low = await call("/api/stock/low", { method: "POST", cookie: sup, body: { store_id: S1 } });
rec("A9", "Stock bajo / mínimos responde", low.status === 200, low.status);
const home = await call("/api/home-summary", { cookie: sup });
rec("A10", "Inicio responde", home.status === 200, home.status);
const stockMal = psql(`select count(*) from product_stocks ps where ps.store_id='${S1}' and ps.stock <> (select coalesce(sum(coalesce(m.delta,m.qty_delta)),0) from stock_movements m where m.product_id=ps.product_id and m.store_id=ps.store_id)`);
rec("A11", "Stock = suma de movimientos en todas las filas", stockMal === "0", stockMal);
const sumas = psql(`select count(*) from sales s where s.store_id='${S1}' and s.total <> (select coalesce(sum(subtotal),0) from sale_items i where i.sale_id=s.id)`);
rec("A12", "Total de cada venta = suma de sus líneas (incluidas las registradas por versiones anteriores)", sumas === "0", sumas);

console.log(JSON.stringify({ suite: "aceptacion_publicacion", espera: ESPERA, ok: out.filter((r) => r.status === "OK").length, total: out.length, results: out }, null, 1));
process.exit(out.every((r) => r.status === "OK") ? 0 : 1);
