// Fase 4.1 — Huella del contenido de una venta. La calcula el servidor con lo
// que llegó; la misma clave de idempotencia solo vale para la misma huella.
import { createHash } from "node:crypto";

type AnyItem = Record<string, unknown>;

const num = (v: unknown, d = 3) => {
  const n = Number(v);
  return Number.isFinite(n) ? Number(n.toFixed(d)) : 0;
};

const str = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v) : "");

export function saleRequestHash(input: { store_id: string; register_id: string; items: AnyItem[]; payment: unknown }): string {
  const items = (input.items ?? [])
    .map((it) => {
      const pid = str(it.product_id ?? it.productId ?? it.id ?? (it.product as AnyItem | undefined)?.id);
      const qty = num(it.qty ?? it.quantity ?? it.cantidad ?? 0);
      const scale = it.source === "scale_barcode" || it.line_type === "scale_barcode" || it.is_balanza === true || it.isScaleBarcode === true;
      const price = num(it.base_unit_price ?? it.unit_price ?? it.price ?? 0, 2);
      return `${pid}|${qty}|${scale ? "b" : ""}|${price}`;
    })
    .sort();
  const p = (input.payment ?? {}) as { method?: unknown; total_paid?: unknown; breakdown?: Record<string, unknown> };
  const b = p.breakdown ?? {};
  const pay = [str(p.method), num(p.total_paid, 2), ...["cash", "debit", "credit", "mp", "cuenta_corriente"].map((k) => num(b[k], 2))].join("|");
  return createHash("sha256").update([input.store_id, input.register_id, items.join(";"), pay].join("#")).digest("hex");
}
