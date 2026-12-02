// Pruebas obligatorias de la etapa 2: unidades, cantidades, precios, consultas, anulación y cola offline.
import { describe, expect, it } from "vitest";
import { aplicarLocal } from "./aplicar";
import {
  baseComparable,
  calcularCompra,
  calcularVariacion,
  compararProveedores,
  contenidoEnUnidades,
  convertirCantidad,
  tipoUnidad,
  variacionMismoProveedor,
} from "./calculos";
import { aOperaciones, prepararAcciones } from "./cliente/acciones";
import type { Accion } from "./dictado";
import { cantidadParaLista, renglonCompatible, textoParaWhatsApp } from "./lista";
import type { Estado, Item, Op, Precio } from "./tipos";

const PROD = "11111111-1111-4111-8111-111111111111";

function item(p: Partial<Item>): Item {
  return {
    id: "item-" + Math.random(), producto_id: PROD, nombre: "Coca-Cola", marca: "Coca-Cola", presentacion: "2 L", unidad: "caja",
    cantidad: 5, cantidad_comprada: 0, observaciones: null, estado: "pendiente", agregado_por: "dueno", orden: 1, sucursal: null, unidades_por_bulto: null, created_at: "", updated_at: "", ...p,
  };
}

function reg(p: Partial<Precio> & { precio_neto: number }): Precio {
  const c = calcularCompra({ cantidad: p.cantidad ?? 1, unidad: p.unidad ?? "caja", unidades_por_bulto: p.unidades_por_bulto ?? null, precio_unidad_compra: p.precio_neto, descuento_pct: 0 });
  return {
    id: "r-" + Math.random(), producto_id: PROD, proveedor_id: "A", item_id: null, jornada_id: null, fecha: "2026-11-01T10:00:00Z", cantidad: 1,
    unidad: "caja", unidades_por_bulto: null, precio_unidad_compra: p.precio_neto, descuento_pct: 0, importe_total: p.precio_neto, anulado: false,
    costo_unitario: c.costo_unitario, tipo: "compra", ...p,
  };
}

function estadoBase(items: Item[] = []): Estado {
  return { rol: "comprador", items, productos: [], proveedores: [], precios: [], consultas: [], jornada: null, servidor_at: "", realtime: null };
}

const accion = (a: Partial<Accion>): Accion => ({
  tipo: "agregar", item_id: null, producto_catalogo_id: null, nombre: null, marca: null, presentacion: null, unidad: null, cantidad: null,
  observaciones: null, duda: null, opciones: [], unidades_por_bulto: null, ...a,
});

describe("clases de unidad", () => {
  it("distingue agrupadas, piezas, envases y peso", () => {
    expect(tipoUnidad("cajas")).toBe("agrupada");
    expect(tipoUnidad("bulto")).toBe("agrupada");
    expect(tipoUnidad("botellas")).toBe("pieza");
    expect(tipoUnidad("paquetes")).toBe("envase");
    expect(tipoUnidad("kilos")).toBe("peso");
  });
  it("contenido solo si se conoce", () => {
    expect(contenidoEnUnidades("caja", 6)).toBe(6);
    expect(contenidoEnUnidades("bulto", null)).toBeNull();
    expect(contenidoEnUnidades("docena", null)).toBe(12);
    expect(contenidoEnUnidades("botella", null)).toBe(1);
    expect(contenidoEnUnidades("kilo", null)).toBeNull();
    expect(contenidoEnUnidades("paquete", null)).toBeNull();
  });
});

describe("Escenario: pedido de 5 cajas y después 3 botellas", () => {
  it("dictado: no suma botellas a las cajas, las anota en un renglón aparte", () => {
    const cajas = item({ id: "c1", cantidad: 5, unidad: "caja" });
    const acc = prepararAcciones([accion({ tipo: "sumar", item_id: "c1", nombre: "Coca-Cola", cantidad: 3, unidad: "botellas" })], [cajas]);
    expect(acc[0].tipo).toBe("agregar");
    const ops = aOperaciones(acc, [cajas], [], "dueno");
    expect(ops).toHaveLength(1);
    expect(ops[0].tipo).toBe("item.upsert");
    const d = (ops[0] as Extract<Op, { tipo: "item.upsert" }>).datos;
    expect(d.unidad).toBe("botella");
    expect(d.cantidad).toBe(3);
  });
  it("agregar 3 botellas cuando hay 5 cajas: renglón nuevo, pero 2 cajas más sí se suman", () => {
    const cajas = item({ id: "c1", cantidad: 5, unidad: "caja" });
    const ops = aOperaciones(
      [accion({ nombre: "Coca-Cola", marca: "Coca-Cola", presentacion: "2 L", cantidad: 3, unidad: "botella" }), accion({ nombre: "Coca-Cola", marca: "Coca-Cola", presentacion: "2 L", cantidad: 2, unidad: "caja" })],
      [cajas], [], "dueno",
    );
    expect(ops.map((o) => o.tipo)).toEqual(["item.upsert", "item.sumar"]);
    expect((ops[1] as Extract<Op, { tipo: "item.sumar" }>).datos).toMatchObject({ id: "c1", delta: 2, unidad: "caja" });
  });
  it("restar o cambiar la cantidad en otra unidad queda bloqueado (no se convierte sin equivalencia)", () => {
    const cajas = item({ id: "c1", cantidad: 5, unidad: "caja" });
    const acc = prepararAcciones([accion({ tipo: "cambiar_cantidad", item_id: "c1", cantidad: 3, unidad: "botella" })], [cajas]);
    expect(acc[0]._conflicto).toBeTruthy();
    expect(aOperaciones(acc, [cajas], [], "dueno")).toHaveLength(0);
  });
  it("renglonCompatible exige misma unidad", () => {
    const cajas = item({ id: "c1", unidad: "caja" });
    expect(renglonCompatible([cajas], { nombre: "Coca-Cola", marca: "Coca-Cola", presentacion: "2 L", unidad: "botella" })).toBeUndefined();
    expect(renglonCompatible([cajas], { nombre: "Coca-Cola", marca: "Coca-Cola", presentacion: "2 L", unidad: "cajas" })?.id).toBe("c1");
    // kilos con paquetes nunca
    const kilos = item({ id: "k", nombre: "Yerba", marca: null, presentacion: null, producto_id: null, unidad: "kilo" });
    expect(renglonCompatible([kilos], { nombre: "Yerba", unidad: "paquete" })).toBeUndefined();
  });
  it("el estado local tampoco suma en otra unidad", () => {
    const cajas = item({ id: "c1", cantidad: 5, unidad: "caja" });
    const e = aplicarLocal(estadoBase([cajas]), { id: "o1", ts: 1, tipo: "item.sumar", datos: { id: "c1", delta: 3, unidad: "botella" } });
    expect(e.items[0].cantidad).toBe(5);
  });
});

describe("Escenario: compra parcial con diferentes unidades", () => {
  it("24 botellas cubren 4 cajas de 6 (equivalencia comprobada)", () => {
    expect(cantidadParaLista({ item: { unidad: "caja" }, producto: { unidad_compra: "caja", unidades_por_bulto: 6 }, cantidad: 24, unidad: "botella", unidades_por_bulto: null })).toBe(4);
  });
  it("comprar en cajas x12 un renglón pedido en unidades: 2 cajas = 24 unidades", () => {
    expect(cantidadParaLista({ item: { unidad: "unidad" }, cantidad: 2, unidad: "caja", unidades_por_bulto: 12 })).toBe(24);
  });
  it("sin equivalencia devuelve null (hay que preguntar)", () => {
    expect(cantidadParaLista({ item: { unidad: "caja" }, producto: null, cantidad: 24, unidad: "botella", unidades_por_bulto: null })).toBeNull();
    expect(cantidadParaLista({ item: { unidad: "bulto" }, cantidad: 3, unidad: "paquete", unidades_por_bulto: null })).toBeNull();
    expect(cantidadParaLista({ item: { unidad: "kilo" }, cantidad: 3, unidad: "paquete", unidades_por_bulto: null })).toBeNull();
    expect(convertirCantidad(2, { unidad: "kilo", unidades_por_bulto: null }, { unidad: "unidad", unidades_por_bulto: null })).toBeNull();
  });
  it("misma unidad: descuenta lo comprado", () => {
    expect(cantidadParaLista({ item: { unidad: "caja" }, cantidad: 3, unidad: "cajas", unidades_por_bulto: 6 })).toBe(3);
  });
  it("la compra descuenta del renglón lo convertido, no la cantidad cruda", () => {
    const cajas = item({ id: "c1", cantidad: 10, unidad: "caja" });
    const op: Op = {
      id: "o", ts: 1, tipo: "precio.registrar",
      datos: { id: "p1", item_id: "c1", producto_id: PROD, nombre: "Coca-Cola", marca: null, presentacion: null, proveedor_id: "A", proveedor_nombre: "A", cantidad: 24, unidad: "botella", unidades_por_bulto: null, precio_unidad_compra: 3500, descuento_pct: 0, fecha: "2026-11-30T10:00:00Z", cantidad_lista: 4 },
    };
    const e = aplicarLocal(estadoBase([cajas]), op);
    expect(e.items[0].cantidad_comprada).toBe(4);
    expect(e.items[0].estado).toBe("parcial");
    expect(e.precios[0].importe_total).toBe(84000);
  });
  it("si el comprador elige no descontar, la lista no cambia pero el gasto sí", () => {
    const cajas = item({ id: "c1", cantidad: 10, unidad: "caja" });
    const op: Op = {
      id: "o", ts: 1, tipo: "precio.registrar",
      datos: { id: "p1", item_id: "c1", producto_id: PROD, nombre: "Coca-Cola", marca: null, presentacion: null, proveedor_id: "A", proveedor_nombre: "A", cantidad: 2, unidad: "bulto", unidades_por_bulto: null, precio_unidad_compra: 1000, descuento_pct: 0, fecha: "2026-11-30T10:00:00Z", cantidad_lista: null },
    };
    const e = aplicarLocal(estadoBase([cajas]), op);
    expect(e.items[0].cantidad_comprada).toBe(0);
    expect(e.precios[0].importe_total).toBe(2000);
  });
});

describe("Escenario: comparación de cajas de 6 y de 12", () => {
  it("compara por unidad: caja x12 a $24.000 = caja x6 a $12.000", () => {
    const x6 = reg({ precio_neto: 12000, unidades_por_bulto: 6 });
    const x12 = calcularCompra({ cantidad: 1, unidad: "caja", unidades_por_bulto: 12, precio_unidad_compra: 24000, descuento_pct: 0 });
    const v = calcularVariacion({ ...x12, unidad: "caja", unidades_por_bulto: 12 }, x6);
    expect(v.base).toBe("unidad");
    expect(v.tendencia).toBe("igual");
  });
  it("caja x12 a $26.400 contra caja x6 a $12.000 = +10% por unidad", () => {
    const x6 = reg({ precio_neto: 12000, unidades_por_bulto: 6 });
    const x12 = calcularCompra({ cantidad: 1, unidad: "caja", unidades_por_bulto: 12, precio_unidad_compra: 26400, descuento_pct: 0 });
    const v = calcularVariacion({ ...x12, unidad: "caja", unidades_por_bulto: 12 }, x6);
    expect(v.pct).toBe(10);
    expect(v.diferencia).toBe(200);
  });
});

describe("Escenario: bultos de contenido desconocido", () => {
  it("dos bultos sin contenido no se comparan", () => {
    const a = reg({ precio_neto: 30000, unidad: "bulto" });
    const b = reg({ precio_neto: 33000, unidad: "bulto" });
    expect(baseComparable(a, b)).toBeNull();
    const v = calcularVariacion(b, a);
    expect(v.tendencia).toBe("nuevo");
    expect(v.no_comparable).toBe(true);
  });
  it("con contenido conocido sí", () => {
    expect(baseComparable(reg({ precio_neto: 1, unidad: "bulto", unidades_por_bulto: 10 }), reg({ precio_neto: 1, unidad: "bulto", unidades_por_bulto: 10 }))).toBe("bulto");
  });
  it("kilos nunca contra unidades; paquetes solo contra paquetes", () => {
    expect(baseComparable(reg({ precio_neto: 100, unidad: "kilo" }), reg({ precio_neto: 100, unidad: "unidad" }))).toBeNull();
    expect(baseComparable(reg({ precio_neto: 100, unidad: "paquete" }), reg({ precio_neto: 100, unidad: "unidad" }))).toBeNull();
    expect(baseComparable(reg({ precio_neto: 100, unidad: "paquete" }), reg({ precio_neto: 110, unidad: "paquete" }))).toBe("bulto");
    expect(baseComparable(reg({ precio_neto: 100, unidad: "kilo" }), reg({ precio_neto: 110, unidad: "kilo" }))).toBe("bulto");
  });
});

describe("Escenario: cambio de proveedor durante la jornada", () => {
  it("la variación histórica es del mismo proveedor; la comparación entre proveedores va aparte", () => {
    const precios = [
      reg({ id: "a1", proveedor_id: "A", precio_neto: 20000, unidades_por_bulto: 6, fecha: "2026-11-01T10:00:00Z" }),
      reg({ id: "b1", proveedor_id: "B", precio_neto: 21000, unidades_por_bulto: 6, fecha: "2026-11-15T10:00:00Z" }),
    ];
    const nueva = { ...reg({ proveedor_id: "A", precio_neto: 22000, unidades_por_bulto: 6, fecha: "2026-11-30T10:00:00Z" }), id: "a2" };
    const v = variacionMismoProveedor(precios, PROD, nueva);
    expect(v.anterior?.id).toBe("a1");
    expect(v.pct).toBe(10);
    const comp = compararProveedores(precios.filter((p) => p.proveedor_id !== "A"), PROD, nueva);
    expect(comp[0].proveedor_id).toBe("B");
    expect(comp[0].valor).toBe(21000);
  });
});

describe("Escenario: precio consultado sin comprar", () => {
  it("no suma gastos ni toca la lista, pero aparece en la comparación", () => {
    const cajas = item({ id: "c1", cantidad: 10 });
    const e = aplicarLocal(estadoBase([cajas]), {
      id: "o", ts: 1, tipo: "consulta.registrar",
      datos: { id: "q1", item_id: "c1", producto_id: PROD, nombre: "Coca-Cola", marca: null, presentacion: null, proveedor_id: "C", proveedor_nombre: "C", unidad: "caja", unidades_por_bulto: 6, precio_unidad_compra: 19000, descuento_pct: 0, fecha: "2026-11-30T10:00:00Z", notas: null },
    });
    expect(e.precios).toHaveLength(0);
    expect(e.items[0].cantidad_comprada).toBe(0);
    expect(e.jornada).toBeNull();
    expect(e.consultas[0].tipo).toBe("consulta");
    const comp = compararProveedores([...e.precios, ...e.consultas], PROD, reg({ precio_neto: 20000, unidades_por_bulto: 6 }));
    expect(comp[0].registro.tipo).toBe("consulta");
    // y no cuenta como "anterior" para la variación de compras
    const v = variacionMismoProveedor(e.consultas, PROD, { ...reg({ proveedor_id: "C", precio_neto: 20000, unidades_por_bulto: 6 }) });
    expect(v.anterior).toBeNull();
  });
});

describe("Escenario: anulación de una compra", () => {
  it("devuelve al renglón exactamente lo que había descontado", () => {
    const cajas = item({ id: "c1", cantidad: 10 });
    let e = aplicarLocal(estadoBase([cajas]), {
      id: "o", ts: 1, tipo: "precio.registrar",
      datos: { id: "p1", item_id: "c1", producto_id: PROD, nombre: "Coca-Cola", marca: null, presentacion: null, proveedor_id: "A", proveedor_nombre: "A", cantidad: 12, unidad: "botella", unidades_por_bulto: null, precio_unidad_compra: 3500, descuento_pct: 0, fecha: "2026-11-30T10:00:00Z", cantidad_lista: 2 },
    });
    expect(e.items[0].cantidad_comprada).toBe(2);
    e = aplicarLocal(e, { id: "o2", ts: 2, tipo: "precio.anular", datos: { id: "p1" } });
    expect(e.items[0].cantidad_comprada).toBe(0);
    expect(e.items[0].estado).toBe("pendiente");
    expect(e.precios[0].anulado).toBe(true);
  });
});

describe("Escenario: modificación simultánea (dos celulares)", () => {
  it("las sumas son conmutativas y los cambios de campos no se pisan", () => {
    const base = estadoBase([item({ id: "c1", cantidad: 10 })]);
    const opA: Op = { id: "a", ts: 1, tipo: "item.sumar", datos: { id: "c1", delta: 5, unidad: "caja" } };
    const opB: Op = { id: "b", ts: 2, tipo: "item.sumar", datos: { id: "c1", delta: 3, unidad: "caja" } };
    const obs: Op = { id: "c", ts: 3, tipo: "item.upsert", datos: { id: "c1", observaciones: "frías" } };
    const ab = [opA, opB, obs].reduce(aplicarLocal, base);
    const ba = [obs, opB, opA].reduce(aplicarLocal, base);
    expect(ab.items[0].cantidad).toBe(18);
    expect(ba.items[0].cantidad).toBe(18);
    expect(ab.items[0].observaciones).toBe("frías");
  });
});

describe("Compartir por WhatsApp", () => {
  it("arma un texto con lo que falta y lo comprado", () => {
    const t = textoParaWhatsApp([item({ cantidad: 10, observaciones: "frías" }), item({ nombre: "Azúcar", marca: null, presentacion: null, unidad: "bulto", estado: "comprado", cantidad: 5 })], new Date("2026-11-30T15:00:00Z"));
    expect(t).toContain("*Lista de compras Super Juampy* (30/11)");
    expect(t).toContain("• 10 cajas Coca-Cola 2 L — frías");
    expect(t).toContain("✓ 5 bultos Azúcar");
  });
});
