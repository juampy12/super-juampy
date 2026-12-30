// Fase 8.1 — Actualización REAL de la PWA entre dos builds con ventas offline pendientes.
//
// Build A = versión publicada hoy (service worker pos-pages-v4), en A_DIR.
// Build B = fase 8.1 (service worker pos-pages-v5), en B_DIR.
// Ambas se sirven, una después de la otra, en el MISMO origen (127.0.0.1:3100),
// como pasa en producción. La base de prueba arranca con la estructura de hoy y
// se migra en el orden del procedimiento (8c, 8d, 8e → código → 8a).
//
// Uso: A_DIR=... B_DIR=... TEST_ENV=... RESET=... SQL_DIR=... node tests/e2e/pwa_actualizacion.cjs
const { chromium } = require("playwright");
const { execFileSync, spawn } = require("node:child_process");
const fs = require("node:fs");

const BASE = "http://127.0.0.1:3100";
const A_DIR = process.env.A_DIR || "/home/claude/juampy12/super-juampy";
const B_DIR = process.env.B_DIR || "/home/claude/f8/repo";
const TEST_ENV = process.env.TEST_ENV || "/home/claude/sj-testenv/test.env";
const RESET = process.env.RESET || "/home/claude/sj-work/env/reset_f7.sh";
const SQL_DIR = process.env.SQL_DIR || `${B_DIR}/sql`;
const SHOTS = process.env.SHOTS || "/tmp/pwa81";
// SIMULTANEO=1: sin bloquear la sincronización. Al volver internet la caja (todavía con el código viejo)
// empieza a mandar las ventas y, RECARGA_MS milisegundos después, se actualiza el service worker y se
// recarga la página con el código nuevo, con ventas posiblemente en vuelo.
const SIMULTANEO = process.env.SIMULTANEO === "1";
const RECARGA_MS = Number(process.env.RECARGA_MS ?? 0);
// LATENCIA_MS: conexión lenta real (cada pedido tarda ese tiempo), para que la recarga ocurra con ventas EN VUELO.
const LATENCIA_MS = Number(process.env.LATENCIA_MS ?? 0);
fs.mkdirSync(SHOTS, { recursive: true });
const S1 = "00000000-0000-4000-8000-0000000000a1";

const psql = (q) => execFileSync("psql", ["-h", "127.0.0.1", "-p", "54329", "-U", "postgres", "-d", "sj_test", "-At", "-q", "-F", "|", "-v", "ON_ERROR_STOP=1"], { input: q + ";\n" }).toString().trim();
const psqlFile = (f) => execFileSync("psql", ["-h", "127.0.0.1", "-p", "54329", "-U", "postgres", "-d", "sj_test", "-q", "-v", "ON_ERROR_STOP=1", "-f", f]).toString();
const out = [];
const rec = (id, name, ok, detail) => out.push({ id, name, status: ok ? "OK" : "FALLA", detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server = null;
async function startServer(dir) {
  server = spawn("bash", ["-c", `. ${TEST_ENV} && exec pnpm exec next start -p 3100 -H 127.0.0.1`], { cwd: dir, detached: true, stdio: "ignore" });
  for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + "/pos-login"); if (r.status === 200) return; } catch {} await sleep(500); }
  throw new Error("el servidor no arrancó: " + dir);
}
async function stopServer() {
  if (server) { try { process.kill(-server.pid, "SIGTERM"); } catch {} server = null; }
  for (let i = 0; i < 40; i++) { try { await fetch(BASE + "/pos-login"); } catch { return; } await sleep(250); }
}

const CRK = "7790001096351"; // galletitas $1.096,35 con la 2da al 50% (caso real D1)
const P32 = "7790001000031"; // $100 con 3x2
const FID = "7790001000017"; // fideos $1.500, sin promoción

async function login(code, pin) {
  const r = await fetch(BASE + "/api/employee/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, pin }) });
  const json = await r.json();
  return { token: (r.headers.getSetCookie() || []).find((c) => c.startsWith("sj_pos_auth=")).split(";")[0].split("=")[1], emp: json.employee };
}
const searchBox = (p) => p.getByPlaceholder(/Escaneá o escribí/);
const rows = (p) => p.locator(".sj-pos-table tbody tr");
const scan = async (p, code) => { await p.keyboard.type(code, { delay: 10 }); await p.keyboard.press("Enter"); };
const readQueue = (p) => p.evaluate(() => { try { return JSON.parse(localStorage.getItem("pos_offline_queue_v1") || "[]"); } catch { return null; } });
const readFailed = (p) => p.evaluate(() => { try { return JSON.parse(localStorage.getItem("failed_sales_queue_v1") || "[]"); } catch { return null; } });
async function waitRows(p, n, ms = 6000) { const t = Date.now(); while (Date.now() - t < ms) { if ((await rows(p).count()) >= n) break; await p.waitForTimeout(50); } await p.waitForTimeout(300); return rows(p).count(); }

async function addProduct(p, code, qty) {
  const before = await rows(p).count();
  await searchBox(p).click();
  await scan(p, code);
  const add = p.locator(".sj-pos-results").getByRole("button", { name: "Agregar" }).first();
  if (await add.isVisible({ timeout: 2500 }).catch(() => false)) await add.click();
  await waitRows(p, before + 1);
  if (qty > 1) {
    const input = p.locator(".pos-qty-input").last();
    await input.fill(String(qty));
    await input.press("Enter");
    await p.waitForTimeout(300);
  }
}
async function charge(p, method, cash) {
  await p.getByRole("radio", { name: method }).click();
  if (cash != null) await p.locator(".sj-pos-cobro input[placeholder='0']").first().fill(String(cash));
  await p.getByRole("button", { name: /^Cobrar/ }).click();
  await p.getByText("Confirmar venta", { exact: true }).waitFor({ timeout: 5000 });
  await p.keyboard.press("Enter");
  await p.waitForTimeout(1500);
}
const summarize = (q) => (q || []).map((s) => ({ id: s.id, key: s.payload?.idempotency_key, total: s.payload?.total, payment: s.payload?.payment, items: (s.payload?.items || []).map((i) => ({ product_id: i.product_id, qty: i.qty ?? i.quantity, base: i.base_unit_price, unit: i.unit_price })), sold_at: s.payload?.offline_sold_at, attempts: s.attempts }));

(async () => {
  try { execFileSync("pkill", ["-f", "next start -p 3100"]); } catch {}
  await sleep(1500);
  execFileSync("bash", [RESET], { env: { ...process.env, TPL: process.env.TPL_HOY || "sj_tpl7" }, stdio: "ignore" }); // estructura de producción HOY
  const mk = (sku, name, price) => psql(`insert into products(sku,name,price,active,is_weighted) values ('${sku}','${name}',${price},true,false) on conflict (sku) do update set price=excluded.price returning id`);
  const crk = mk(CRK, "PWA Galletitas 2da al 50", 1096.35), p32 = mk(P32, "PWA Promo 3x2", 100), fid = mk(FID, "PWA Fideos 500 g", 1500);
  for (const id of [crk, p32, fid]) { psql(`insert into product_stocks(product_id,store_id,stock) values ('${id}','${S1}',100) on conflict (product_id,store_id) do update set stock=100`); psql(`insert into stock_movements(store_id,product_id,qty,delta,reason) values ('${S1}','${id}',100,100,'initial_load_100')`); }
  // Igual que la pantalla de Ofertas (/api/offers): la 2da unidad se guarda con qty_buy = 2.
  psql(`insert into product_offers(product_id,store_id,type,value,qty_buy,qty_pay,is_active,starts_at,ends_at) values ('${crk}',null,'second_unit_pct',50,2,null,true,now()-interval '1 day',now()+interval '2 days')`);
  psql(`insert into product_offers(product_id,store_id,type,value,qty_buy,qty_pay,is_active,starts_at,ends_at) values ('${p32}',null,'nxm',0,3,2,true,now()-interval '1 day',now()+interval '2 days')`);

  // ── 1) Caja con la versión de HOY (build A) ────────────────────────────────
  await startServer(A_DIR);
  const caj = await login("T201", "739215");
  await fetch(BASE + "/api/cash-shifts", { method: "POST", headers: { "content-type": "application/json", cookie: `sj_pos_auth=${caj.token}` }, body: JSON.stringify({ action: "open", opening_cash: 0 }) });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 700 }, serviceWorkers: "allow" });
  await ctx.addCookies([{ name: "sj_pos_auth", value: caj.token, domain: "127.0.0.1", path: "/", httpOnly: true }]);
  await ctx.addInitScript((empJson) => { try { localStorage.setItem("sj_pos_employee", empJson); localStorage.setItem("pos_role", JSON.parse(empJson).role || ""); } catch {} }, JSON.stringify(caj.emp));
  const p = await ctx.newPage();
  const errors = []; p.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
  const confirmLog = [];
  const esConfirm = (r) => r.url().includes("/api/pos/confirm") && r.method() === "POST";
  p.on("request", (r) => { if (esConfirm(r)) confirmLog.push({ t: "req" }); });
  p.on("requestfinished", (r) => { if (esConfirm(r)) confirmLog.push({ t: "fin" }); });
  p.on("requestfailed", (r) => { if (esConfirm(r)) confirmLog.push({ t: "fin", fallo: r.failure()?.errorText }); });
  await p.goto(BASE + "/ventas", { waitUntil: "networkidle" });
  await p.evaluate(async () => { await navigator.serviceWorker.ready; });
  await p.reload({ waitUntil: "networkidle" });
  await p.waitForTimeout(4000); // descarga del catálogo para trabajar sin conexión
  const cachesA = await p.evaluate(async () => (await caches.keys()).sort());
  const swA = await p.evaluate(async () => (await (await fetch("/sw.js", { cache: "no-store" })).text()).match(/pos-pages-v\w+/)?.[0]);
  rec("P1", "La caja arranca con la versión publicada hoy (service worker pos-pages-v4)", swA === "pos-pages-v4" && cachesA.includes("pos-pages-v4"), { swA, cachesA });

  // ── 2) Se corta internet y se cobra con la versión vieja ───────────────────
  await ctx.setOffline(true);
  await p.evaluate(() => window.dispatchEvent(new Event("offline")));
  await p.waitForTimeout(500);
  await addProduct(p, CRK, 7);
  const totalVistoCrk = (await p.locator(".sj-pos-cobro").innerText()).replace(/\s+/g, " ");
  await p.screenshot({ path: `${SHOTS}/01-version-vieja-galletitas-x7.png` });
  await charge(p, "Débito", null); // la versión vieja completa el débito con SU total
  await addProduct(p, P32, 3);
  await charge(p, "Efectivo", 500);
  await addProduct(p, FID, 2);
  await charge(p, "Efectivo", 3000);
  const qA = summarize(await readQueue(p));
  rec("P2", "Sin conexión, la versión vieja deja 3 ventas en la cola de la caja", qA.length === 3, { cola: qA.map((s) => ({ total: s.total, metodo: s.payment?.method, pagado: s.payment?.total_paid })) , pantalla: totalVistoCrk.slice(0, 160) });
  const crkSale = qA.find((s) => s.items.some((i) => i.product_id === crk));
  const viejoCrk = Number(crkSale?.total);
  rec("P3", `La versión vieja cobró las 7 galletitas en $${viejoCrk} por débito: difiere del importe exacto ($6.029,93) en el centavo histórico`,
    crkSale && viejoCrk !== 6029.93 && Math.abs(viejoCrk - 6029.93) < 0.015 && Number(crkSale.payment?.breakdown?.debit ?? crkSale.payment?.total_paid) === viejoCrk, crkSale && { total: crkSale.total, pago: crkSale.payment });

  // ── 3) Publicación (con la caja todavía sin internet) ──────────────────────
  await stopServer();
  for (const m of ["fase8c_fecha_comercial", "fase8c_reportes", "fase8d_catalogo", "fase8e_minimos"]) psqlFile(`${SQL_DIR}/2026-12-29_${m}.sql`);
  await startServer(B_DIR);
  psqlFile(`${SQL_DIR}/2026-12-29_fase8a_importes.sql`);
  psql("NOTIFY pgrst, 'reload schema'");
  await sleep(1500);

  // ── 4) Vuelve internet: se actualiza la PWA con el envío de ventas demorado ─
  if (!SIMULTANEO) await ctx.route("**/api/pos/confirm**", (r) => r.abort());
  await ctx.setOffline(false);
  if (SIMULTANEO && LATENCIA_MS > 0) {
    const cdp = await ctx.newCDPSession(p);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: LATENCIA_MS, downloadThroughput: -1, uploadThroughput: -1 });
  }
  if (SIMULTANEO) {
    await p.evaluate(() => window.dispatchEvent(new Event("online"))); // la caja vieja empieza a sincronizar YA
    await p.waitForTimeout(RECARGA_MS);
  }
  let swChanged, enVuelo = null;
  if (!SIMULTANEO) {
    swChanged = await p.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      const changed = new Promise((res) => { navigator.serviceWorker.addEventListener("controllerchange", () => res(true), { once: true }); setTimeout(() => res(false), 10000); });
      await reg.update();
      return changed;
    });
    await p.reload({ waitUntil: "networkidle" }); // la caja carga el código nuevo
    await p.waitForTimeout(2500);
  } else {
    // Recarga en el instante elegido, con la actualización del service worker lanzada y SIN esperar:
    // se registra cuántos envíos de ventas estaban todavía en vuelo en ese momento.
    enVuelo = { iniciados: confirmLog.filter((x) => x.t === "req").length, terminados: confirmLog.filter((x) => x.t === "fin").length };
    enVuelo.pendientesAlRecargar = enVuelo.iniciados - enVuelo.terminados;
    await p.evaluate(() => { navigator.serviceWorker.getRegistration().then((r) => r && r.update()).catch(() => {}); });
    await p.reload({ waitUntil: "load" });
    // espera a que el service worker nuevo tome el control (skipWaiting + clients.claim)
    swChanged = false;
    for (let i = 0; i < 60; i++) {
      const st = await p.evaluate(async () => { const t = await (await fetch("/sw.js", { cache: "no-store" })).text(); const k = await caches.keys(); return { v: t.match(/pos-pages-v\w+/)?.[0], k }; }).catch(() => null);
      if (st && st.k.includes("pos-pages-v5") && !st.k.includes("pos-pages-v4")) { swChanged = true; break; }
      await p.waitForTimeout(500);
    }
    await p.waitForTimeout(1000);
  }
  const cachesB = await p.evaluate(async () => (await caches.keys()).sort());
  const swB = await p.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); const t = await (await fetch("/sw.js", { cache: "no-store" })).text(); return { servido: t.match(/pos-pages-v\w+/)?.[0], activo: reg?.active?.state, esperando: !!reg?.waiting }; });
  const qB = summarize(await readQueue(p));
  rec("W1", "Se instala el service worker nuevo (pos-pages-v5), se borran las páginas guardadas de la versión vieja (v4) y la caja queda con el código nuevo",
    swChanged && swB.servido === "pos-pages-v5" && swB.activo === "activated" && cachesB.includes("pos-pages-v5") && !cachesB.includes("pos-pages-v4"), { swChanged, swB, cachesA, cachesB });
  const strip = (q) => q.map(({ attempts, ...r }) => r);
  if (!SIMULTANEO) {
    const same = JSON.stringify(strip(qA)) === JSON.stringify(strip(qB));
    rec("W2", "Después de actualizar, las 3 ventas pendientes siguen intactas: mismas claves, importes cobrados, pagos, artículos, cantidades y hora de cobro", qB.length === 3 && same, { antes: qA.map((s) => s.key), despues: qB.map((s) => s.key), identicas: same });
  } else {
    // Con la sincronización corriendo durante la actualización: cada venta tiene que estar o ya registrada
    // o todavía en la cola SIN CAMBIOS; ninguna puede perderse ni alterarse.
    const enBase = new Set(psql(`select payment->>'idempotency_key' from sales where payment->>'idempotency_key' in (${qA.map((s) => `'${s.key}'`).join(",")})`).split("\n").filter(Boolean));
    const enCola = new Map(strip(qB).map((s) => [s.key, JSON.stringify(s)]));
    const original = new Map(strip(qA).map((s) => [s.key, JSON.stringify(s)]));
    const perdidas = qA.filter((s) => !enBase.has(s.key) && !enCola.has(s.key)).map((s) => s.key);
    const alteradas = [...enCola].filter(([k, v]) => original.get(k) !== v).map(([k]) => k);
    rec("W2", `Actualización con la sincronización en curso (recarga a los ${RECARGA_MS} ms, latencia ${LATENCIA_MS} ms, ${enVuelo.pendientesAlRecargar} envíos en vuelo al recargar): ninguna venta se pierde ni se altera`, perdidas.length === 0 && alteradas.length === 0 && enBase.size + enCola.size >= 3, { enVuelo, cortadosPorLaRecarga: confirmLog.filter((x) => x.fallo).length, registradasAlRecargar: enBase.size, enCola: enCola.size, perdidas, alteradas });
  }

  // ── 5) Se habilita el envío: sincroniza con la versión nueva ───────────────
  if (!SIMULTANEO) await ctx.unroute("**/api/pos/confirm**");
  await p.evaluate(() => window.dispatchEvent(new Event("online")));
  for (let i = 0; i < 160; i++) { const q = await readQueue(p); if (q && q.length === 0) break; await p.waitForTimeout(500); }
  const qAfter = await readQueue(p), failed = await readFailed(p);
  await p.screenshot({ path: `${SHOTS}/02-version-nueva-sincronizada.png` });
  rec("S1", "Al volver la conexión se sincronizan las 3 ventas; ninguna se descarta ni queda trabada", qAfter.length === 0 && failed.length === 0, { cola: qAfter.length, fallidas: failed.length });

  const keys = qA.map((s) => `'${s.key}'`).join(",");
  const db = psql(`select payment->>'idempotency_key', total, payment::text, coalesce(offline_review,'-'), coalesce(array_to_string(offline_review_reasons,','),'-'), (select count(*) from sales s2 where s2.payment->>'idempotency_key'=s.payment->>'idempotency_key') from sales s where payment->>'idempotency_key' in (${keys})`).split("\n").filter(Boolean).map((l) => { const [key, total, payment, review, reasons, n] = l.split("|"); return { key, total, payment: JSON.parse(payment), review, reasons, n: Number(n) }; });
  rec("S2", "Cada venta quedó registrada exactamente una vez con su clave original", db.length === 3 && db.every((r) => r.n === 1), db.map((r) => ({ key: r.key, veces: r.n })));
  const dCrk = db.find((r) => r.key === crkSale?.key);
  rec("S3", `Galletitas: la base registra el importe exacto ($6.029,93) y conserva el pago tal como se cobró ($${viejoCrk} en débito), sin reescribirlo`,
    dCrk && dCrk.total === "6029.93" && Number(dCrk.payment?.breakdown?.debit) === viejoCrk && Number(dCrk.payment?.declared?.breakdown?.debit) === viejoCrk, dCrk && { total: dCrk.total, pago: dCrk.payment?.breakdown, declarado: dCrk.payment?.declared, faltante: dCrk.payment?.shortfall });
  rec("S4", "La diferencia de un centavo queda PENDIENTE de revisión autorizada («total distinto»; si se cobró de menos, también «pago incompleto»): no se oculta",
    dCrk && dCrk.review === "pendiente" && /total_distinto/.test(dCrk.reasons) && (viejoCrk < 6029.93 ? /pago_incompleto/.test(dCrk.reasons) : true), dCrk && { revision: dCrk.review, motivos: dCrk.reasons });
  const d32 = db.find((r) => r.key === qA.find((s) => s.items.some((i) => i.product_id === p32))?.key);
  const s32 = qA.find((s) => s.items.some((i) => i.product_id === p32));
  const viejo32 = Number(s32?.total);
  const declaradoVuelto = Number(d32?.payment?.declared?.change);
  rec("S5", `3x2 cobrado por la versión vieja en $${viejo32} con $500 en efectivo: la base registra el importe exacto ($200,00), los $500 recibidos, conserva el vuelto que dio la caja ($${declaradoVuelto}) y, si hubo diferencia, la deja para revisión`,
    d32 && d32.total === "200.00" && Number(d32.payment?.breakdown?.cash) === 500 && Number(d32.payment?.declared?.breakdown?.cash) === 500 &&
    (viejo32 === 200 ? d32.review === "-" : d32.review === "pendiente" && /total_distinto/.test(d32.reasons)),
    d32 && { cobrado_por_la_caja: viejo32, total: d32.total, recibido: d32.payment?.breakdown?.cash, vuelto_registrado: d32.payment?.change, vuelto_declarado: d32.payment?.declared?.change, revision: d32.review, motivos: d32.reasons });
  const mov = psql(`select count(*)||'|'||count(distinct m.ref_item_id)||'|'||(select count(*) from sale_items i join sales s on s.id=i.sale_id where s.payment->>'idempotency_key' in (${keys})) from stock_movements m join sale_items i on i.id=m.ref_item_id join sales s on s.id=i.sale_id where m.reason='sale' and s.payment->>'idempotency_key' in (${keys})`).split("|").map(Number);
  const stock = psql(`select (select stock from product_stocks where product_id='${crk}' and store_id='${S1}')||'|'||(select stock from product_stocks where product_id='${p32}' and store_id='${S1}')||'|'||(select stock from product_stocks where product_id='${fid}' and store_id='${S1}')`);
  rec("S6", "Stock: un movimiento por línea, sin duplicados (100−7=93, 100−3=97, 100−2=98)", mov[0] === mov[2] && mov[1] === mov[2] && stock === "93.000|97.000|98.000", { movimientos: mov[0], lineas: mov[2], stock });

  // ── 6) Reintento tardío de la misma venta (p. ej. otra pestaña) ────────────
  const raw = qA.find((s) => s.key === crkSale?.key);
  const again = await fetch(BASE + "/api/pos/confirm", { method: "POST", headers: { "content-type": "application/json", cookie: `sj_pos_auth=${caj.token}` }, body: JSON.stringify({ store_id: S1, register_id: "00000000-0000-4000-8000-0000000000b1", items: raw.items.map((i) => ({ product_id: i.product_id, qty: i.qty, unit_price: i.unit, base_unit_price: i.base })), payment: raw.payment, idempotency_key: raw.key, offline_resync: true, offline_sold_at: raw.sold_at, total: raw.total }) });
  const againJson = await again.json().catch(() => ({}));
  const nAfter = Number(psql(`select count(*) from sales where payment->>'idempotency_key'='${raw.key}'`));
  const movAfter = Number(psql(`select count(*) from stock_movements m join sale_items i on i.id=m.ref_item_id join sales s on s.id=i.sale_id where m.reason='sale' and s.payment->>'idempotency_key' in (${keys})`));
  rec("S7", "Reenviar la misma venta después: se reconoce como ya registrada, sin duplicar venta ni stock", again.status === 200 && againJson.duplicate === true && nAfter === 1 && movAfter === mov[0], { status: again.status, duplicate: againJson.duplicate, ventas: nAfter, movimientos: movAfter });
  rec("E1", "Sin errores de JavaScript en la caja durante toda la prueba", errors.length === 0, errors.slice(0, 3));

  await browser.close();
  await stopServer();
  console.log(JSON.stringify({ suite: "pwa_actualizacion_8_1", modo: SIMULTANEO ? `simultaneo, recarga a los ${RECARGA_MS} ms, latencia ${LATENCIA_MS} ms` : "envio demorado", ok: out.filter((r) => r.status === "OK").length, total: out.length, results: out }, null, 1));
  process.exit(out.every((r) => r.status === "OK") ? 0 : 1);
})().catch(async (e) => { await stopServer(); console.log(JSON.stringify({ suite: "pwa_actualizacion_8_1", error: String(e?.stack ?? e), results: out }, null, 1)); process.exit(2); });
