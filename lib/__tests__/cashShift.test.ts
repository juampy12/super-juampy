import { describe, expect, it } from "vitest";
import { classifyDiff, closeResult, mapShiftRpcError, parseMoneyInput, riskBadge, type ShiftRow } from "@/lib/cashShift";

describe("parseMoneyInput — importes como los tipea un empleado", () => {
  it.each([
    ["0", 0],
    ["12500", 12500],
    ["12.500", 12500],
    ["1.234.567", 1234567],
    ["12.500,50", 12500.5],
    ["12500,5", 12500.5],
    ["$ 1.234", 1234],
    ["1234.56", 1234.56],
    ["12.5", 12.5],
    [" 300 ", 300],
    [5000, 5000],
    [10.005, 10.01],
  ])("%s → %s", (raw, expected) => {
    expect(parseMoneyInput(raw)).toBe(expected);
  });

  it.each([[""], ["   "], ["abc"], ["-50"], ["1,2,3"], [null], [undefined], [Number.NaN], [-1], [{}]])(
    "rechaza %s",
    (raw) => {
      expect(parseMoneyInput(raw)).toBeNull();
    }
  );
});

describe("mapShiftRpcError", () => {
  it("traduce los códigos de las funciones SQL a status y mensaje", () => {
    expect(mapShiftRpcError({ message: "turno_abierto: esta caja ya tiene un turno abierto" })).toEqual({
      status: 409,
      message: "esta caja ya tiene un turno abierto",
    });
    expect(mapShiftRpcError({ message: "falta_conteo: para cerrar la caja hay que ingresar el efectivo contado" }).status).toBe(400);
    expect(mapShiftRpcError({ message: "no_supervisor: solo un supervisor puede revisar turnos" }).status).toBe(403);
  });
  it("la carrera de dos aperturas (índice único) es 409", () => {
    expect(mapShiftRpcError({ message: 'duplicate key value violates unique constraint "cash_shifts_one_open_per_register"' }).status).toBe(409);
  });
  it("cualquier otro error no filtra detalles", () => {
    expect(mapShiftRpcError({ message: "relation x does not exist" })).toEqual({ status: 500, message: "Error al procesar la operación" });
    expect(mapShiftRpcError("raro")).toEqual({ status: 500, message: "Error al procesar la operación" });
  });
});

describe("classifyDiff", () => {
  it("clasifica faltante, sobrante, cuadra y sin conteo", () => {
    expect(classifyDiff(-800)).toBe("faltante");
    expect(classifyDiff(250.5)).toBe("sobrante");
    expect(classifyDiff(0)).toBe("cuadra");
    expect(classifyDiff(0.004)).toBe("cuadra");
    expect(classifyDiff(null)).toBe("sin_conteo");
    expect(classifyDiff(undefined)).toBe("sin_conteo");
  });
});

describe("riskBadge — nunca OK sin información suficiente", () => {
  it("solo 'bajo' es OK", () => {
    expect(riskBadge("bajo", 0)).toMatchObject({ text: "OK", ok: true });
    for (const level of ["pendiente", "sin_conteo", "sin_conciliar", "medio", "alto"]) {
      expect(riskBadge(level, 0).ok).toBe(false);
    }
  });
  it("un nivel desconocido o vacío no se muestra como OK", () => {
    expect(riskBadge("nuevo_nivel").ok).toBe(false);
    expect(riskBadge(null).ok).toBe(false);
    expect(riskBadge(undefined).text).toBe("REVISAR");
  });
  it("'bajo' con una diferencia menor ya revisada se distingue de OK", () => {
    expect(riskBadge("bajo", 120)).toMatchObject({ text: "DIF. REVISADA" });
  });
});

describe("closeResult", () => {
  const base: ShiftRow = {
    id: "s1", register_id: "r1", store_id: "st", opened_by: "e1", closed_by: "e1",
    opened_at: "2026-12-22T11:00:00Z", closed_at: "2026-12-22T20:00:00Z",
    opening_cash: "5000.00", status: "closed", business_date: "2026-12-22", previous_shift_id: null,
    handover_expected: null, counted_cash: "14200.00", expected_cash: "15000.00", cash_diff: "-800.00",
    cash_sales_net: "12000.00", cash_in_total: "0", cash_out_total: "2000.00", sales_count: 30, sales_total: "40000",
    system_debit: "10000", system_credit: "0", system_mp: "3000", system_cuenta_corriente: "500",
    declared_debit: "10000", declared_credit: null, declared_mp: "2900",
    close_kind: "conteo", close_note: null, review_status: "pendiente", review_note: null, reviewed_by: null, reviewed_at: null,
  };
  it("arma el detalle que ve el cajero después de declarar el conteo", () => {
    const r = closeResult(base);
    expect(r).toMatchObject({
      opening_cash: 5000, cash_sales_net: 12000, cash_out: 2000, expected_cash: 15000,
      counted_cash: 14200, cash_diff: -800, diff_kind: "faltante", handover_diff: null,
    });
    expect(r.debit).toEqual({ system: 10000, declared: 10000, diff: 0 });
    expect(r.credit).toEqual({ system: 0, declared: null, diff: null });
    expect(r.mp).toEqual({ system: 3000, declared: 2900, diff: -100 });
  });
  it("relevo: diferencia de traspaso = fondo recibido − contado por el turno anterior", () => {
    expect(closeResult({ ...base, opening_cash: "19500", handover_expected: "20000" }).handover_diff).toBe(-500);
  });
  it("cierre administrativo: sin conteo", () => {
    const r = closeResult({ ...base, counted_cash: null, cash_diff: null, close_kind: "administrativo" });
    expect(r.diff_kind).toBe("sin_conteo");
    expect(r.counted_cash).toBeNull();
  });
});
