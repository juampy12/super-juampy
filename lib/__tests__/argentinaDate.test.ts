import { expect, it } from "vitest";
import { argentinaDate } from "../argentinaDate";

it("mantiene el día argentino durante las tres primeras horas del día UTC", () => {
  expect(argentinaDate(new Date("2026-12-29T02:59:59.999Z"))).toBe("2026-12-28");
  expect(argentinaDate(new Date("2026-12-29T03:00:00.000Z"))).toBe("2026-12-29");
});
