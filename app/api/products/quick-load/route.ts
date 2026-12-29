export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { forbidden, getSessionFromRequest, isSupervisor, unauthorized } from "@/lib/session";
import { cleanCode, lookupProductCode } from "@/lib/productLookup";
import { parseMoneyInput } from "@/lib/cashShift";
import { applyScaleConfig, findPluOwner, normalizePlu } from "@/lib/scaleConfig";

// Fase 3 — Carga rápida de mercadería (lector de códigos de barras).
//  GET  ?code=…                         qué es el código (lib/productLookup.ts)
//  POST { action: "create", code, name, price }            alta atómica (product_quick_create)
//  POST { action: "price", product_id, price, expected_updated_at }  precio con control de concurrencia
// Solo supervisores (igual que el alta y la edición de precios de hoy). La base
// vuelve a validar el rol y registra el cambio en product_price_log.
// Nunca usa precios de SEPA, ni toca stock, costos, ofertas o sucursales.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_PRICE = 10_000_000;

const ERRORS: Record<string, number> = {
  no_supervisor: 403,
  codigo_invalido: 400,
  nombre_invalido: 400,
  precio_invalido: 400,
  origen_invalido: 400,
};

function rpcError(error: unknown) {
  const msg = error && typeof error === "object" ? (error as { message?: unknown }).message : undefined;
  const m = typeof msg === "string" ? /^([a-z_]+): (.+)$/.exec(msg) : null;
  if (m && ERRORS[m[1]]) return NextResponse.json({ ok: false, error: m[2] }, { status: ERRORS[m[1]] });
  console.error("quick-load rpc:", error);
  return NextResponse.json({ ok: false, error: "Error al procesar la operación" }, { status: 500 });
}

async function run<T>(p: PromiseLike<unknown>): Promise<{ data: T | null; error: unknown }> {
  return (await p) as { data: T | null; error: unknown };
}

export async function GET(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();
  if (!isSupervisor(session)) return forbidden("Solo supervisores pueden usar la carga rápida");
  const t0 = Date.now();
  try {
    const result = await lookupProductCode(new URL(req.url).searchParams.get("code"));
    return NextResponse.json({ ok: true, ms: Date.now() - t0, ...result });
  } catch (e) {
    console.error("quick-load lookup:", e);
    return NextResponse.json({ ok: false, error: "Error al buscar el código" }, { status: 500 });
  }
}

type CreateRow = { status: string; product_id: string | null; sku: string | null; name: string | null; price: number | string | null; active: boolean | null };
type PriceRow = { status: string; product_id: string; old_price: number | string | null; price: number | string | null; price_updated_at: string | null };

export async function POST(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();
  if (!isSupervisor(session)) return forbidden("Solo supervisores pueden usar la carga rápida");

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "Cuerpo inválido" }, { status: 400 });
  }
  const t0 = Date.now();

  // Fase 7B: configurar un producto existente como pesable con su PLU (sin duplicarlo).
  if (body.action === "scale") {
    const productId = typeof body.product_id === "string" ? body.product_id : "";
    if (!UUID_RE.test(productId)) return NextResponse.json({ ok: false, error: "product_id inválido" }, { status: 400 });
    const r = await applyScaleConfig(productId, { plu: body.plu, is_weighted: body.is_weighted ?? true });
    if (!r.ok) return NextResponse.json({ ok: false, error: r.error }, { status: r.status });
    return NextResponse.json({ ok: true, is_weighted: r.is_weighted, plu: r.plu, ms: Date.now() - t0 });
  }

  const price = parseMoneyInput(body.price);
  if (price === null || price <= 0 || price > MAX_PRICE) {
    return NextResponse.json({ ok: false, error: "Ingresá un precio válido (mayor a 0)" }, { status: 400 });
  }

  if (body.action === "create") {
    const code = cleanCode(body.code);
    const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim() : "";
    if (!code || code.length > 64 || /\s/.test(code)) return NextResponse.json({ ok: false, error: "Código inválido" }, { status: 400 });
    if (name.length < 2 || name.length > 200) return NextResponse.json({ ok: false, error: "Ingresá el nombre del producto" }, { status: 400 });
    // Fase 7B: alta de un pesable con su PLU (etiqueta de balanza sin producto).
    const pluParse = normalizePlu(body.plu);
    if (!pluParse.ok) return NextResponse.json({ ok: false, error: pluParse.error }, { status: 400 });
    const plu = pluParse.plu;
    const isWeighted = Boolean(plu) || body.is_weighted === true;
    if (plu) {
      const owner = await findPluOwner(plu, null);
      if (owner) return NextResponse.json({ ok: false, error: `El PLU ${plu} ya lo usa "${owner.name}"` }, { status: 409 });
    }
    const { data, error } = await run<CreateRow[]>(supabaseAdmin.rpc("product_quick_create", {
      p_code: code,
      p_name: name,
      p_price: price,
      p_employee_id: session.employee_id,
      p_is_weighted: isWeighted,
    }));
    if (error) return rpcError(error);
    const r = (data ?? [])[0];
    if (!r) return NextResponse.json({ ok: false, error: "Error al procesar la operación" }, { status: 500 });
    const product = r.product_id ? { id: r.product_id, sku: r.sku, name: r.name, price: Number(r.price ?? 0), active: r.active } : null;
    if (r.status === "created" || r.status === "already_created") {
      if (plu && r.product_id) {
        const sc = await applyScaleConfig(r.product_id, { plu, is_weighted: true });
        if (!sc.ok) {
          return NextResponse.json({ ok: true, status: r.status, product, warning: `Producto creado, pero el PLU no se asignó: ${sc.error}`, ms: Date.now() - t0 });
        }
      }
      return NextResponse.json({ ok: true, status: r.status, product: product ? { ...product, is_weighted: isWeighted, plu } : product, ms: Date.now() - t0 });
    }
    const msg =
      r.status === "conflict" ? "Hay más de un producto activo con ese código: revisalo en Catálogo"
      : r.status === "exists_inactive" ? "Ese código ya existe y está desactivado"
      : "Ese código ya existe";
    return NextResponse.json({ ok: false, status: r.status, product, error: msg }, { status: 409 });
  }

  if (body.action === "price") {
    const productId = typeof body.product_id === "string" ? body.product_id : "";
    if (!UUID_RE.test(productId)) return NextResponse.json({ ok: false, error: "product_id inválido" }, { status: 400 });
    const expected = typeof body.expected_updated_at === "string" && body.expected_updated_at ? body.expected_updated_at : null;
    if (expected && Number.isNaN(Date.parse(expected))) return NextResponse.json({ ok: false, error: "Fecha esperada inválida" }, { status: 400 });
    const { data, error } = await run<PriceRow[]>(supabaseAdmin.rpc("product_price_set", {
      p_product_id: productId,
      p_price: price,
      p_employee_id: session.employee_id,
      p_expected_updated_at: expected,
      p_source: "carga_rapida",
    }));
    if (error) return rpcError(error);
    const r = (data ?? [])[0];
    if (!r) return NextResponse.json({ ok: false, error: "Error al procesar la operación" }, { status: 500 });
    const out = { status: r.status, product_id: r.product_id, old_price: r.old_price === null ? null : Number(r.old_price), price: r.price === null ? null : Number(r.price), price_updated_at: r.price_updated_at, ms: Date.now() - t0 };
    if (r.status === "updated" || r.status === "unchanged") return NextResponse.json({ ok: true, ...out });
    const msg =
      r.status === "conflict" ? "Otra persona cambió este precio recién: revisalo antes de guardar"
      : r.status === "inactive" ? "El producto está desactivado"
      : "El producto no existe";
    return NextResponse.json({ ok: false, ...out, error: msg }, { status: r.status === "not_found" ? 404 : 409 });
  }

  return NextResponse.json({ ok: false, error: "Acción inválida" }, { status: 400 });
}
