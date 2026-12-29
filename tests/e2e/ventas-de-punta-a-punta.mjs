// Fase 7 — De punta a punta (API → base): ventas reales en 4 cajas y verificación
// cruzada de stock, movimientos, caja, medios de pago, historial y reportes.
// Además: balanza (pesables y PLU), cajas/sucursales inactivas, empleados
// desactivados y PIN único eliminado. Base: estructura REAL de producción con
// datos sintéticos (env/reset_f7.sh). Uso: BASE=http://127.0.0.1:3100 node smoke-fase7.mjs
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const BASE = process.env.BASE ?? "http://127.0.0.1:3100";
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(BASE)) throw new Error("Solo 127.0.0.1");
const PSQL = ["-h", "127.0.0.1", "-p", "54329", "-U", "postgres", "-d", "sj_test", "-At", "-q", "-F", "|", "-v", "ON_ERROR_STOP=1"];
const psql = (q) => execFileSync("psql", PSQL, { input: q + ";\n", maxBuffer: 1 << 27 }).toString().trim();
const out = [];
const rec = (id, area, name, ok, detail) => out.push({ id, area, name, status: ok ? "OK" : "FALLA", detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
const S1 = "00000000-0000-4000-8000-0000000000a1", S2 = "00000000-0000-4000-8000-0000000000a2", S3 = "00000000-0000-4000-8000-0000000000a3";
const R1 = "00000000-0000-4000-8000-0000000000b1", R2 = "00000000-0000-4000-8000-0000000000b2", R3 = "00000000-0000-4000-8000-0000000000b3";
const GAS = "00000000-0000-4000-8000-000000000101", GAL = "00000000-0000-4000-8000-000000000102", JAM = "00000000-0000-4000-8000-000000000104", YER = "00000000-0000-4000-8000-000000000108";
const r2 = (n) => Math.round(n * 100) / 100;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, { method = "GET", body, cookie } = {}) {
  const res = await fetch(BASE + path, { method, redirect: "manual", headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, setCookie: res.headers.getSetCookie?.() ?? [] };
}
async function loginFull(code, pin) {
  const r = await call("/api/employee/login", { method: "POST", body: { code, pin } });
  return { ...r, cookie: (r.setCookie.find((c) => c.startsWith("sj_pos_auth=")) ?? "").split(";")[0] };
}
const login = async (code, pin) => (await loginFull(code, pin)).cookie;
const pay = {
  efectivo: (t) => ({ method: "efectivo", total_paid: t, change: 0, breakdown: { cash: t } }),
  debito: (t) => ({ method: "debito", total_paid: t, change: 0, breakdown: { debit: t } }),
  mp: (t) => ({ method: "mp", total_paid: t, change: 0, breakdown: { mp: t } }),
  mixto: (cash, debit) => ({ method: "mixto", total_paid: r2(cash + debit), change: 0, breakdown: { cash, debit } }),
};
// Registro de lo que se ENVIÓ (la verdad contra la que se compara la base)
const sent = []; // { saleId, store, reg, total, cash, debit, mp, voided }
async function sell(c, items, payment, extra = {}) {
  const key = extra.key ?? randomUUID();
  const r = await call("/api/pos/confirm", { method: "POST", cookie: c.cookie, body: { store_id: c.store, register_id: c.reg, items, payment, idempotency_key: key, ...extra } });
  if (r.status === 200 && r.json?.saleId && !r.json?.duplicate) {
    const b = payment.breakdown ?? {};
    sent.push({ saleId: r.json.saleId, store: c.store, reg: c.reg, total: payment.total_paid - (payment.change ?? 0), cash: b.cash ?? 0, debit: b.debit ?? 0, mp: b.mp ?? 0, voided: false });
  }
  return r;
}
const today = () => psql("select (now() at time zone 'America/Argentina/Cordoba')::date");

async function main() {
  // ---------- Preparación: 4 cajas en 2 sucursales ----------
  const R4 = psql(`insert into registers(store_id, name, active) values ('${S2}', 'Caja 2', true) returning id`);
  psql(`select create_employee_with_pin('TEST Cajero SM 2','T302','447711','cashier','${S2}','${R4}')`);
  const SUP = { cookie: await login("T900", "904417") };
  const C = {
    c1: { cookie: await login("T201", "739215"), store: S1, reg: R1 },
    c2: { cookie: await login("T202", "618404"), store: S1, reg: R2 },
    c3: { cookie: await login("T301", "527793"), store: S2, reg: R3 },
    c4: { cookie: await login("T302", "447711"), store: S2, reg: R4 },
  };
  rec("P0", "preparación", "Los 4 cajeros y el supervisor ingresan", Object.values(C).every((c) => c.cookie) && Boolean(SUP.cookie), Object.keys(C).filter((k) => !C[k].cookie));
  const shifts = {};
  for (const [k, c] of Object.entries(C)) {
    const o = await call("/api/cash-shifts", { method: "POST", cookie: c.cookie, body: { action: "open", opening_cash: 10000 } });
    shifts[k] = o.json?.shift?.id;
  }
  rec("P1", "caja", "Apertura de turno con fondo de $10.000 en las 4 cajas", Object.values(shifts).every(Boolean), shifts);
  const stock0 = (pid, store) => Number(psql(`select coalesce((select stock from product_stocks where product_id='${pid}' and store_id='${store}'),0)`));

  // ---------- B) Ventas de una jornada (caja 1) ----------
  const b1 = await sell(C.c1, [{ product_id: GAS, qty: 2, unit_price: 2500 }], pay.efectivo(5000));
  const b2 = await sell(C.c1, [{ product_id: GAL, qty: 3, unit_price: 1800 }], pay.debito(5400));
  const b3 = await sell(C.c1, [{ product_id: YER, qty: 2, unit_price: 4000 }], pay.mp(4000)); // 2x1
  const b4 = await sell(C.c1, [{ product_id: GAS, qty: 1, unit_price: 2500 }, { product_id: GAL, qty: 1, unit_price: 1800 }], pay.mixto(1000, 3300));
  rec("B1", "ventas", "Venta en efectivo, débito, Mercado Pago (con 2x1) y mixta: las 4 se registran", [b1, b2, b3, b4].every((r) => r.status === 200), [b1, b2, b3, b4].map((r) => `${r.status} ${r.json?.error ?? ""}`));
  const sale3 = psql(`select total from sales where id='${b3.json?.saleId}'`);
  rec("B2", "ventas", "El 2x1 de yerba cobra 1 de 2 ($4.000)", Number(sale3) === 4000, sale3);

  const poco = psql(`insert into products(sku,name,price,active,is_weighted) values ('7790000077777','TEST poco stock',1000,true,false) returning id`);
  psql(`insert into product_stocks(product_id,store_id,stock) values ('${poco}','${S1}',2)`);
  psql(`insert into stock_movements(store_id,product_id,qty,delta,reason) values ('${S1}','${poco}',2,2,'initial_load_100')`);
  const b5 = await sell(C.c1, [{ product_id: poco, qty: 5, unit_price: 1000 }], pay.efectivo(5000));
  rec("B3", "ventas", "Vender 5 con 2 en stock: se vende, el stock queda en 0 y se registra el faltante de 3",
    b5.status === 200 && stock0(poco, S1) === 0 && Number(psql(`select coalesce(sum(qty),0) from stock_movements where sale_id='${b5.json?.saleId}' and reason='sale_stock_deficit'`)) === 3,
    `${b5.status} stock ${stock0(poco, S1)}`);

  const b6 = await sell(C.c1, [{ product_id: JAM, qty: 1, unit_price: 3780, source: "scale_barcode" }], pay.efectivo(3780));
  rec("B4", "balanza", "Venta por etiqueta de balanza (jamón PLU 101, $3.780) se registra a ese importe", b6.status === 200 && Number(psql(`select total from sales where id='${b6.json?.saleId}'`)) === 3780, `${b6.status} ${b6.json?.error ?? ""}`);

  const b7 = await sell(C.c1, [{ product_id: GAS, qty: 1, unit_price: 2500 }], pay.efectivo(2500));
  const gasAntesAnular = stock0(GAS, S1);
  const v = await call("/api/sales/void", { method: "POST", cookie: C.c1.cookie, body: { sale_id: b7.json?.saleId, supervisor_code: "T900", pin: "904417", reason: "prueba fase 7" } });
  const s7 = sent.find((s) => s.saleId === b7.json?.saleId); if (s7 && v.status === 200) s7.voided = true;
  rec("B5", "anulaciones", "Anular una venta (con supervisor): queda anulada y devuelve 1 al stock", v.status === 200 && stock0(GAS, S1) === gasAntesAnular + 1 && psql(`select status from sales where id='${b7.json?.saleId}'`) === "anulada", `${v.status} ${v.json?.error ?? ""}`);

  await sleep(2000); const soldAt = new Date(Date.now() - 1000).toISOString(); // vendida sin conexión DENTRO del turno abierto
  const b8 = await sell(C.c1, [{ product_id: GAL, qty: 1, unit_price: 1800, base_unit_price: 1800 }], pay.efectivo(1800), { offline_resync: true, offline_sold_at: soldAt, total: 1800 });
  rec("B6", "offline", "Venta hecha sin conexión que se sincroniza: se registra, cuenta en el turno y sin revisión pendiente",
    b8.status === 200 && psql(`select coalesce(offline_review,'ninguna')||'|'||case when offline_sold_at is not null then 't' else 'f' end from sales where id='${b8.json?.saleId}'`) === "ninguna|t", `${b8.status} ${b8.json?.error ?? ""}`);
  const b8bis = await call("/api/pos/confirm", { method: "POST", cookie: C.c1.cookie, body: { store_id: S1, register_id: R1, items: [{ product_id: GAL, qty: 1, unit_price: 1800, base_unit_price: 1800 }], payment: pay.efectivo(1800), idempotency_key: psql(`select payment->>'idempotency_key' from sales where id='${b8.json?.saleId}'`), offline_resync: true, offline_sold_at: soldAt, total: 1800 } });
  rec("B7", "offline", "La cola reenvía la misma venta offline: se reconoce como ya registrada (no se duplica)", b8bis.status === 200 && b8bis.json?.duplicate === true, b8bis.json);

  // ---------- Concurrencia: 4 cajas vendiendo lo mismo a la vez ----------
  const g1 = stock0(GAS, S1), g2 = stock0(GAS, S2);
  const conc = await Promise.all(Object.values(C).flatMap((c) => Array.from({ length: 5 }, () => sell(c, [{ product_id: GAS, qty: 1, unit_price: 2500 }], pay.efectivo(2500)))));
  rec("C1", "concurrencia", "20 ventas simultáneas desde 4 cajas de 2 sucursales: todas registradas",
    conc.every((r) => r.status === 200), conc.filter((r) => r.status !== 200).map((r) => `${r.status} ${r.json?.error ?? ""}`));
  rec("C2", "concurrencia", "Stock de la gaseosa: baja exactamente 10 en cada sucursal", stock0(GAS, S1) === g1 - 10 && stock0(GAS, S2) === g2 - 10, `${g1}→${stock0(GAS, S1)} / ${g2}→${stock0(GAS, S2)}`);
  const dupKey = randomUUID();
  const dups = await Promise.all(Array.from({ length: 6 }, () => sell(C.c2, [{ product_id: GAL, qty: 1, unit_price: 1800 }], pay.efectivo(1800), { key: dupKey })));
  rec("C3", "concurrencia", "Doble clic: 6 envíos simultáneos de la misma venta = 1 venta", dups.every((r) => r.status === 200) && Number(psql(`select count(*) from sales where payment->>'idempotency_key'='${dupKey}'`)) === 1, dups.map((r) => r.status));

  // ---------- D) Verificación cruzada venta por venta ----------
  const ids = sent.map((s) => `'${s.saleId}'`).join(",");
  const badTotal = psql(`select count(*) from sales s where s.id in (${ids}) and abs(s.total - (select coalesce(sum(round(quantity*unit_price,2)),0) from sale_items i where i.sale_id=s.id)) > 0.01`);
  rec("D1", "consistencia", `Total de cada venta = suma de sus líneas (${sent.length} ventas)`, badTotal === "0", `${badTotal} distintas`);
  const dbTotals = Object.fromEntries(psql(`select id||'|'||total from sales where id in (${ids})`).split("\n").map((l) => l.split("|")));
  const wrongPaid = sent.filter((s) => Math.abs(Number(dbTotals[s.saleId]) - s.total) > 0.01);
  rec("D2", "consistencia", "El importe registrado = lo cobrado en cada venta", wrongPaid.length === 0, wrongPaid.map((s) => `${s.saleId}: cobrado ${s.total} vs base ${dbTotals[s.saleId]}`));
  const sinMov = psql(`select count(*) from sale_items i where i.sale_id in (${ids}) and not exists (select 1 from stock_movements m where m.reason='sale' and m.ref_item_id=i.id)`);
  rec("D3", "consistencia", "Cada línea vendida tiene su movimiento de stock", sinMov === "0", `${sinMov} sin movimiento`);
  const desc = psql(`select count(*) from sale_items i join stock_movements m on m.ref_item_id=i.id and m.reason='sale' where i.sale_id in (${ids}) and (m.delta <> -i.quantity or i.stock_deducted is null or i.stock_deducted > i.quantity)`);
  rec("D4", "consistencia", "Movimiento = cantidad vendida y stock descontado coherente en cada línea", desc === "0", `${desc} incoherentes`);
  const descuadre = psql(`select count(*) from product_stocks ps where ps.store_id in ('${S1}','${S2}') and ps.stock <> (select coalesce(sum(coalesce(m.delta,m.qty_delta)),0) from stock_movements m where m.product_id=ps.product_id and m.store_id=ps.store_id)`);
  rec("D5", "consistencia", "En todas las filas de stock: stock = suma de movimientos", descuadre === "0", `${descuadre} filas descuadradas`);
  rec("D6", "consistencia", "Ningún stock negativo", psql("select count(*) from product_stocks where stock < 0") === "0", "");

  // ---------- E) Caja: cierre con conteo exacto ----------
  const live = sent.filter((s) => !s.voided && s.reg === R1);
  const expCash = r2(10000 + live.reduce((a, s) => a + s.cash, 0));
  const expDebit = r2(live.reduce((a, s) => a + s.debit, 0));
  const expMp = r2(live.reduce((a, s) => a + s.mp, 0));
  const cl = await call("/api/cash-shifts", { method: "POST", cookie: C.c1.cookie, body: { action: "close", shift_id: shifts.c1, counted_cash: expCash, declared_debit: expDebit, declared_mp: expMp } });
  const sh = psql(`select expected_cash||'|'||cash_diff||'|'||system_debit||'|'||system_mp||'|'||sales_count||'|'||coalesce(review_status,'ok') from cash_shifts where id='${shifts.c1}'`).split("|");
  rec("E1", "caja", `Cierre de la caja 1 con el efectivo calculado de lo cobrado ($${expCash}): diferencia 0`, cl.status === 200 && Number(sh[0]) === expCash && Number(sh[1]) === 0, { status: cl.status, error: cl.json?.error, base: sh });
  rec("E2", "caja", `Débito y Mercado Pago del turno = lo cobrado ($${expDebit} / $${expMp}); sin revisión pendiente`, Number(sh[2]) === expDebit && Number(sh[3]) === expMp && sh[5] === "ok", sh);
  rec("E3", "caja", `Cantidad de ventas del turno = ${live.length} (sin la anulada)`, Number(sh[4]) === live.length, sh[4]);
  const day = psql(`select expected_cash||'|'||expected_debit||'|'||expected_mp||'|'||risk_level from register_cash_diff('${today()}','${today()}',null) where register_id='${R1}'`).split("|");
  rec("E4", "caja", "Control diario de caja (Diferencias de caja) coincide con lo cobrado, riesgo bajo", Number(day[0]) === r2(expCash - 10000) && Number(day[1]) === expDebit && Number(day[2]) === expMp && day[3] === "bajo", day);

  // ---------- F) Historial y reportes ----------
  const hist = await call(`/api/sales/recent?register_id=${R1}`, { cookie: C.c1.cookie });
  const rows = hist.json?.sales ?? hist.json?.data ?? (Array.isArray(hist.json) ? hist.json : []);
  const mine = sent.filter((s) => s.reg === R1);
  const histOk = mine.every((s) => { const h = rows.find((x) => x.id === s.saleId); return h && Math.abs(Number(h.total) - s.total) < 0.01 && (s.voided ? h.status === "anulada" : h.status === "confirmed"); });
  rec("F1", "historial", `Historial de ventas de la caja 1: están las ${mine.length} ventas con su importe y estado (la anulada como anulada)`, hist.status === 200 && histOk, { status: hist.status, filas: rows.length });
  const rep = await call(`/api/reports/summary?from=${today()}&to=${today()}&store_id=${S1}`, { cookie: SUP.cookie });
  const expS1 = r2(sent.filter((s) => s.store === S1 && !s.voided).reduce((a, s) => a + s.total, 0));
  const ticketsS1 = sent.filter((s) => s.store === S1 && !s.voided).length;
  rec("F2", "reportes", `Resumen de ventas de Alberdi = lo cobrado ($${expS1}, ${ticketsS1} tickets)`, rep.status === 200 && Math.abs(Number(rep.json?.kpis?.totalAmount) - expS1) < 0.01 && Number(rep.json?.kpis?.tickets) === ticketsS1, rep.json?.kpis ?? rep.status);
  const cons = await call("/api/audit/stock-consistency", { cookie: SUP.cookie });
  const consRows = cons.json?.rows ?? cons.json?.data ?? [];
  rec("F3", "auditoría", "Reporte de inconsistencias de stock: sin ventas sin movimiento ni stock negativo", cons.status === 200 && !consRows.some((r) => ["venta_sin_movimiento", "stock_negativo", "anulacion_incompleta"].includes(r.kind)), { status: cons.status, filas: consRows.length });

  // ---------- G) Balanza: configurar productos existentes ----------
  const queso = psql(`insert into products(sku,name,price,active,is_weighted) values ('7790000088888','TEST Queso (kg)',9000,true,false) returning id`);
  const u1 = await call("/api/products/update-plu", { method: "POST", cookie: SUP.cookie, body: { id: queso, plu: "00202" } });
  rec("G1", "balanza", "Producto existente: asignarle el PLU 00202 lo deja pesable con PLU 202 (sin duplicarlo)", u1.status === 200 && psql(`select case when is_weighted then 't' else 'f' end||'|'||plu||'|'||(select count(*) from products where name='TEST Queso (kg)') from products where id='${queso}'`) === "t|202|1", u1.json);
  const u2 = await call("/api/products/update-plu", { method: "POST", cookie: SUP.cookie, body: { id: GAS, plu: "101" } });
  rec("G2", "balanza", "PLU repetido (101 ya es del jamón): rechazado y nombra al dueño", u2.status === 409 && /jam/i.test(u2.json?.error ?? ""), u2.json);
  const u3 = await call("/api/products/update-plu", { method: "POST", cookie: SUP.cookie, body: { id: GAS, plu: "12a" } });
  const u4 = await call("/api/products/update-plu", { method: "POST", cookie: SUP.cookie, body: { id: GAS, plu: "123456" } });
  const u5 = await call("/api/products/update-plu", { method: "POST", cookie: SUP.cookie, body: { id: GAS, plu: "5", is_weighted: false } });
  rec("G3", "balanza", "Formato inválido (letras, 6 dígitos, PLU con «no pesable»): rechazado", [u3, u4, u5].every((r) => r.status === 400), [u3, u4, u5].map((r) => r.status));
  const u6 = await call("/api/products/update-plu", { method: "POST", cookie: C.c1.cookie, body: { id: queso, plu: "303" } });
  rec("G4", "permisos", "Un cajero no puede configurar la balanza", u6.status === 403, u6.status);
  psql(`insert into product_stocks(product_id,store_id,stock) values ('${queso}','${S1}',20)`); psql(`insert into stock_movements(store_id,product_id,qty,delta,reason) values ('${S1}','${queso}',20,20,'initial_load_100')`);
  const lab = "2" + "00202" + "04500" + "07"; // PLU 202, $450,0
  const lk = await call(`/api/products/quick-load?code=${lab}`, { cookie: SUP.cookie });
  rec("G5", "balanza", "Carga rápida: escanear la etiqueta de PLU 202 muestra el queso (para actualizar su precio por kg)", lk.status === 200 && lk.json?.product?.id === queso && lk.json?.scale?.plu === "202", lk.json?.status);
  const plu = await call(`/api/products/plu-map`, { cookie: C.c2.cookie });
  const inMap = (plu.json?.items ?? plu.json?.data ?? plu.json ?? []).some?.((x) => x.plu === "202");
  rec("G6", "balanza", "La lista de PLU que guarda cada caja (para vender sin conexión) incluye el PLU nuevo", plu.status === 200 && inMap, plu.status);
  const sq = await sell(C.c2, [{ product_id: queso, qty: 1, unit_price: 450, source: "scale_barcode" }], pay.efectivo(450));
  rec("G7", "balanza", "Venta en línea por etiqueta del queso recién configurado: se registra y descuenta 1", sq.status === 200 && stock0(queso, S1) === 19, `${sq.status} ${sq.json?.error ?? ""}`);
  const sqo = await sell(C.c2, [{ product_id: queso, qty: 1, unit_price: 450, base_unit_price: 450, source: "scale_barcode" }], pay.efectivo(450), { offline_resync: true, offline_sold_at: new Date(Date.now() - 1000).toISOString(), total: 450 });
  rec("G8", "balanza", "Venta offline por etiqueta, sincronizada después: se registra", sqo.status === 200 && stock0(queso, S1) === 18, `${sqo.status} ${sqo.json?.error ?? ""}`);
  const nolab = "2" + "00303" + "01200" + "05";
  const lk2 = await call(`/api/products/quick-load?code=${nolab}`, { cookie: SUP.cookie });
  const cr = await call("/api/products/quick-load", { method: "POST", cookie: SUP.cookie, body: { action: "create", code: "PLU303", name: "TEST Salame (kg)", price: 12000, plu: "303", is_weighted: true } });
  rec("G9", "balanza", "Etiqueta con PLU sin producto: la carga rápida lo informa y crea el pesable con PLU 303", lk2.json?.status === "scale" && cr.status === 200 && psql(`select case when is_weighted then 't' else 'f' end||'|'||plu from products where sku='PLU303'`) === "t|303", { lookup: lk2.json?.status, alta: cr.status, err: cr.json?.error });
  const cr2 = await call("/api/products/quick-load", { method: "POST", cookie: SUP.cookie, body: { action: "create", code: "PLU303B", name: "TEST Otro salame", price: 100, plu: "303" } });
  rec("G10", "balanza", "Crear otro producto con el mismo PLU: rechazado, sin crear nada", cr2.status === 409 && psql("select count(*) from products where sku='PLU303B'") === "0", cr2.json);
  const asg = await call("/api/products/quick-load", { method: "POST", cookie: SUP.cookie, body: { action: "scale", product_id: GAL, plu: "404" } });
  rec("G11", "balanza", "Carga rápida: asignar un PLU a un producto existente lo deja pesable sin duplicarlo", asg.status === 200 && psql(`select case when is_weighted then 't' else 'f' end||'|'||plu from products where id='${GAL}'`) === "t|404", asg.json);
  const noW = psql(`insert into products(sku,name,price,active,is_weighted) values ('7790000099999','TEST No pesable',500,true,false) returning id`);
  const sn = await sell(C.c2, [{ product_id: noW, qty: 1, unit_price: 1, source: "scale_barcode" }], pay.efectivo(1));
  rec("G12", "balanza", "Etiqueta de balanza contra un producto NO pesable: rechazada (no se registra)", sn.status === 400 || sn.status === 422, sn.status);

  // ---------- H) Permisos: cajas, sucursales y empleados inactivos ----------
  const Rx = psql(`insert into registers(store_id, name, active) values ('${S3}', 'Caja Tacuarí', false) returning id`);
  psql(`select create_employee_with_pin('TEST Cajero Tacuarí','T401','551199','cashier','${S3}','${Rx}')`);
  const lt = await loginFull("T401", "551199");
  rec("H1", "permisos", "Cajero de una caja/sucursal desactivada: el ingreso se rechaza con el motivo", lt.status === 403 && !lt.cookie && /desactivad/i.test(lt.json?.error ?? ""), `${lt.status} ${lt.json?.error ?? ""}`);
  const cx = await call("/api/pos/confirm", { method: "POST", cookie: SUP.cookie, body: { store_id: S1, register_id: R3, items: [{ product_id: GAS, qty: 1, unit_price: 2500 }], payment: pay.efectivo(2500), idempotency_key: randomUUID() } });
  rec("H2", "permisos", "Venta del supervisor en una caja de otra sucursal: rechazada (antes la base la aceptaba)", cx.status === 403, `${cx.status} ${cx.json?.error ?? ""}`);
  psql(`select create_employee_with_pin('TEST Cajero temporal','T203','334455','cashier','${S1}','${R2}')`);
  const tmp = { cookie: await login("T203", "334455"), store: S1, reg: R2 };
  const okBefore = await call(`/api/sales/recent?register_id=${R2}`, { cookie: tmp.cookie });
  // Precalienta el caché de 30 s con una venta OK y desactiva justo después: la siguiente venta tiene que rechazarse YA.
  const warm = await sell(tmp, [{ product_id: GAS, qty: 1, unit_price: 2500 }], pay.efectivo(2500));
  psql("update employees set is_active=false where code='T203'");
  const after = await sell(tmp, [{ product_id: GAS, qty: 1, unit_price: 2500 }], pay.efectivo(2500));
  const retiroTmp = await call("/api/cash-shifts", { method: "POST", cookie: tmp.cookie, body: { action: "open", opening_cash: 1000 } });
  rec("H3", "permisos", "Empleado desactivado con la sesión abierta: la venta siguiente se rechaza en el acto (sin esperar el caché de 30 s)", okBefore.status === 200 && warm.status === 200 && after.status === 401, `${okBefore.status}/${warm.status} → ${after.status}`);
  rec("H3b", "permisos", "…y tampoco puede operar la caja (abrir turno)", retiroTmp.status === 401, retiroTmp.status);
  const lect = await call(`/api/sales/recent?register_id=${R2}`, { cookie: tmp.cookie });
  rec("H3c", "permisos", "Lecturas: a lo sumo 30 s más (solo consulta, no opera)", lect.status === 200 || lect.status === 401, lect.status);
  const reLogin = await loginFull("T203", "334455");
  rec("H4", "permisos", "Y no puede volver a ingresar", reLogin.status !== 200 && !reLogin.cookie, reLogin.status);
  psql(`update registers set active=false where id='${R4}'`);
  const rOff = await sell(C.c4, [{ product_id: GAS, qty: 1, unit_price: 2500 }], pay.efectivo(2500));
  const turnoOff = await call("/api/cash-shifts", { method: "POST", cookie: C.c4.cookie, body: { action: "movement", shift_id: shifts.c4, kind: "retiro", amount: 100, reason: "prueba", supervisor_code: "T900", supervisor_pin: "904417" } });
  rec("H5b", "permisos", "Caja desactivada: tampoco se pueden hacer movimientos de caja", turnoOff.status === 401 || turnoOff.status === 403, turnoOff.status);
  psql(`update stores set active=false where id='${S2}'`);
  const sOff = await sell(C.c3, [{ product_id: GAS, qty: 1, unit_price: 2500 }], pay.efectivo(2500));
  psql(`update stores set active=true where id='${S2}'`);
  rec("H5c", "permisos", "Sucursal desactivada: la venta siguiente de sus cajeros se rechaza en el acto", sOff.status === 401 || sOff.status === 403, sOff.status);
  psql(`update registers set active=true where id='${R4}'`);
  rec("H5", "permisos", "Caja desactivada con un cajero adentro: la venta siguiente se rechaza en el acto", rOff.status === 401 || rOff.status === 403, rOff.status);
  const pin = await call("/api/employee/verify-supervisor-pin", { method: "POST", cookie: SUP.cookie, body: { pin: "1234" } });
  rec("H6", "seguridad", "La verificación del PIN único de supervisor ya no existe", pin.status === 404 || pin.status === 405, pin.status);
}

main().then(() => {
  const ok = out.filter((r) => r.status === "OK").length;
  console.log(JSON.stringify({ suite: "fase7", ok, total: out.length, results: out }, null, 1));
  process.exit(ok === out.length ? 0 : 1);
}).catch((e) => { console.log(JSON.stringify({ suite: "fase7", error: String(e?.stack ?? e), results: out }, null, 1)); process.exit(2); });
