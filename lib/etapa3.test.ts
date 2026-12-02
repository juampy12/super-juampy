// Etapa 3: sucursales (Av. San Martín / Alberdi), compras juntas o separadas y contenido de cajas en el dictado.
import { vi } from "vitest";
vi.mock("server-only", () => ({}));
import { describe, expect, it } from "vitest";
import { aplicarLocal } from "./aplicar";
import { calcularCompra, resumirJornada, variacionMismoProveedor } from "./calculos";
import { aOperaciones } from "./cliente/acciones";
import type { Accion } from "./dictado";
import { cantidadParaLista, partesDeCompra, renglonCompatible, textoParaWhatsApp, textoRepartoWhatsApp } from "./lista";
import { sanear } from "./server/dictado";
import { agruparPorProducto, itemsDeSucursal } from "./sucursales";
import type { Estado, Item, Precio } from "./tipos";

const PROD = "11111111-1111-4111-8111-111111111111";

function item(p: Partial<Item>): Item {
  return {
    id: "item-" + Math.random(), producto_id: PROD, nombre: "Coca-Cola", marca: "Coca-Cola", presentacion: "500 ml", unidad: "caja",
    cantidad: 5, cantidad_comprada: 0, observaciones: null, estado: "pendiente", agregado_por: "dueno", orden: 1, sucursal: "san_martin",
    unidades_por_bulto: null, created_at: "", updated_at: "", ...p,
  };
}

function reg(p: Partial<Precio> & { precio_neto: number }): Precio {
  const cantidad = p.cantidad ?? 1;
  const c = calcularCompra({ cantidad, unidad: p.unidad ?? "caja", unidades_por_bulto: p.unidades_por_bulto ?? null, precio_unidad_compra: p.precio_neto, descuento_pct: 0 });
  return {
    id: "r-" + Math.random(), producto_id: PROD, proveedor_id: "A", item_id: null, jornada_id: "J", fecha: "2026-12-02T10:00:00Z", cantidad,
    unidad: "caja", unidades_por_bulto: null, precio_unidad_compra: p.precio_neto, descuento_pct: 0, importe_total: c.importe_total, anulado: false,
    costo_unitario: c.costo_unitario, tipo: "compra", sucursal: null, grupo_id: null, ...p,
  };
}

const accion = (a: Partial<Accion>): Accion => ({
  tipo: "agregar", item_id: null, producto_catalogo_id: null, nombre: null, marca: null, presentacion: null, unidad: null, cantidad: null,
  unidades_por_bulto: null, observaciones: null, duda: null, opciones: [], ...a,
});

describe("lista por sucursal", () => {
  const sm = item({ id: "sm", sucursal: "san_martin", cantidad: 10 });
  const al = item({ id: "al", sucursal: "alberdi", cantidad: 5 });
  const viejo = item({ id: "viejo", sucursal: null, nombre: "Aceite", producto_id: null, marca: null, presentacion: null });

  it("cada sucursal ve lo suyo (y los renglones viejos sin sucursal, para poder asignarlos)", () => {
    expect(itemsDeSucursal([sm, al, viejo], "san_martin").map((i) => i.id)).toEqual(["sm", "viejo"]);
    expect(itemsDeSucursal([sm, al, viejo], "alberdi").map((i) => i.id)).toEqual(["al", "viejo"]);
    expect(itemsDeSucursal([sm, al, viejo], "ambas")).toHaveLength(3);
  });

  it("compra en conjunto: el mismo producto y unidad de las dos sucursales queda en UN renglón", () => {
    const g = agruparPorProducto([al, sm]);
    expect(g).toHaveLength(1);
    expect(g[0].items.map((i) => i.sucursal)).toEqual(["san_martin", "alberdi"]); // siempre en el mismo orden
  });

  it("no junta unidades distintas, contenidos distintos ni dos renglones de la misma sucursal", () => {
    expect(agruparPorProducto([sm, item({ sucursal: "alberdi", unidad: "botella" })])).toHaveLength(2);
    expect(agruparPorProducto([item({ sucursal: "san_martin", unidades_por_bulto: 12 }), item({ sucursal: "alberdi", unidades_por_bulto: 6 })])).toHaveLength(2);
    expect(agruparPorProducto([sm, item({ sucursal: "san_martin" })])).toHaveLength(2);
    // con un renglón repetido en San Martín, Alberdi se junta con uno solo
    const tres = agruparPorProducto([sm, item({ id: "sm2", sucursal: "san_martin" }), al]);
    expect(tres).toHaveLength(2);
    expect(tres.find((x) => x.items.length === 2)?.items.map((i) => i.id)).toEqual(["sm", "al"]);
  });

  it("dictar para Alberdi no suma a lo de San Martín: anota un renglón nuevo para Alberdi", () => {
    const ops = aOperaciones([accion({ nombre: "Coca-Cola", marca: "Coca-Cola", presentacion: "500 ml", unidad: "caja", cantidad: 3, producto_catalogo_id: PROD })], [sm], [], "dueno", "alberdi");
    expect(ops).toHaveLength(1);
    expect(ops[0].tipo).toBe("item.upsert");
    expect((ops[0].datos as Partial<Item>).sucursal).toBe("alberdi");
  });

  it("dictar para San Martín sí suma al renglón de San Martín", () => {
    const ops = aOperaciones([accion({ nombre: "Coca-Cola", marca: "Coca-Cola", presentacion: "500 ml", unidad: "caja", cantidad: 3, producto_catalogo_id: PROD })], [sm, al], [], "dueno", "san_martin");
    expect(ops).toEqual([{ tipo: "item.sumar", datos: { id: "sm", delta: 3, unidad: "caja" } }]);
  });

  it("el renglón viejo sin sucursal no recibe sumas de un dictado nuevo", () => {
    const ops = aOperaciones([accion({ nombre: "Aceite", unidad: "caja", cantidad: 1 })], [viejo], [], "dueno", "alberdi");
    expect(ops[0].tipo).toBe("item.upsert");
  });

  it("WhatsApp: la lista sale separada por sucursal", () => {
    const t = textoParaWhatsApp([sm, al]);
    expect(t).toContain("*AV. SAN MARTÍN*");
    expect(t).toContain("*ALBERDI*");
    expect(t.indexOf("10 cajas")).toBeLessThan(t.indexOf("*ALBERDI*"));
    const solo = textoParaWhatsApp([al]);
    expect(solo).toContain("Super Juampy · Alberdi");
    expect(solo).not.toContain("SAN MARTÍN");
  });
});

describe("contenido de cajas (\"2 cajas de 12\")", () => {
  it("el dictado guarda 'de 12' como dato y lo pasa al renglón", () => {
    const ops = aOperaciones([accion({ nombre: "Coca-Cola", unidad: "caja", cantidad: 2, unidades_por_bulto: 12 })], [], [], "dueno", "san_martin");
    expect((ops[0].datos as Partial<Item>).unidades_por_bulto).toBe(12);
  });

  it("sanear descarta contenidos sin sentido (kilos, docenas, unidades sueltas)", () => {
    const r = sanear(
      {
        transcripcion: "",
        aviso: null,
        acciones: [
          accion({ nombre: "Coca", unidad: "cajas", cantidad: 2, unidades_por_bulto: 12 }),
          accion({ nombre: "Azúcar", unidad: "bulto", cantidad: 1, unidades_por_bulto: 10, presentacion: "10 kg" }),
          accion({ nombre: "Pan rallado", unidad: "kilos", cantidad: 5, unidades_por_bulto: 5 }),
          accion({ nombre: "Huevos", unidad: "docena", cantidad: 2, unidades_por_bulto: 12 }),
          accion({ nombre: "Alfajor", unidad: "unidades", cantidad: 24, unidades_por_bulto: 24 }),
        ],
      },
      [],
      [],
    );
    expect(r.acciones.map((a) => a.unidades_por_bulto)).toEqual([12, 10, null, null, null]);
  });

  it("no suma cajas de 12 con cajas de 6", () => {
    const x12 = item({ unidades_por_bulto: 12 });
    expect(renglonCompatible([x12], { producto_id: PROD, nombre: "Coca-Cola", unidad: "caja", unidades_por_bulto: 6 })).toBeUndefined();
    expect(renglonCompatible([x12], { producto_id: PROD, nombre: "Coca-Cola", unidad: "caja", unidades_por_bulto: 12 })).toBe(x12);
    expect(renglonCompatible([x12], { producto_id: PROD, nombre: "Coca-Cola", unidad: "caja" })).toBe(x12); // sin decir contenido: mismo renglón
  });

  it("con el contenido anotado, comprar en botellas o en cajas de otro tamaño descuenta bien", () => {
    const x12 = item({ unidades_por_bulto: 12, cantidad: 2 });
    expect(cantidadParaLista({ item: x12, cantidad: 24, unidad: "botella", unidades_por_bulto: null })).toBe(2);
    expect(cantidadParaLista({ item: x12, cantidad: 4, unidad: "caja", unidades_por_bulto: 6 })).toBe(2);
    expect(cantidadParaLista({ item: x12, cantidad: 2, unidad: "caja", unidades_por_bulto: 12 })).toBe(2);
    // sin contenido anotado: no inventa
    expect(cantidadParaLista({ item: item({}), cantidad: 24, unidad: "botella", unidades_por_bulto: null })).toBeNull();
  });
});

describe("compra repartida entre las dos sucursales", () => {
  const sm = item({ id: "sm", sucursal: "san_martin", cantidad: 10 });
  const al = item({ id: "al", sucursal: "alberdi", cantidad: 5 });

  it("una compra, cada sucursal descuenta lo suyo", () => {
    const p = partesDeCompra({ partes: [{ item: sm, cantidad: 10 }, { item: al, cantidad: 3 }], unidad: "caja", unidades_por_bulto: null });
    expect(p).toEqual([
      { item_id: "sm", cantidad: 10, cantidad_lista: 10 },
      { item_id: "al", cantidad: 3, cantidad_lista: 3 },
    ]);
    // la parte en 0 no se registra
    expect(partesDeCompra({ partes: [{ item: sm, cantidad: 10 }, { item: al, cantidad: 0 }], unidad: "caja", unidades_por_bulto: null })).toHaveLength(1);
    // en otra unidad sin equivalencia: hay que preguntar (undefined) salvo que el comprador diga cuánto cubre
    const q = partesDeCompra({ partes: [{ item: sm, cantidad: 24 }, { item: al, cantidad: 12, cubre: 1 }], unidad: "botella", unidades_por_bulto: null });
    expect(q.map((x) => x.cantidad_lista)).toEqual([undefined, 1]);
  });

  it("en el celular, cada parte queda marcada con la sucursal del renglón", () => {
    const e: Estado = { rol: "comprador", items: [sm, al], productos: [], proveedores: [], precios: [], consultas: [], jornada: null, servidor_at: "", realtime: null };
    const base = { producto_id: PROD, nombre: "Coca-Cola", marca: null, presentacion: null, proveedor_id: "A", proveedor_nombre: "A", unidad: "caja", unidades_por_bulto: null, precio_unidad_compra: 1000, descuento_pct: 0, fecha: "2026-12-02T10:00:00Z", grupo_id: "G" };
    let s = aplicarLocal(e, { id: "o1", ts: 1, tipo: "precio.registrar", datos: { ...base, id: "p1", item_id: "sm", cantidad: 10, cantidad_lista: 10 } });
    s = aplicarLocal(s, { id: "o2", ts: 2, tipo: "precio.registrar", datos: { ...base, id: "p2", item_id: "al", cantidad: 3, cantidad_lista: 3 } });
    expect(s.precios.map((p) => [p.sucursal, p.importe_total, p.grupo_id])).toEqual([
      ["alberdi", 3000, "G"],
      ["san_martin", 10000, "G"],
    ]);
    expect(s.items.map((i) => [i.id, i.estado, i.cantidad_comprada])).toEqual([
      ["sm", "comprado", 10],
      ["al", "parcial", 3],
    ]);
  });

  it("la variación compara contra la compra ANTERIOR, no contra la otra parte del mismo reparto", () => {
    const antes = reg({ precio_neto: 900, fecha: "2026-11-20T10:00:00Z", jornada_id: "VIEJA", unidades_por_bulto: 12 });
    const a = reg({ precio_neto: 1000, cantidad: 10, sucursal: "san_martin", grupo_id: "G", id: "a", unidades_por_bulto: 12 });
    const b = reg({ precio_neto: 1000, cantidad: 3, sucursal: "alberdi", grupo_id: "G", id: "b", unidades_por_bulto: 12 });
    const v = variacionMismoProveedor([antes, a, b], PROD, b);
    expect(v.tendencia).toBe("sube");
    expect(v.valor_anterior).toBe(900);
  });

  it("resumen: total por sucursal, reparto y la compra repartida cuenta una sola vez", () => {
    const antes = reg({ precio_neto: 900, fecha: "2026-11-20T10:00:00Z", jornada_id: "VIEJA", unidades_por_bulto: 12 });
    const a = reg({ precio_neto: 1000, cantidad: 10, sucursal: "san_martin", grupo_id: "G", id: "a", unidades_por_bulto: 12 });
    const b = reg({ precio_neto: 1000, cantidad: 3, sucursal: "alberdi", grupo_id: "G", id: "b", unidades_por_bulto: 12 });
    const c = reg({ precio_neto: 500, cantidad: 2, unidad: "bulto", sucursal: "alberdi", id: "c", producto_id: "AZ", proveedor_id: "B" });
    const r = resumirJornada({
      jornada_id: "J", fecha: "2026-12-02", precios: [antes, a, b, c], proveedores: [{ id: "A", nombre: "Diarco", telefono: null, notas: null, activo: true }, { id: "B", nombre: "Vital", telefono: null, notas: null, activo: true }],
      nombres: new Map([[PROD, "Coca-Cola 500 ml"], ["AZ", "Azúcar"]]), items: [],
    });
    expect(r.total).toBe(14000);
    expect(r.por_sucursal).toEqual([
      { sucursal: "san_martin", total: 10000, compras: 1 },
      { sucursal: "alberdi", total: 4000, compras: 2 },
    ]);
    expect(r.por_proveedor.find((p) => p.nombre === "Diarco")?.compras).toBe(1); // una compra repartida = 1
    expect(r.aumentaron).toBe(1); // no 2
    expect(r.reparto?.[1].productos.map((p) => `${p.cantidad} ${p.unidad} ${p.nombre}`)).toEqual(["3 caja Coca-Cola 500 ml", "2 bulto Azúcar"]);
    const wa = textoRepartoWhatsApp(r.reparto ?? []);
    expect(wa).toContain("*AV. SAN MARTÍN*\n• 10 cajas x12 Coca-Cola 500 ml");
    expect(wa).toContain("*ALBERDI*\n• 3 cajas x12 Coca-Cola 500 ml\n• 2 bultos Azúcar");
  });
});

describe("quién anotó cada cosa", () => {
  it("Daya y Dani entran directo a su sucursal; Toro elige", async () => {
    const { PERSONAS } = await import("./personas");
    const por = Object.fromEntries(PERSONAS.map((p) => [p.nombre, p.sucursal]));
    expect(por).toEqual({ Toro: null, Daya: "alberdi", Dani: "san_martin" });
  });

  it("el servidor no confía en el nombre que manda el celular", async () => {
    const { autorValido } = await import("./personas");
    expect(autorValido("dueno", "daya")).toBe("Daya");
    expect(autorValido("dueno", "toro")).toBe("Toro");
    expect(autorValido("dueno", "juampy")).toBeNull(); // el link de dueño no puede firmar como comprador
    expect(autorValido("dueno", "cualquiera")).toBeNull();
    expect(autorValido("comprador", "daya")).toBe("Juampy"); // el link de comprador siempre es Juampy
  });

  it("en el celular se ve al instante quién lo anotó y quién lo cambió", () => {
    const e: Estado = { rol: "dueno", items: [], productos: [], proveedores: [], precios: [], consultas: [], jornada: null, servidor_at: "", realtime: null };
    let s = aplicarLocal(e, { id: "o1", ts: 1, por: "daya", tipo: "item.upsert", datos: { id: "x", nombre: "Yerba", unidad: "bulto", cantidad: 2, sucursal: "alberdi" } });
    expect(s.items[0].anotado_por).toBe("Daya");
    s = aplicarLocal(s, { id: "o2", ts: 2, por: "toro", tipo: "item.sumar", datos: { id: "x", delta: 1, unidad: "bulto" } });
    expect([s.items[0].anotado_por, s.items[0].cambiado_por, s.items[0].cantidad]).toEqual(["Daya", "Toro", 3]);
  });
});
