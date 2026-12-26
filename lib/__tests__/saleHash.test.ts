import { describe, expect, it } from "vitest";
import { saleRequestHash } from "@/lib/saleHash";

const base = { store_id: "s1", register_id: "r1", items: [{ product_id: "a", qty: 2, unit_price: 100, base_unit_price: 100 }, { product_id: "b", qty: 1, unit_price: 50 }], payment: { method: "efectivo", total_paid: 300, breakdown: { cash: 300 } } };

describe("saleRequestHash (fase 4.1)", () => {
  it("misma venta = misma huella, aunque cambie el orden de las líneas o lleguen campos extra", () => {
    const h1 = saleRequestHash(base);
    const h2 = saleRequestHash({ ...base, items: [{ product_id: "b", qty: 1, unit_price: 50, name: "x" }, { product_id: "a", qty: 2, unit_price: 100, base_unit_price: 100 }] });
    expect(h1).toBe(h2);
  });
  it("otra caja, otra sucursal, otra cantidad, otro pago o otro precio → otra huella", () => {
    const h = saleRequestHash(base);
    expect(saleRequestHash({ ...base, register_id: "r2" })).not.toBe(h);
    expect(saleRequestHash({ ...base, store_id: "s2" })).not.toBe(h);
    expect(saleRequestHash({ ...base, items: [{ ...base.items[0], qty: 3 }, base.items[1]] })).not.toBe(h);
    expect(saleRequestHash({ ...base, payment: { ...base.payment, total_paid: 400, breakdown: { cash: 400 } } })).not.toBe(h);
    expect(saleRequestHash({ ...base, items: [{ ...base.items[0], base_unit_price: 90 }, base.items[1]] })).not.toBe(h);
  });
});
