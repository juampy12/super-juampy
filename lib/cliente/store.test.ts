// Escenario: pérdida de conexión durante el registro. La cola no pierde ni duplica cambios,
// y los rechazos del servidor quedan visibles como errores pendientes.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Estado, Op } from "../tipos";

const memoria = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memoria.get(k) ?? null,
  setItem: (k: string, v: string) => void memoria.set(k, v),
  removeItem: (k: string) => void memoria.delete(k),
});

const base: Estado = {
  rol: "comprador",
  items: [{ id: "c1", producto_id: null, nombre: "Coca", marca: null, presentacion: null, unidad: "caja", cantidad: 10, cantidad_comprada: 0, observaciones: null, estado: "pendiente", agregado_por: "dueno", orden: 1, sucursal: null, unidades_por_bulto: null, created_at: "", updated_at: "" }],
  productos: [], proveedores: [], precios: [], consultas: [], jornada: null, servidor_at: "", realtime: null,
};

let conexion = false;
const recibidas: Op[] = [];
let rechazar = false;

vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
  if (!conexion) throw new TypeError("Failed to fetch");
  if (url === "/api/ops") {
    const { ops } = JSON.parse(String(init?.body)) as { ops: Op[] };
    recibidas.push(...ops);
    return new Response(JSON.stringify({ resultados: ops.map((o) => (rechazar ? { id: o.id, ok: false, descartar: true, error: "Dato inválido" } : { id: o.id, ok: true })) }), { status: 200 });
  }
  return new Response(JSON.stringify(base), { status: 200 });
});

describe("cola sin conexión", () => {
  beforeEach(() => {
    memoria.clear();
    recibidas.length = 0;
  });

  it("guarda en el celular, reintenta al volver la conexión y no pierde el cambio", async () => {
    const store = await import("./store");
    conexion = false;
    store.encolar({ tipo: "item.sumar", datos: { id: "c1", delta: 2, unidad: "caja" } });
    await new Promise((r) => setTimeout(r, 20));
    expect(store.leer().cola).toHaveLength(1);
    expect(store.leer().online).toBe(false);
    expect(JSON.parse(memoria.get("sjc:cola:v1") ?? "[]")).toHaveLength(1); // sobrevive a cerrar la app
    const idOp = store.leer().cola[0].id;

    conexion = true;
    await store.sincronizar();
    expect(store.leer().cola).toHaveLength(0);
    expect(recibidas.map((o) => o.id)).toEqual([idOp]); // enviado una sola vez, con el mismo id
  });

  it("un rechazo del servidor queda como error pendiente hasta reintentar o descartar", async () => {
    const store = await import("./store");
    conexion = true;
    rechazar = true;
    store.encolar({ tipo: "item.upsert", datos: { id: "c1", cantidad: 3 } });
    await new Promise((r) => setTimeout(r, 30));
    await store.sincronizar();
    expect(store.leer().cola).toHaveLength(0);
    expect(store.leer().errores).toHaveLength(1);
    expect(JSON.parse(memoria.get("sjc:errores:v1") ?? "[]")).toHaveLength(1);
    const id = store.leer().errores[0].op.id;
    rechazar = false;
    store.reintentarError(id);
    await new Promise((r) => setTimeout(r, 30));
    await store.sincronizar();
    expect(store.leer().errores).toHaveLength(0);
    expect(recibidas.filter((o) => o.id === id)).toHaveLength(2); // mismo id: el servidor no lo duplica
  });
});
