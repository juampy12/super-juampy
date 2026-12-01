import { describe, expect, it } from "vitest";
import {
  calcularCompra,
  calcularVariacion,
  claveProducto,
  compararProveedores,
  estadoTrasCompra,
  normalizarUnidad,
  parseNumeroAR,
  pesos,
  porcentaje,
  precioAnterior,
  resumirJornada,
} from "./calculos";
import type { Item, Precio } from "./tipos";

function precio(p: Partial<Precio> & Pick<Precio, "id" | "proveedor_id" | "precio_neto">): Precio {
  return {
    producto_id: "coca",
    item_id: null,
    jornada_id: null,
    fecha: "2026-11-01T10:00:00Z",
    cantidad: 1,
    unidad: "caja",
    unidades_por_bulto: 6,
    precio_unidad_compra: p.precio_neto,
    descuento_pct: 0,
    importe_total: p.precio_neto,
    costo_unitario: p.unidades_por_bulto === null ? null : p.precio_neto / (p.unidades_por_bulto ?? 6),
    anulado: false,
    ...p,
  };
}

describe("normalización", () => {
  it("unifica claves de producto", () => {
    expect(claveProducto("Coca-Cola", "Coca Cola", "2 litros")).toBe(claveProducto("coca cola", "coca-cola", "2L"));
    expect(claveProducto("Aceite", "Natura", "1,5 L")).toBe(claveProducto("aceite", "natura", "1.5 lts"));
    expect(claveProducto("Harina", "Favorita", "000")).not.toBe(claveProducto("Harina", "Favorita", "0000"));
  });
  it("normaliza unidades comerciales", () => {
    expect(normalizarUnidad("Cajas")).toBe("caja");
    expect(normalizarUnidad("bultos")).toBe("bulto");
    expect(normalizarUnidad("cajones")).toBe("cajon");
    expect(normalizarUnidad("kilos")).toBe("kilo");
    expect(normalizarUnidad("docenas")).toBe("docena");
    expect(normalizarUnidad("")).toBeNull();
  });
  it("lee números argentinos", () => {
    expect(parseNumeroAR("22.000")).toBe(22000);
    expect(parseNumeroAR("$ 22.000,50")).toBe(22000.5);
    expect(parseNumeroAR("1500")).toBe(1500);
    expect(parseNumeroAR("1.5")).toBe(1.5);
    expect(parseNumeroAR("1.234.567")).toBe(1234567);
    expect(parseNumeroAR("abc")).toBeNull();
  });
  it("formatea pesos y porcentajes", () => {
    expect(pesos(22000).replace(/\s/g, " ")).toMatch(/\$ ?22\.000/);
    expect(porcentaje(10)).toBe("+10%");
    expect(porcentaje(-2.5)).toBe("−2,5%");
  });
});

describe("cálculo de compra", () => {
  it("calcula total, neto y costo unitario", () => {
    const r = calcularCompra({ cantidad: 10, unidad: "caja", unidades_por_bulto: 6, precio_unidad_compra: 22000, descuento_pct: 0 });
    expect(r.importe_total).toBe(220000);
    expect(r.costo_unitario).toBeCloseTo(3666.6667, 3);
  });
  it("aplica descuento", () => {
    const r = calcularCompra({ cantidad: 2, unidad: "bulto", unidades_por_bulto: null, precio_unidad_compra: 10000, descuento_pct: 5 });
    expect(r.precio_neto).toBe(9500);
    expect(r.importe_total).toBe(19000);
    expect(r.costo_unitario).toBeNull();
  });
  it("unidad suelta usa el precio como costo unitario", () => {
    expect(calcularCompra({ cantidad: 3, unidad: "kilos", unidades_por_bulto: null, precio_unidad_compra: 800, descuento_pct: 0 }).costo_unitario).toBe(800);
  });
});

describe("variaciones", () => {
  it("ejemplo del enunciado: 20.000 → 22.000 = +10%", () => {
    const ant = precio({ id: "a", proveedor_id: "A", precio_neto: 20000 });
    const v = calcularVariacion({ precio_neto: 22000, costo_unitario: 22000 / 6, unidad: "caja", unidades_por_bulto: 6 }, ant);
    expect(v.tendencia).toBe("sube");
    expect(v.pct).toBe(10);
    expect(v.diferencia).toBe(2000);
    expect(v.base).toBe("bulto");
  });
  it("usa costo unitario cuando cambia la cantidad por bulto", () => {
    const ant = precio({ id: "a", proveedor_id: "A", precio_neto: 12000, unidades_por_bulto: 6, costo_unitario: 2000 });
    // ahora caja de 8 a 16.000 => 2.000 por unidad: mismo precio
    const v = calcularVariacion({ precio_neto: 16000, costo_unitario: 2000, unidad: "caja", unidades_por_bulto: 8 }, ant);
    expect(v.tendencia).toBe("igual");
    expect(v.base).toBe("unidad");
  });
  it("no compara presentaciones distintas sin datos por unidad", () => {
    const ant = precio({ id: "a", proveedor_id: "A", precio_neto: 5000, unidad: "bulto", unidades_por_bulto: null, costo_unitario: null });
    const v = calcularVariacion({ precio_neto: 900, costo_unitario: null, unidad: "paquete", unidades_por_bulto: null }, ant);
    expect(v.tendencia).toBe("nuevo");
    expect(v.base).toBeNull();
  });
  it("primera compra registrada", () => {
    const v = calcularVariacion({ precio_neto: 100, costo_unitario: null, unidad: "caja", unidades_por_bulto: null }, null);
    expect(v.tendencia).toBe("nuevo");
    expect(v.anterior).toBeNull();
  });
  it("baja y sin cambio", () => {
    const ant = precio({ id: "a", proveedor_id: "A", precio_neto: 20000 });
    expect(calcularVariacion({ precio_neto: 19000, costo_unitario: 19000 / 6, unidad: "caja", unidades_por_bulto: 6 }, ant).tendencia).toBe("baja");
    expect(calcularVariacion({ precio_neto: 20000, costo_unitario: 20000 / 6, unidad: "caja", unidades_por_bulto: 6 }, ant).tendencia).toBe("igual");
  });
  it("precio anterior ignora anulados y registros posteriores", () => {
    const lista = [
      precio({ id: "1", proveedor_id: "A", precio_neto: 18000, fecha: "2026-10-01T10:00:00Z" }),
      precio({ id: "2", proveedor_id: "B", precio_neto: 20000, fecha: "2026-10-15T10:00:00Z" }),
      precio({ id: "3", proveedor_id: "A", precio_neto: 99999, fecha: "2026-10-20T10:00:00Z", anulado: true }),
      precio({ id: "4", proveedor_id: "A", precio_neto: 22000, fecha: "2026-11-01T10:00:00Z" }),
    ];
    const act = lista[3];
    expect(precioAnterior(lista, "coca", act)?.id).toBe("2");
  });
});

describe("comparador de proveedores", () => {
  it("destaca el menor precio y calcula diferencias", () => {
    const lista = [
      precio({ id: "1", proveedor_id: "A", precio_neto: 22000, fecha: "2026-11-01T10:00:00Z" }),
      precio({ id: "2", proveedor_id: "B", precio_neto: 20500, fecha: "2026-11-02T10:00:00Z" }),
      precio({ id: "3", proveedor_id: "C", precio_neto: 21300, fecha: "2026-11-03T10:00:00Z" }),
      precio({ id: "0", proveedor_id: "B", precio_neto: 15000, fecha: "2026-01-01T10:00:00Z" }), // viejo de B, no cuenta
    ];
    const f = compararProveedores(lista, "coca");
    expect(f.map((x) => x.proveedor_id)).toEqual(["B", "C", "A"]);
    expect(f[0].es_minimo).toBe(true);
    expect(f[2].diferencia_vs_minimo).toBe(1500);
  });
});

describe("estado de ítems", () => {
  it("parcial y comprado", () => {
    expect(estadoTrasCompra(10, 4)).toBe("parcial");
    expect(estadoTrasCompra(10, 10)).toBe("comprado");
    expect(estadoTrasCompra(10, 12)).toBe("comprado");
    expect(estadoTrasCompra(10, 0)).toBe("pendiente");
  });
});

describe("resumen de jornada", () => {
  it("totales por proveedor y diferencia comparable", () => {
    const previos = [precio({ id: "p1", proveedor_id: "A", precio_neto: 20000, fecha: "2026-11-01T10:00:00Z" })];
    const hoy = [
      precio({ id: "h1", proveedor_id: "A", precio_neto: 22000, cantidad: 10, importe_total: 220000, jornada_id: "J", fecha: "2026-11-30T10:00:00Z" }),
      precio({ id: "h2", producto_id: "azucar", proveedor_id: "B", precio_neto: 30000, cantidad: 5, importe_total: 150000, unidad: "bulto", unidades_por_bulto: null, costo_unitario: null, jornada_id: "J", fecha: "2026-11-30T11:00:00Z" }),
    ];
    const items: Item[] = [];
    const r = resumirJornada({
      jornada_id: "J",
      fecha: "2026-11-30",
      precios: [...previos, ...hoy],
      proveedores: [
        { id: "A", nombre: "Mayorista A", telefono: null, notas: null, activo: true },
        { id: "B", nombre: "Mayorista B", telefono: null, notas: null, activo: true },
      ],
      nombres: new Map([["coca", "Coca-Cola 2 L"], ["azucar", "Azúcar"]]),
      items,
    });
    expect(r.total).toBe(370000);
    expect(r.por_proveedor[0]).toMatchObject({ nombre: "Mayorista A", total: 220000 });
    expect(r.aumentaron).toBe(1);
    expect(r.nuevos).toBe(1);
    // 10 cajas x 2.000 = 20.000
    expect(r.diferencia_total).toBeCloseTo(20000, 0);
  });
});

describe("resumen: dos compras del mismo producto en la misma jornada, distinto proveedor", () => {
  it("cada una se compara con su propio proveedor y aparte se informa el mejor de otro", () => {
    const hoy = [
      precio({ id: "a", proveedor_id: "A", precio_neto: 20000, cantidad: 10, importe_total: 200000, jornada_id: "J", fecha: "2026-11-30T10:00:00Z" }),
      precio({ id: "b", proveedor_id: "B", precio_neto: 22000, cantidad: 1, importe_total: 22000, jornada_id: "J", fecha: "2026-11-30T11:00:00Z" }),
    ];
    const r = resumirJornada({
      jornada_id: "J", fecha: "2026-11-30", precios: hoy, nombres: new Map(), items: [],
      proveedores: [{ id: "A", nombre: "Mayorista A", telefono: null, notas: null, activo: true }, { id: "B", nombre: "Mayorista B", telefono: null, notas: null, activo: true }],
    });
    expect(r.nuevos).toBe(2); // primera compra en cada proveedor
    expect(r.productos[1].mejor_otro?.proveedor).toBe("Mayorista A");
    expect(r.productos[1].mejor_otro?.diferencia_pct).toBe(10); // B pagó 10% más que A
  });
});
