import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getSessionFromRequest, isSupervisor, unauthorized, forbidden } from "@/lib/session";

// Debe coincidir con las condiciones de products_price_stats() y con el
// p_price_filter de products_with_stock (sql/products_with_stock_price_filter.sql).
const PRICE_FILTERS = new Set(["no_cost", "no_margin", "below_cost", "manual", "review"]);

export async function POST(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();

  const body = await req.json().catch(() => ({}));
  const query: string | null = body.query ?? null;
  const limit: number = Math.min(Number(body.limit ?? 200), 10000);
  const all: boolean = Boolean(body.all);
  const priceFilter: string | null = PRICE_FILTERS.has(body.price_filter) ? body.price_filter : null;

  // Ventana de "actualizados recientemente" en horas (admite fracciones, ej.
  // 0.5 = 30 min). Tope de 1 año para evitar abuso; ver p_recent_hours en
  // sql/products_price_updated_at.sql.
  const recentHoursRaw = Number(body.recent_hours);
  const recentHours: number | null =
    Number.isFinite(recentHoursRaw) && recentHoursRaw > 0 && recentHoursRaw <= 8760
      ? recentHoursRaw
      : null;

  // p_supplier_id en products_with_stock es TEXT: null = sin filtro,
  // "none" = sin proveedor asignado, cualquier otro string = ese supplier_id.
  const supplierId: string | null = typeof body.supplier_id === "string" && body.supplier_id ? body.supplier_id : null;

  // Cajero solo puede consultar su propia sucursal
  let store_id: string = body.store_id ?? "";
  if (!isSupervisor(session)) {
    if (!session.store_id) return forbidden("Sin sucursal asignada");
    if (store_id && store_id !== session.store_id)
      return forbidden("Sin acceso a esa sucursal");
    store_id = session.store_id;
  }

  if (!store_id) {
    return NextResponse.json({ error: "Falta store_id" }, { status: 400 });
  }

  if (body.offline_catalog === true) {
    const after = body.after ?? null;
    if (after !== null && (typeof after !== "string" || !/^[a-f0-9-]{36}$/i.test(after))) {
      return NextResponse.json({ error: "Cursor inválido" }, { status: 400 });
    }
    const { data, error } = await supabaseAdmin.rpc("pos_catalog_page", { p_store: store_id, p_after: after });
    if (error) return NextResponse.json({ error: "Error descargando catálogo" }, { status: 500 });
    return NextResponse.json(data ?? []);
  }

  // Fase 4: Inventario paginado en el servidor. Devuelve una página de
  // productos activos con el stock de la sucursal y el total — sin bajar
  // todo el catálogo al navegador.
  const paging = body as { page_mode?: unknown; page_size?: unknown; page?: unknown };
  if (paging.page_mode === true) {
    const pageSize = Math.min(Math.max(Number(paging.page_size) || 200, 1), 500);
    const page = Math.max(Math.floor(Number(paging.page) || 0), 0);
    const t0 = Date.now();
    const { data, error } = (await supabaseAdmin.rpc("products_stock_page", {
      p_store: store_id,
      p_query: query || null,
      p_supplier_id: supplierId,
      p_offset: page * pageSize,
      p_limit: pageSize,
    })) as { data: unknown; error: unknown };
    if (error) {
      console.error("products/search page RPC error:", error);
      return NextResponse.json({ error: "Error al buscar productos" }, { status: 500 });
    }
    const out = (data ?? { total: 0, rows: [] }) as { total: number; rows: unknown[] };
    return NextResponse.json({ store_id, page, page_size: pageSize, total: Number(out.total) || 0, rows: out.rows ?? [], ms: Date.now() - t0 });
  }

  if (all) {
    // PostgREST corta cualquier respuesta (incluidas RPC) en 1000 filas
    // por defecto — hay que paginar con .range() para traer TODO el
    // catálogo, igual que fetchAllRows en marketing/suggestions y ai/alerts.
    const PAGE_SIZE = 1000;
    const allRows: any[] = [];
    let offset = 0;
    while (true) {
      const { data, error } = await supabaseAdmin
        .rpc("products_with_stock", {
          p_store: store_id,
          p_query: query || undefined,
          p_limit: offset + PAGE_SIZE,
          p_price_filter: priceFilter ?? undefined,
          p_recent_hours: recentHours ?? undefined,
          p_supplier_id: supplierId ?? undefined,
        }, { get: true })
        .range(offset, offset + PAGE_SIZE - 1);

      if (error) {
        console.error("products/search RPC error:", error);
        return NextResponse.json({ error: "Error al buscar productos" }, { status: 500 });
      }
      allRows.push(...(data ?? []));
      if (!data || data.length < PAGE_SIZE) break;
      offset += PAGE_SIZE;
    }
    return NextResponse.json(allRows);
  }

  const { data, error } = await supabaseAdmin.rpc("products_with_stock", {
    p_store: store_id,
    p_query: query || null,
    p_limit: limit,
    p_price_filter: priceFilter,
    p_recent_hours: recentHours,
    p_supplier_id: supplierId,
  });

  if (error) {
    console.error("products/search RPC error:", error);
    return NextResponse.json({ error: "Error al buscar productos" }, { status: 500 });
  }

  return NextResponse.json(data ?? []);
}
