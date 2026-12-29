import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getSessionFromRequest, isSupervisor, unauthorized, forbidden } from "@/lib/session";

function isUuid(v: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
}

export async function GET(req: Request) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return unauthorized();
    if (!isSupervisor(session)) return forbidden("Solo supervisores pueden ver el historial de ventas");

    const { searchParams } = new URL(req.url);
    const store_id = searchParams.get("store_id");
    const register_id = searchParams.get("register_id");
    const from = searchParams.get("from");
    const to = searchParams.get("to");

    if (store_id && !isUuid(store_id)) {
      return NextResponse.json({ error: "store_id inválido" }, { status: 400 });
    }
    if (register_id && !isUuid(register_id)) {
      return NextResponse.json({ error: "register_id inválido" }, { status: 400 });
    }
    if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) {
      return NextResponse.json({ error: "from inválido (YYYY-MM-DD)" }, { status: 400 });
    }
    if (to && !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      return NextResponse.json({ error: "to inválido (YYYY-MM-DD)" }, { status: 400 });
    }

    const offset = Number(searchParams.get("offset") ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0) {
      return NextResponse.json({ error: "Página inválida" }, { status: 400 });
    }
    const pageSize = 250;
    let query = supabaseAdmin.from("pos_sales_business_day")
      .select("id, created_at, total, store_id, register_id, payment, status")
      .order("created_at", { ascending: false }).order("id");
    if (store_id) query = query.eq("store_id", store_id);
    if (register_id) query = query.eq("register_id", register_id);
    if (from) query = query.gte("business_date", from);
    if (to) query = query.lte("business_date", to);
    const { data, error } = await query.range(offset, offset + pageSize);
    if (error) throw error;
    return NextResponse.json({
      data: (data ?? []).slice(0, pageSize),
      next_offset: (data?.length ?? 0) > pageSize ? offset + pageSize : null,
    });
  } catch (e) {
    console.error("Error en /api/sales:", e);
    return NextResponse.json({ error: "Error inesperado" }, { status: 500 });
  }
}
