export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { forbidden, getSessionFromRequest, isSupervisor, unauthorized } from "@/lib/session";
import { mapShiftRpcError, parseMoneyInput } from "@/lib/cashShift";

// Fase 2.2b — Umbrales de riesgo de las diferencias de caja (ATENCIÓN / ALTO),
// general y por sucursal. Solo supervisores; la base vuelve a validar el rol
// (cash_risk_settings_set) y guarda cada cambio en cash_settings_log.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type SettingRow = { store_id: string | null; medio_threshold: number | string; alto_threshold: number | string; updated_by: string | null; updated_at: string };
type LogRow = { id: number; store_id: string | null; employee_id: string; action: string; before: unknown; after: unknown; created_at: string };

async function run<T>(p: PromiseLike<unknown>): Promise<{ data: T | null; error: unknown }> {
  return (await p) as { data: T | null; error: unknown };
}

export async function GET(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();
  if (!isSupervisor(session)) return forbidden("Solo supervisores pueden ver los umbrales");
  try {
    const [{ data: settings, error }, { data: stores }, { data: log }] = await Promise.all([
      run<SettingRow[]>(supabaseAdmin.from("cash_risk_settings").select("store_id, medio_threshold, alto_threshold, updated_by, updated_at")),
      run<{ id: string; name: string; active: boolean | null }[]>(supabaseAdmin.from("stores").select("id, name, active")),
      run<LogRow[]>(supabaseAdmin.from("cash_settings_log").select("*").order("id", { ascending: false }).limit(20)),
    ]);
    if (error) throw error instanceof Error ? error : new Error("cash_risk_settings");
    const rows = settings ?? [];
    const global = rows.find((r) => r.store_id === null);
    const ids = [...new Set([...rows.map((r) => r.updated_by), ...(log ?? []).map((l) => l.employee_id)].filter((x): x is string => !!x))];
    const { data: emps } = ids.length
      ? await run<{ id: string; name: string }[]>(supabaseAdmin.from("employees").select("id, name").in("id", ids))
      : { data: [] as { id: string; name: string }[] };
    const name = (id: string | null) => (id ? (emps ?? []).find((e) => e.id === id)?.name ?? null : null);
    const g = { medio: Number(global?.medio_threshold ?? 500), alto: Number(global?.alto_threshold ?? 2000) };
    return NextResponse.json({
      global: { ...g, updated_at: global?.updated_at ?? null, updated_by_name: name(global?.updated_by ?? null) },
      stores: (stores ?? [])
        .filter((s) => s.active !== false)
        .map((s) => {
          const o = rows.find((r) => r.store_id === s.id);
          return {
            store_id: s.id,
            store_name: s.name,
            override: !!o,
            medio: o ? Number(o.medio_threshold) : g.medio,
            alto: o ? Number(o.alto_threshold) : g.alto,
          };
        }),
      history: (log ?? []).map((l) => ({ ...l, employee_name: name(l.employee_id) })),
    });
  } catch (e) {
    console.error("Error en GET /api/cash-settings:", e);
    return NextResponse.json({ error: "Error al procesar la operación" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();
  if (!isSupervisor(session)) return forbidden("Solo supervisores pueden cambiar los umbrales");
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Cuerpo inválido" }, { status: 400 });
  }
  const storeId = body.store_id === null || body.store_id === undefined || body.store_id === "" ? null : body.store_id;
  if (storeId !== null && (typeof storeId !== "string" || !UUID_RE.test(storeId))) {
    return NextResponse.json({ error: "store_id inválido" }, { status: 400 });
  }
  const clear = body.clear === true;
  const medio = clear ? null : parseMoneyInput(body.medio);
  const alto = clear ? null : parseMoneyInput(body.alto);
  if (!clear && (medio === null || alto === null || medio <= 0 || alto <= medio)) {
    return NextResponse.json({ error: "Los umbrales tienen que ser mayores a 0 y el de ALTO mayor que el de ATENCIÓN" }, { status: 400 });
  }
  const { data, error } = await run<unknown>(
    supabaseAdmin.rpc("cash_risk_settings_set", {
      p_supervisor_id: session.employee_id,
      p_store_id: storeId,
      p_medio: medio,
      p_alto: alto,
      p_clear: clear,
    })
  );
  if (error) {
    const m = mapShiftRpcError(error);
    if (m.status === 500) console.error("cash_risk_settings_set:", error);
    return NextResponse.json({ error: m.message }, { status: m.status });
  }
  return NextResponse.json({ ok: true, settings: data });
}
