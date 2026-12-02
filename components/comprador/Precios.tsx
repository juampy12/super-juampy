"use client";
import { useEffect, useMemo, useState } from "react";
import {
  baseComparable,
  compararProveedores,
  etiquetaUnidad,
  historialProducto,
  nombreCompleto,
  normalizarTexto,
  numero,
  pesos,
  porcentaje,
  variacionMismoProveedor,
} from "@/lib/calculos";
import { useApp } from "@/lib/cliente/store";
import type { Precio, Producto } from "@/lib/tipos";
import { Cargando, Hoja, IndicadorVariacion, Vacio, cx, fechaCorta } from "../ui";
import { GraficoPrecios, SIN_PRECIOS, SIN_PRODUCTOS, textoPrecioRegistro, useNombresProveedor } from "./comun";

export function Precios({ productoInicial, onLimpiarInicial }: { productoInicial: string | null; onLimpiarInicial: () => void }) {
  const productos = useApp((e) => e.datos?.productos ?? SIN_PRODUCTOS);
  const precios = useApp((e) => e.datos?.precios ?? SIN_PRECIOS);
  const nombresProv = useNombresProveedor();
  const [buscar, setBuscar] = useState("");
  const [elegido, setAbierto] = useState<string | null>(null);
  const abierto = elegido ?? productoInicial;

  const conPrecio = useMemo(() => new Set(precios.map((p) => p.producto_id)), [precios]);

  const resultados = useMemo(() => {
    const q = normalizarTexto(buscar);
    if (!q) return [];
    const ws = q.split(" ");
    return productos.filter((p) => ws.every((w) => normalizarTexto(nombreCompleto(p)).includes(w))).slice(0, 30);
  }, [buscar, productos]);

  // últimos cambios de precio: último registro de cada producto vs su anterior comparable
  const cambios = useMemo(() => {
    const vistos = new Set<string>();
    const lista: { p: Precio; v: ReturnType<typeof variacionMismoProveedor> }[] = [];
    for (const r of precios) {
      if (r.anulado || vistos.has(r.producto_id)) continue;
      vistos.add(r.producto_id);
      const v = variacionMismoProveedor(precios, r.producto_id, r);
      if (v.tendencia === "sube" || v.tendencia === "baja") lista.push({ p: r, v });
      if (lista.length >= 40) break;
    }
    return lista;
  }, [precios]);

  const nombreProducto = (id: string) => {
    const p = productos.find((x) => x.id === id);
    return p ? nombreCompleto(p) : "Producto";
  };

  return (
    <div className="flex flex-col gap-3">
      <input className="campo" placeholder="Buscar producto para ver precios…" value={buscar} onChange={(e) => setBuscar(e.target.value)} />
      {buscar.trim() ? (
        resultados.length === 0 ? (
          <Vacio>No encontré «{buscar}» en el catálogo.</Vacio>
        ) : (
          <ul className="flex flex-col gap-2">
            {resultados.map((p) => (
              <li key={p.id}>
                <button onClick={() => setAbierto(p.id)} className="flex w-full items-center justify-between rounded-2xl border-2 border-gray-200 bg-white px-4 py-3 text-left">
                  <span className="text-lg font-semibold">{nombreCompleto(p)}</span>
                  <span className="text-sm text-gray-500">{conPrecio.has(p.id) ? "Ver precios ›" : "Sin precios aún"}</span>
                </button>
              </li>
            ))}
          </ul>
        )
      ) : (
        <>
          <h2 className="mt-2 text-xl font-bold">Últimos cambios de precio</h2>
          <p className="-mt-2 text-sm text-gray-500">Cada producto comparado con su compra anterior en el mismo mayorista.</p>
          {cambios.length === 0 ? (
            <Vacio>Cuando registres compras, acá vas a ver qué aumentó y qué bajó.</Vacio>
          ) : (
            <ul className="flex flex-col gap-2">
              {cambios.map(({ p, v }) => (
                <li key={p.id}>
                  <button onClick={() => setAbierto(p.producto_id)} className="w-full rounded-2xl border-2 border-gray-200 bg-white px-4 py-3 text-left">
                    <div className="text-lg font-semibold leading-tight">{nombreProducto(p.producto_id)}</div>
                    <div className="text-sm text-gray-600">
                      {textoPrecioRegistro(p)} · {nombresProv.get(p.proveedor_id)} · {fechaCorta(p.fecha)}
                    </div>
                    <div className="mt-1">
                      <IndicadorVariacion v={v} />
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {abierto && (
        <DetalleProducto
          producto={productos.find((p) => p.id === abierto)}
          productoId={abierto}
          onCerrar={() => {
            setAbierto(null);
            onLimpiarInicial();
          }}
        />
      )}
    </div>
  );
}

export function DetalleProducto({ producto, productoId, onCerrar }: { producto?: Producto; productoId: string; onCerrar: () => void }) {
  const locales = useApp((e) => e.datos?.precios ?? SIN_PRECIOS);
  const consultasLocales = useApp((e) => e.datos?.consultas ?? SIN_PRECIOS);
  const online = useApp((e) => e.online);
  const nombresProv = useNombresProveedor();
  const [servidor, setServidor] = useState<Precio[] | null>(null);

  useEffect(() => {
    if (!online) return;
    let vivo = true;
    fetch(`/api/historial?producto=${encodeURIComponent(productoId)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => vivo && j && setServidor([...(j.precios ?? []), ...(j.consultas ?? [])]))
      .catch(() => {});
    return () => {
      vivo = false;
    };
  }, [productoId, online]);

  const todos = useMemo(() => {
    const m = new Map<string, Precio>();
    for (const p of servidor ?? []) m.set(p.id, p);
    for (const p of [...locales, ...consultasLocales]) if (p.producto_id === productoId) m.set(p.id, p);
    return [...m.values()].sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
  }, [servidor, locales, consultasLocales, productoId]);

  const validos = historialProducto(todos, productoId);
  const pagados = validos.filter((p) => p.tipo !== "consulta");
  const comparador = compararProveedores(todos, productoId);
  // el gráfico usa solo precios pagados y comparables entre sí
  // solo se grafican precios que se pueden comparar con el más reciente (nunca bultos de contenido desconocido)
  const ref = pagados[0];
  const comparables = ref ? pagados.filter((p) => p === ref || baseComparable(ref, p) !== null) : [];
  const unitario = comparables.some((p) => ref && p !== ref && baseComparable(ref, p) === "unidad");
  const serie = comparables.length > 1 ? comparables : [];
  const puntos = serie.map((p) => ({ fecha: p.fecha, valor: unitario ? (p.costo_unitario as number) : p.precio_neto, proveedor: nombresProv.get(p.proveedor_id) ?? "" }));

  return (
    <Hoja abierta onCerrar={onCerrar} titulo={producto ? nombreCompleto(producto) : "Precios del producto"}>
      {servidor === null && online && todos.length === 0 ? (
        <Cargando />
      ) : validos.length === 0 ? (
        <Vacio>Todavía no hay compras registradas de este producto.</Vacio>
      ) : (
        <div className="flex flex-col gap-5">
          <section>
            <h3 className="mb-2 text-lg font-bold">Comparar mayoristas</h3>
            <ul className="divide-y divide-gray-200 rounded-2xl border-2 border-gray-200 bg-white">
              {comparador.map((f) => (
                <li key={f.proveedor_id} className={cx("flex items-center justify-between gap-2 px-4 py-3", f.es_minimo && comparador.length > 1 && "bg-green-50")}>
                  <span>
                    <span className="block text-lg font-bold">{nombresProv.get(f.proveedor_id)}</span>
                    <span className="text-sm text-gray-600">
                      {f.registro.tipo === "consulta" ? "Consultado" : "Pagado"} el {fechaCorta(f.registro.fecha)}
                    </span>
                  </span>
                  <span className="text-right">
                    <span className="block text-lg font-extrabold">{textoPrecioRegistro(f.registro)}</span>
                    {comparador.length > 1 &&
                      (f.es_minimo ? (
                        <span className="text-sm font-bold text-green-700">★ MÁS BARATO</span>
                      ) : f.diferencia_vs_minimo != null ? (
                        <span className="text-sm font-bold text-sube">
                          +{pesos(f.diferencia_vs_minimo)} ({porcentaje(f.pct_vs_minimo)}){f.base === "unidad" ? " x unidad" : ""}
                        </span>
                      ) : (
                        <span className="text-sm text-gray-500">no comparable</span>
                      ))}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-1 text-sm text-gray-500">Cada precio muestra su fecha: un precio viejo puede no ser el actual.</p>
          </section>

          {pagados.length > 1 && serie.length < 2 ? (
            <p className="rounded-2xl bg-gray-100 p-4 text-center text-gray-600">
              No se grafica: las compras no se pueden comparar entre sí (presentación distinta o falta cargar cuántas unidades trae el bulto).
            </p>
          ) : null}
          <GraficoPrecios puntos={puntos} etiqueta={unitario ? "Costo por unidad pagado a lo largo del tiempo" : `Precio pagado por ${pagados[0]?.unidad ?? "unidad"} a lo largo del tiempo`} />

          <section>
            <h3 className="mb-2 text-lg font-bold">Historial completo</h3>
            <div className="overflow-x-auto rounded-2xl border-2 border-gray-200 bg-white">
              <table className="w-full text-left text-base">
                <thead className="bg-gray-100 text-sm uppercase text-gray-600">
                  <tr>
                    <th className="px-3 py-2">Fecha</th>
                    <th className="px-3 py-2">Proveedor</th>
                    <th className="px-3 py-2 text-right">Precio</th>
                    <th className="px-3 py-2">Vs. anterior en ese mayorista</th>
                  </tr>
                </thead>
                <tbody>
                  {todos.map((r) => {
                    const v = r.anulado || r.tipo === "consulta" ? null : variacionMismoProveedor(pagados, productoId, r);
                    return (
                      <tr key={r.id} className={cx("border-t border-gray-100", r.anulado && "text-gray-400 line-through")}>
                        <td className="px-3 py-2 whitespace-nowrap">{fechaCorta(r.fecha)}</td>
                        <td className="px-3 py-2">
                          {nombresProv.get(r.proveedor_id)}
                          {r.tipo === "consulta" && <span className="ml-1 rounded bg-blue-100 px-1 text-xs font-bold text-azul">CONSULTADO</span>}
                          <span className="block text-xs text-gray-500">
                            {r.tipo === "consulta" ? `por ${etiquetaUnidad(r.unidad, 1)}` : `${numero(r.cantidad)} ${etiquetaUnidad(r.unidad, r.cantidad)}`}
                            {r.unidades_por_bulto ? ` x${numero(r.unidades_por_bulto)}` : ""}
                            {r.descuento_pct ? ` · desc ${numero(r.descuento_pct)}%` : ""}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right font-bold whitespace-nowrap">
                          {pesos(r.precio_neto)}
                          {r.costo_unitario != null && r.unidades_por_bulto ? <span className="block text-xs font-normal text-gray-500">{pesos(r.costo_unitario)} c/u</span> : null}
                        </td>
                        <td className="px-3 py-2">{r.anulado ? "Anulado" : r.tipo === "consulta" ? <span className="text-sm text-gray-500">No es compra</span> : <IndicadorVariacion v={v} compacto textoNuevo="Primera en ese mayorista" />}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </Hoja>
  );
}
