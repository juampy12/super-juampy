export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { cashOfSale } from "@/lib/closureMath";
import { fetchAllPages } from "@/lib/fetchAllRows";
import { registerHasOpenShift } from "@/lib/shiftDaySummary";
import {
  forbidCashierRegisterMismatch,
  forbidCashierStoreMismatch,
  getSessionFromRequest,
  isSupervisor,
  unauthorized,
} from "@/lib/session";

type PaymentBreakdown = {
  cash?: number;
  debit?: number;
  credit?: number;
  mp?: number;
  cuenta_corriente?: number;
  account?: number;
};

type Payment = {
  method?: string;
  total_paid?: number;
  change?: number;
  breakdown?: PaymentBreakdown | null;
};

type SaleRow = {
  id: string;
  created_at: string;
  total: number | string | null;
  store_id: string | null;
  status: string | null;
  payment: Payment | null;
  register_id: string | null;
};

function safeNumber(v: any): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

function isUuid(v: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    v
  );
}

// dateParam: "YYYY-MM-DD" (día en Argentina)
// AR es UTC-03:00 fijo → AR 00:00 = UTC 03:00
function argentinaDayToUtcRange(dateParam: string) {
  // start exclusive/inclusive: >= startUtc && < endUtc
  const startUtcIso = `${dateParam}T03:00:00.000Z`;

  const d = new Date(`${dateParam}T00:00:00.000Z`); // referencia estable
  d.setUTCDate(d.getUTCDate() + 1);
  const nextDay = d.toISOString().slice(0, 10);
  const endUtcIso = `${nextDay}T03:00:00.000Z`;

  return { startUtcIso, endUtcIso };
}

function formatHourKeyAR(ts: string) {
  const dt = new Date(ts);
  const hh = new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    hour: "2-digit",
    hour12: false,
  }).format(dt);
  return `${hh}:00`;
}

function formatTimeAR(ts: string) {
  const dt = new Date(ts);
  return new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(dt);
}

export async function GET(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session) return unauthorized();

  try {
    const { searchParams } = new URL(req.url);

    const dateParam = searchParams.get("date"); // YYYY-MM-DD (Argentina)
    const requestedStoreId = searchParams.get("store_id");
    const requestedRegisterId = searchParams.get("register_id");
    const storeId = isSupervisor(session) ? requestedStoreId : (session.store_id ?? null);
    const registerId = isSupervisor(session) ? requestedRegisterId : (session.register_id ?? null);

    if (!dateParam || !storeId) {
      return NextResponse.json({ error: "Falta date o store_id" }, { status: 400 });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
      return NextResponse.json({ error: "date inválida (formato YYYY-MM-DD)" }, { status: 400 });
    }
    if (!isUuid(storeId)) {
      return NextResponse.json({ error: "store_id inválido (debe ser UUID)" }, { status: 400 });
    }
    const storeMismatch = forbidCashierStoreMismatch(session, requestedStoreId);
    if (storeMismatch) return storeMismatch;
    const registerMismatch = forbidCashierRegisterMismatch(session, requestedRegisterId);
    if (registerMismatch) return registerMismatch;
    if (registerId && !isUuid(registerId)) {
      return NextResponse.json({ error: "register_id inválido (debe ser UUID)" }, { status: 400 });
    }

    // Fase 2.2 — conteo ciego: mientras la caja tenga un turno abierto, el
    // cajero no ve importes del día (los vería antes de contar el efectivo).
    if (!isSupervisor(session) && registerId && (await registerHasOpenShift(registerId))) {
      return NextResponse.json({
        cash_hidden: true,
        kpis: null,
        methods: [],
        hourly: [],
        tickets: [],
        meta: null,
      });
    }

    const { startUtcIso, endUtcIso } = argentinaDayToUtcRange(dateParam);

    // 1) Ventas confirmadas + anuladas por sucursal + rango del día Argentina
    //    Las anuladas se incluyen solo para el detalle de tickets; los acumuladores
    //    (totales, métodos, hourly) siguen sumando exclusivamente las confirmadas.
    // M6: paginado con orden estable (created_at + id); antes una sola
    // consulta se cortaba en 1.000 filas y la pantalla no coincidía con el cierre.
    let rows: SaleRow[];
    try {
      rows = await fetchAllPages<SaleRow>(() => {
        let q = supabaseAdmin
          .from("sales")
          .select("id, created_at, total, store_id, status, payment, register_id")
          .in("status", ["confirmed", "anulada"])
          .eq("store_id", storeId)
          .gte("created_at", startUtcIso)
          .lt("created_at", endUtcIso)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true });
        if (registerId) q = q.eq("register_id", registerId);
        return q;
      });
    } catch (error) {
      console.error("Supabase error /api/cash-closure:", error);
      throw error;
    }

    if (!rows.length) {
      return NextResponse.json({
        kpis: { totalAmount: 0, tickets: 0, avgTicket: 0, cashIn: 0, change: 0, netCash: 0 },
        methods: [
          { key: "efectivo", label: "Efectivo", total: 0 },
          { key: "debito", label: "Débito", total: 0 },
          { key: "credito", label: "Crédito", total: 0 },
          { key: "mp", label: "Mercado Pago", total: 0 },
          { key: "account", label: "Cuenta corriente", total: 0 },
        ],
        hourly: [],
        tickets: [],
        meta: { mixtoTickets: 0, mixtoTotal: 0 },
      });
    }

    // 2) Acumuladores
    let totalAmount = 0;
    let tickets = 0;

    let cashIn = 0;
    let totalChange = 0;

    const methodTotals: Record<string, number> = {
      efectivo: 0,
      debito: 0,
      credito: 0,
      mp: 0,
      account: 0,
    };

    let mixtoTickets = 0;
    let mixtoTotal = 0;

    const hourlyMap: Record<string, { tickets: number; total: number }> = {};
    const ticketsOut: any[] = [];

    for (const row of rows) {
      const saleTotal = safeNumber(row.total);
      const isConfirmed = row.status === "confirmed";

      const p: Payment | null = row.payment ?? null;
      const method = p?.method ?? "desconocido";
      const change = safeNumber(p?.change ?? 0);
      const breakdown: PaymentBreakdown = p?.breakdown ?? {};

      let ticketCash = 0;
      let ticketDebit = 0;
      let ticketCredit = 0;
      let ticketMp = 0;
      let ticketAccount = 0;

      // Acumuladores de totales, métodos y hourly: solo ventas confirmadas
      if (isConfirmed) {
        totalAmount += saleTotal;
        tickets += 1;

        const hourKey = formatHourKeyAR(row.created_at);
        if (!hourlyMap[hourKey]) hourlyMap[hourKey] = { tickets: 0, total: 0 };
        hourlyMap[hourKey].tickets += 1;
        hourlyMap[hourKey].total += saleTotal;

        if (method === "efectivo") {
          // A3: mismo cálculo que el cierre guardado (lib/closureMath.ts).
          const c = cashOfSale(row);
          methodTotals.efectivo += c.cashIn;
          cashIn += c.cashIn;
          totalChange += c.change;
          ticketCash = c.cashIn;
        } else if (method === "debito") {
          const paid = safeNumber(breakdown?.debit ?? p?.total_paid ?? saleTotal);
          methodTotals.debito += paid;
          ticketDebit = paid;
        } else if (method === "credito") {
          const paid = safeNumber(breakdown?.credit ?? p?.total_paid ?? saleTotal);
          methodTotals.credito += paid;
          ticketCredit = paid;
        } else if (method === "mp") {
          const paid = safeNumber(breakdown?.mp ?? p?.total_paid ?? saleTotal);
          methodTotals.mp += paid;
          ticketMp = paid;
        } else if (method === "cuenta_corriente") {
          const paid = safeNumber(breakdown?.cuenta_corriente ?? breakdown?.account ?? p?.total_paid ?? saleTotal);
          methodTotals.account += paid;
          ticketAccount = paid;
        } else if (method === "mixto") {
          const cash = safeNumber(breakdown.cash ?? 0);
          const debit = safeNumber(breakdown.debit ?? 0);
          const credit = safeNumber(breakdown.credit ?? 0);
          const mp = safeNumber(breakdown.mp ?? 0);
          const account = safeNumber(breakdown.cuenta_corriente ?? breakdown.account ?? 0);

          const c = cashOfSale(row);
          methodTotals.efectivo += cash;
          methodTotals.debito += debit;
          methodTotals.credito += credit;
          methodTotals.mp += mp;
          methodTotals.account += account;

          cashIn += c.cashIn;
          totalChange += c.change;

          ticketCash = cash;
          ticketDebit = debit;
          ticketCredit = credit;
          ticketMp = mp;
          ticketAccount = account;

          mixtoTickets += 1;
          mixtoTotal += saleTotal;
        }
      }

      // Todas las ventas (confirmadas + anuladas) van al detalle de tickets
      ticketsOut.push({
        id: row.id,
        time: formatTimeAR(row.created_at),
        total: saleTotal,
        status: row.status ?? "confirmed",
        method,
        method_label:
          method === "efectivo"
            ? "Efectivo"
            : method === "debito"
            ? "Débito"
            : method === "credito"
            ? "Crédito"
            : method === "mp"
            ? "Mercado Pago"
            : method === "cuenta_corriente"
            ? "Cuenta corriente"
            : method === "mixto"
            ? "Mixto"
            : "Desconocido",
        cash: ticketCash || undefined,
        debit: ticketDebit || undefined,
        credit: ticketCredit || undefined,
        mp: ticketMp || undefined,
        account: ticketAccount || undefined,
        change: isConfirmed && change ? change : undefined,
      });
    }

    const avgTicket = tickets ? totalAmount / tickets : 0;
    const netCash = cashIn - totalChange;

    const hourly = Object.entries(hourlyMap)
      .map(([hour, vals]) => ({ hour, tickets: vals.tickets, total: vals.total }))
      .sort((a, b) => a.hour.localeCompare(b.hour));

    const methods = [
      { key: "efectivo", label: "Efectivo", total: methodTotals.efectivo },
      { key: "debito", label: "Débito", total: methodTotals.debito },
      { key: "credito", label: "Crédito", total: methodTotals.credito },
      { key: "mp", label: "Mercado Pago", total: methodTotals.mp },
      { key: "account", label: "Cuenta corriente", total: methodTotals.account },
    ];

    return NextResponse.json({
      kpis: { totalAmount, tickets, avgTicket, cashIn, change: totalChange, netCash },
      methods,
      hourly,
      tickets: ticketsOut,
      meta: { mixtoTickets, mixtoTotal },
    });
  } catch (err) {
    console.error("Error en /api/cash-closure:", err);
    return NextResponse.json({ error: "Error generando cierre de caja" }, { status: 500 });
  }
}
