import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getSessionFromRequest, unauthorized, isSupervisor, forbidden } from "@/lib/session";
import { fetchAllPages } from "@/lib/fetchAllRows";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const tz = "America/Argentina/Buenos_Aires";

function dateAR(d: Date) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(d);
}

export async function GET(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();
  if (!isSupervisor(session)) return forbidden();
  try {
    const now = new Date();
    const todayAR = dateAR(now);
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const yesterdayAR = dateAR(yesterday);
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const weekAgoAR = dateAR(weekAgo);
    const eightWeeksAgo = new Date(now.getTime() - 56 * 24 * 60 * 60 * 1000);
    const todayDayName = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: tz }).format(now);

    const [lowStock, recentSold, todaySales, pastSales, stockDeficits] = await Promise.all([
      fetchAllPages<{ product_id: string; store_id: string; stock: number; products: { name: string }; stores: { name: string } }>(() =>
        supabaseAdmin.from("product_stocks")
          .select("product_id, store_id, stock, products!fk_product_stocks_product!inner(name), stores!fk_product_stocks_store!inner(name)")
          .eq("stores.active", true).eq("products.active", true).lt("stock", 5)
          .order("store_id").order("product_id")),
      supabaseAdmin.rpc("fn_top_products_range_all", { p_from: weekAgoAR, p_to: todayAR, p_limit: 1000 }),
      fetchAllPages<{ total: number }>(() => supabaseAdmin.from("v_sales_daily")
        .select("total").eq("date", todayAR).order("store_id")),
      fetchAllPages<{ total: number; date: string }>(() => supabaseAdmin.from("v_sales_daily")
        .select("total,date").gte("date", dateAR(eightWeeksAgo)).lt("date", todayAR).order("date").order("store_id")),
      supabaseAdmin.from("stock_movements")
        .select("product_id, qty, products!fk_stock_movements_product(name), stores!fk_stock_movements_store!inner(id)")
        .eq("stores.active", true).eq("reason", "sale_stock_deficit")
        .gte("created_at", `${yesterdayAR}T00:00:00-03:00`)
        .lt("created_at", `${todayAR}T00:00:00-03:00`)
        .order("created_at", { ascending: false }).order("id").limit(20),
    ]);
    if (recentSold.error) throw recentSold.error;
    if (stockDeficits.error) throw stockDeficits.error;

    const recentlySoldIds = new Set((recentSold.data ?? []).map((p: { product_id: string }) => p.product_id));
    const byStore: Record<string, { storeName: string; items: { name: string; stock: number }[] }> = {};
    for (const row of lowStock) {
      if (!recentlySoldIds.has(row.product_id)) continue;
      const group = byStore[row.store_id] ??= { storeName: row.stores.name, items: [] };
      group.items.push({ name: row.products.name, stock: Number(row.stock) });
    }

    // ── Comparativa de ventas vs mismo día de la semana ───────────────────
    const todayTotal = todaySales
      .reduce((acc: number, s: any) => acc + Number(s.total), 0);

    const sameDayTotals: Record<string, number> = {};
    for (const sale of pastSales) {
      const dayName = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: tz })
        .format(new Date(`${sale.date}T12:00:00-03:00`));
      if (dayName !== todayDayName) continue;
      const d = dateAR(new Date(`${sale.date}T12:00:00-03:00`));
      sameDayTotals[d] = (sameDayTotals[d] ?? 0) + Number(sale.total);
    }

    const sameDayValues = Object.values(sameDayTotals);
    const avgSameDay = sameDayValues.length >= 2
      ? sameDayValues.reduce((a, b) => a + b, 0) / sameDayValues.length
      : null;

    const salesDropPct =
      avgSameDay !== null && avgSameDay > 0 && todayTotal < avgSameDay * 0.8
        ? Math.round((1 - todayTotal / avgSameDay) * 100)
        : null;

    // ── 2B: Productos vendidos con stock insuficiente ayer ────────────────
    const deficitItems = (stockDeficits.data ?? []).map((m: any) => ({
      name: (m.products as any)?.name ?? m.product_id,
      qty: Math.abs(Number(m.qty)),
    }));

    // ── Construir mensaje en markdown ─────────────────────────────────────
    const fmt = (n: number) => "$" + Math.round(n).toLocaleString("es-AR");
    const lines: string[] = [`**📊 Resumen proactivo — ${todayAR}**\n`];

    const storeEntries = Object.values(byStore);
    if (storeEntries.length > 0) {
      lines.push("**⚠️ Stock crítico con ventas recientes (< 5 unidades)**");
      for (const { storeName, items } of storeEntries) {
        lines.push(`\n*${storeName}:*`);
        for (const item of items.sort((a, b) => a.stock - b.stock)) {
          lines.push(`- ${item.name} — ${item.stock} unidad${item.stock !== 1 ? "es" : ""}`);
        }
      }
      lines.push("");
    } else {
      lines.push("✅ Sin productos con stock crítico activo.\n");
    }

    if (deficitItems.length > 0) {
      lines.push("**📦 Productos vendidos con stock insuficiente ayer**");
      for (const item of deficitItems) {
        lines.push(`- ${item.name} (${item.qty} un. en déficit)`);
      }
      lines.push("");
    }

    if (salesDropPct !== null) {
      lines.push("**📉 Alerta de ventas**");
      lines.push(
        `Las ventas de hoy (${fmt(todayTotal)}) están **${salesDropPct}% por debajo** del promedio del mismo día de la semana (${fmt(avgSameDay!)}).`
      );
    } else if (avgSameDay !== null) {
      lines.push("✅ Ventas de hoy dentro de lo esperado para este día.");
    }

    return NextResponse.json({ message: lines.join("\n") });
  } catch (e: any) {
    console.error("Alerts error:", e);
    return NextResponse.json({ message: "Información incompleta. No se pudieron verificar todas las alertas.", incomplete: true }, { status: 503 });
  }
}
