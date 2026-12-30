// Fase 8.1 (corrección para Supabase) — sj.exact_sale_subtotal bajo concurrencia y con conexiones reutilizadas.
// Llama a pos_confirm_sale por PostgREST (authenticator → service_role, igual que la app) desde muchos
// trabajadores a la vez, mezclando ventas correctas, rechazadas e inválidas con dos sondas que corren en
// OTRAS peticiones (otras transacciones) sobre las mismas conexiones del pool:
//   · zz_sonda_parametro(): valor del parámetro en esa conexión → nunca debe ser 'on';
//   · zz_sonda_linea(): inserta una línea con un importe inventado → el disparador debe recalcularla.
// Las sondas se crean solo en la base de prueba (no forman parte de ninguna migración).
// Uso: N=2000 WORKERS=16 node tests/money/alcance_concurrente.mjs   (entorno aislado, base sj_test con 8.1)
import { execFileSync } from "node:child_process";

const URL = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(URL)) throw new Error("Solo contra 127.0.0.1");
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const N = Number(process.env.N ?? 2000), WORKERS = Number(process.env.WORKERS ?? 16);
const psql = (q) => execFileSync("psql", ["-h", "127.0.0.1", "-p", "54329", "-U", "postgres", "-d", "sj_test", "-At", "-q", "-X", "-v", "ON_ERROR_STOP=1", "-c", q]).toString().trim();

const [store, reg, p32, com] = psql(`
  WITH s AS (INSERT INTO stores(id,name,active) VALUES (gen_random_uuid(),'ZZ concurrencia',true) RETURNING id),
       r AS (INSERT INTO registers(id,store_id,name,active) SELECT gen_random_uuid(), id, 'ZZ caja', true FROM s RETURNING id),
       a AS (INSERT INTO products(sku,name,price,active,is_weighted) VALUES ('ZZ8198000001','ZZ 3x2',100,true,false) RETURNING id),
       b AS (INSERT INTO products(sku,name,price,active,is_weighted) VALUES ('ZZ8198000002','ZZ Común',123.45,true,false) RETURNING id)
  SELECT (SELECT id FROM s)||'|'||(SELECT id FROM r)||'|'||(SELECT id FROM a)||'|'||(SELECT id FROM b)`).split("|");
psql(`INSERT INTO product_offers(product_id,store_id,type,value,qty_buy,qty_pay,is_active,starts_at,ends_at)
        VALUES ('${p32}','${store}','nxm',0,3,2,true,now()-interval '1 day',now()+interval '1 day');
      INSERT INTO product_stocks(store_id,product_id,stock) VALUES ('${store}','${p32}',1000000),('${store}','${com}',1000000);
      INSERT INTO sales(id,store_id,register_id,total,payment,status) VALUES ('00000000-0000-4000-8000-00000000c0c0','${store}','${reg}',0,'{}','confirmed');
      CREATE OR REPLACE FUNCTION public.zz_sonda_parametro() RETURNS text LANGUAGE sql AS $$ SELECT coalesce(current_setting('sj.exact_sale_subtotal', true), '') || '|' || pg_backend_pid() $$;
      CREATE OR REPLACE FUNCTION public.zz_sonda_linea() RETURNS numeric LANGUAGE plpgsql AS $$
        DECLARE v numeric; v_id uuid; BEGIN
          INSERT INTO sale_items(sale_id,product_id,quantity,unit_price,subtotal) VALUES ('00000000-0000-4000-8000-00000000c0c0','${com}',3,123.45,1.00) RETURNING id, subtotal INTO v_id, v;
          DELETE FROM sale_items WHERE id = v_id; RETURN v; END $$;
      REVOKE ALL ON FUNCTION public.zz_sonda_parametro(), public.zz_sonda_linea() FROM PUBLIC, anon, authenticated;
      GRANT EXECUTE ON FUNCTION public.zz_sonda_parametro(), public.zz_sonda_linea() TO service_role;
      NOTIFY pgrst, 'reload schema';`);
await new Promise((r) => setTimeout(r, 1500));

const rpc = async (fn, body) => {
  const res = await fetch(`${URL}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const txt = await res.text(); let json; try { json = JSON.parse(txt); } catch { json = txt; }
  return { status: res.status, json };
};
const venta = (items, total, key) => rpc("pos_confirm_sale", { p_store_id: store, p_register_id: reg, p_items: items, p_total: total,
  p_payment: { method: "efectivo", total_paid: total, change: 0, breakdown: { cash: total } }, p_idempotency_key: key });

const c = { ventas_ok: 0, rechazos_centavo: 0, invalidas: 0, sonda_parametro: 0, sonda_linea: 0, repeticiones: 0 };
const errores = []; const pids = new Map(); let next = 0;
const tipos = ["venta", "venta", "centavo", "invalida", "parametro", "linea", "parametro", "linea", "repeticion"];
let ultimaClave = null;
async function trabajador() {
  for (;;) {
    const i = next++; if (i >= N) return;
    const tipo = tipos[i % tipos.length];
    try {
      if (tipo === "venta" || (tipo === "repeticion" && !ultimaClave)) {
        const key = `zz-conc-${i}`; const r = await venta([{ product_id: p32, quantity: 3, unit_price: 100 }], 200, key);
        if (r.status !== 200 || Number(r.json?.[0]?.total) !== 200) errores.push({ i, tipo, r }); else { c.ventas_ok++; ultimaClave = key; }
      } else if (tipo === "repeticion") {
        const r = await venta([{ product_id: p32, quantity: 3, unit_price: 100 }], 200, ultimaClave);
        if (r.status !== 200 || r.json?.[0]?.duplicate !== true) errores.push({ i, tipo, r }); else c.repeticiones++;
      } else if (tipo === "centavo") {
        const r = await venta([{ product_id: p32, quantity: 3, unit_price: 100 }], 200.01, `zz-conc-${i}`);
        if (r.status === 200 || !String(r.json?.message ?? "").startsWith("precio_cambio")) errores.push({ i, tipo, r }); else c.rechazos_centavo++;
      } else if (tipo === "invalida") {
        const r = await venta([], 0, `zz-conc-${i}`);
        if (r.status === 200 || !String(r.json?.message ?? "").startsWith("venta_invalida")) errores.push({ i, tipo, r }); else c.invalidas++;
      } else if (tipo === "parametro") {
        const r = await rpc("zz_sonda_parametro", {}); const [valor, pid] = String(r.json).split("|");
        pids.set(pid, (pids.get(pid) ?? 0) + 1);
        if (r.status !== 200 || valor === "on") errores.push({ i, tipo, r }); else c.sonda_parametro++;
      } else {
        const r = await rpc("zz_sonda_linea", {});
        if (r.status !== 200 || Number(r.json) !== 370.35) errores.push({ i, tipo, r }); else c.sonda_linea++;
      }
    } catch (e) { errores.push({ i, tipo, e: String(e) }); }
  }
}
await Promise.all(Array.from({ length: WORKERS }, trabajador));

const db = psql(`SELECT count(*) FILTER (WHERE s.total <> (SELECT coalesce(sum(i.subtotal),0) FROM sale_items i WHERE i.sale_id = s.id)) || '|' ||
                        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM sale_items i WHERE i.sale_id = s.id AND i.subtotal <> 200.00)) || '|' || count(*)
                 FROM sales s WHERE s.store_id = '${store}' AND s.id <> '00000000-0000-4000-8000-00000000c0c0'`).split("|").map(Number);
const stock = Number(psql(`SELECT stock FROM product_stocks WHERE store_id='${store}' AND product_id='${p32}'`));
const res = {
  peticiones: N, trabajadores: WORKERS, ...c,
  conexiones_distintas_sondeadas: pids.size, sondas_por_conexion_max: Math.max(...pids.values()),
  ventas_en_base: db[2], ventas_total_distinto_de_lineas: db[0], lineas_distintas_de_200: db[1],
  stock_descontado_ok: 1000000 - stock === 3 * db[2],
  errores: errores.slice(0, 5), cantidad_errores: errores.length,
};
res.resultado = errores.length === 0 && db[0] === 0 && db[1] === 0 && db[2] === c.ventas_ok && res.stock_descontado_ok && pids.size > 1 ? "OK" : "FALLA";
psql(`DROP FUNCTION public.zz_sonda_parametro(); DROP FUNCTION public.zz_sonda_linea(); NOTIFY pgrst, 'reload schema';`);
console.log(JSON.stringify(res, null, 1));
process.exit(res.resultado === "OK" ? 0 : 1);
