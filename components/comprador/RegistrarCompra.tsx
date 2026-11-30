"use client";
import { useMemo, useState } from "react";
import {
  calcularCompra,
  calcularVariacion,
  compararProveedores,
  etiquetaUnidad,
  nombreCompleto,
  normalizarUnidad,
  numero,
  parseNumeroAR,
  pesos,
  precioAnterior,
  uuid,
} from "@/lib/calculos";
import { avisar, encolar, useApp } from "@/lib/cliente/store";
import type { Item } from "@/lib/tipos";
import { Boton, CampoNumero, Contador, Etiqueta, Hoja, IndicadorVariacion, SelectorUnidad, cx, fechaCorta } from "../ui";
import { SIN_PRECIOS, SIN_PRODUCTOS, SIN_PROVEEDORES, textoPrecioRegistro, useNombresProveedor } from "./comun";

const K_ULTIMO_PROV = "sjc:ultimo-proveedor";

export function RegistrarCompra({ item, onCerrar }: { item: Item; onCerrar: () => void }) {
  const precios = useApp((e) => e.datos?.precios ?? SIN_PRECIOS);
  const proveedores = useApp((e) => e.datos?.proveedores ?? SIN_PROVEEDORES);
  const productos = useApp((e) => e.datos?.productos ?? SIN_PRODUCTOS);
  const nombresProv = useNombresProveedor();
  const producto = productos.find((p) => p.id === item.producto_id);
  const productoId = item.producto_id ?? "";

  const ultimo = useMemo(() => precios.find((p) => p.producto_id === productoId && !p.anulado) ?? null, [precios, productoId]);

  const [proveedorId, setProveedorId] = useState<string | null>(() => {
    try {
      const id = localStorage.getItem(K_ULTIMO_PROV);
      if (id && proveedores.some((p) => p.id === id)) return id;
    } catch {}
    return null;
  });
  const [nuevoProv, setNuevoProv] = useState("");
  const [creandoProv, setCreandoProv] = useState(proveedores.length === 0);
  const [cantidad, setCantidad] = useState(item.cantidad > item.cantidad_comprada ? item.cantidad - item.cantidad_comprada : 1);
  const [unidad, setUnidad] = useState<string | null>(item.unidad ?? normalizarUnidad(producto?.unidad_compra) ?? ultimo?.unidad ?? null);
  const [upbTexto, setUpbTexto] = useState(() => {
    const u = ultimo?.unidades_por_bulto ?? producto?.unidades_por_bulto;
    return u ? String(u) : "";
  });
  const [precioTexto, setPrecioTexto] = useState("");
  const [descTexto, setDescTexto] = useState("");
  const [verMas, setVerMas] = useState(false);

  // proveedores usados recientemente primero
  const provOrdenados = useMemo(() => {
    const recientes: string[] = [];
    for (const p of precios) if (!recientes.includes(p.proveedor_id)) recientes.push(p.proveedor_id);
    return [...proveedores].sort((a, b) => {
      const ia = recientes.indexOf(a.id);
      const ib = recientes.indexOf(b.id);
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib) || a.nombre.localeCompare(b.nombre);
    });
  }, [precios, proveedores]);

  const precio = parseNumeroAR(precioTexto);
  const upb = parseNumeroAR(upbTexto);
  const desc = parseNumeroAR(descTexto) ?? 0;
  const calc = precio != null ? calcularCompra({ cantidad, unidad, unidades_por_bulto: upb && upb > 0 ? upb : null, precio_unidad_compra: precio, descuento_pct: desc }) : null;

  const borrador = calc ? { precio_neto: calc.precio_neto, costo_unitario: calc.costo_unitario, unidad: normalizarUnidad(unidad), unidades_por_bulto: upb && upb > 0 ? upb : null } : null;
  const anterior = productoId ? precioAnterior(precios, productoId, borrador ?? undefined) : null;
  const variacion = borrador ? calcularVariacion(borrador, anterior) : null;
  const comparador = productoId ? compararProveedores(precios, productoId) : [];
  const ultimoAca = proveedorId ? precios.find((p) => p.producto_id === productoId && p.proveedor_id === proveedorId && !p.anulado) : undefined;

  const nombreProvNuevo = nuevoProv.trim();
  const provValido = creandoProv ? nombreProvNuevo.length > 0 : !!proveedorId;
  const puedeGuardar = provValido && precio != null && precio >= 0 && cantidad > 0;

  function guardar() {
    if (!puedeGuardar || precio == null) return;
    let provId = proveedorId as string;
    let provNombre = nombresProv.get(provId) ?? "";
    if (creandoProv) {
      const existente = proveedores.find((p) => p.nombre.trim().toLowerCase() === nombreProvNuevo.toLowerCase());
      if (existente) {
        provId = existente.id;
        provNombre = existente.nombre;
      } else {
        provId = uuid();
        provNombre = nombreProvNuevo;
        encolar({ tipo: "proveedor.upsert", datos: { id: provId, nombre: provNombre } });
      }
    }
    encolar({
      tipo: "precio.registrar",
      datos: {
        id: uuid(),
        item_id: item.id,
        producto_id: item.producto_id,
        nombre: item.nombre,
        marca: item.marca,
        presentacion: item.presentacion,
        proveedor_id: provId,
        proveedor_nombre: provNombre,
        cantidad,
        unidad,
        unidades_por_bulto: upb && upb > 0 ? upb : null,
        precio_unidad_compra: precio,
        descuento_pct: desc,
        fecha: new Date().toISOString(),
      },
    });
    try {
      localStorage.setItem(K_ULTIMO_PROV, provId);
    } catch {}
    avisar(`Compra registrada: ${pesos(calc?.importe_total)}`, "ok");
    onCerrar();
  }

  const unidadTxt = etiquetaUnidad(unidad, 1) || "unidad de compra";

  return (
    <Hoja
      abierta
      onCerrar={onCerrar}
      titulo={
        <span>
          Registrar compra
          <span className="block text-base font-semibold text-gray-600">{nombreCompleto(item)}</span>
        </span>
      }
      pie={
        <div className="flex flex-col gap-2">
          {calc && (
            <div className="flex items-baseline justify-between px-1">
              <span className="text-lg font-semibold text-gray-600">Total</span>
              <span className="text-3xl font-extrabold">{pesos(calc.importe_total)}</span>
            </div>
          )}
          <Boton color="verde" grande className="w-full" disabled={!puedeGuardar} onClick={guardar}>
            GUARDAR COMPRA
          </Boton>
        </div>
      }
    >
      {ultimo && (
        <div className="mb-4 rounded-2xl bg-blue-50 p-3 text-base text-azul">
          <b>Último precio pagado:</b> {textoPrecioRegistro(ultimo)} en <b>{nombresProv.get(ultimo.proveedor_id) ?? "?"}</b> ({fechaCorta(ultimo.fecha)})
        </div>
      )}

      <Etiqueta>Proveedor</Etiqueta>
      {!creandoProv ? (
        <div className="flex flex-wrap gap-2">
          {provOrdenados.map((p) => (
            <button
              key={p.id}
              onClick={() => setProveedorId(p.id)}
              className={cx("rounded-xl border-2 px-4 py-3 text-lg font-semibold", proveedorId === p.id ? "border-azul bg-azul text-white" : "border-gray-300 bg-white")}
            >
              {p.nombre}
            </button>
          ))}
          <button onClick={() => setCreandoProv(true)} className="rounded-xl border-2 border-dashed border-azul px-4 py-3 text-lg font-bold text-azul">
            + Nuevo
          </button>
        </div>
      ) : (
        <div className="flex gap-2">
          <input className="campo" placeholder="Nombre del mayorista" value={nuevoProv} onChange={(e) => setNuevoProv(e.target.value)} autoFocus />
          {proveedores.length > 0 && (
            <button onClick={() => setCreandoProv(false)} className="rounded-xl bg-gray-200 px-4 font-bold">
              Lista
            </button>
          )}
        </div>
      )}

      <Etiqueta>Cantidad comprada</Etiqueta>
      <Contador valor={cantidad} onCambio={setCantidad} />
      {item.cantidad_comprada > 0 && (
        <p className="mt-1 text-sm text-gray-600">
          Ya se compraron {numero(item.cantidad_comprada)} de {numero(item.cantidad)}.
        </p>
      )}

      <Etiqueta>Precio por {unidadTxt}</Etiqueta>
      <CampoNumero grande prefijo="$" valor={precioTexto} onCambio={setPrecioTexto} placeholder={ultimo ? numero(ultimo.precio_unidad_compra) : "0"} autoFocus={!creandoProv && !!proveedorId} />
      {ultimo && !precioTexto && (
        <button onClick={() => setPrecioTexto(String(ultimo.precio_unidad_compra).replace(".", ","))} className="mt-2 text-base font-semibold text-azul underline">
          Usar el mismo de la última vez ({pesos(ultimo.precio_unidad_compra)})
        </button>
      )}

      {variacion && (
        <div className="mt-3 rounded-2xl border-2 border-gray-200 bg-gray-50 p-3">
          <IndicadorVariacion v={variacion} />
          {variacion.anterior && variacion.tendencia !== "nuevo" && (
            <p className="mt-2 text-base text-gray-700">
              Antes: {pesos(variacion.valor_anterior)}
              {variacion.base === "unidad" ? " por unidad" : ""} en {nombresProv.get(variacion.anterior.proveedor_id) ?? "?"} ({fechaCorta(variacion.anterior.fecha)}) → ahora {pesos(variacion.valor_actual)}
            </p>
          )}
          {ultimoAca && ultimo && ultimoAca.id !== ultimo.id && (
            <p className="mt-1 text-sm text-gray-600">
              En este proveedor la última vez: {textoPrecioRegistro(ultimoAca)} ({fechaCorta(ultimoAca.fecha)})
            </p>
          )}
        </div>
      )}

      <Etiqueta>¿En qué viene?</Etiqueta>
      <SelectorUnidad valor={unidad} onCambio={setUnidad} cantidad={2} />

      <button onClick={() => setVerMas((v) => !v)} className="mt-4 text-lg font-semibold text-azul underline">
        {verMas ? "Ocultar" : "Unidades por bulto y descuento"} {upb ? `(x${numero(upb)})` : ""}
      </button>
      {verMas && (
        <div className="mt-2 grid grid-cols-2 gap-3">
          <div>
            <div className="mb-1 text-sm font-bold text-gray-600">Unidades por {unidadTxt}</div>
            <CampoNumero valor={upbTexto} onCambio={setUpbTexto} placeholder="Ej: 6" />
          </div>
          <div>
            <div className="mb-1 text-sm font-bold text-gray-600">Descuento %</div>
            <CampoNumero valor={descTexto} onCambio={setDescTexto} placeholder="0" />
          </div>
        </div>
      )}
      {calc?.costo_unitario != null && upb ? (
        <p className="mt-2 text-base text-gray-700">
          Costo por unidad: <b>{pesos(calc.costo_unitario)}</b>
          {desc > 0 && <> · Neto con descuento: <b>{pesos(calc.precio_neto)}</b></>}
        </p>
      ) : null}

      {comparador.length > 1 && (
        <>
          <Etiqueta>Precios en otros mayoristas</Etiqueta>
          <ul className="divide-y divide-gray-200 rounded-2xl border-2 border-gray-200 bg-white">
            {comparador.map((f) => (
              <li key={f.proveedor_id} className="flex items-center justify-between gap-2 px-3 py-2">
                <span>
                  <b>{nombresProv.get(f.proveedor_id)}</b>
                  <span className="block text-sm text-gray-500">{fechaCorta(f.registro.fecha)}</span>
                </span>
                <span className="text-right">
                  <span className="font-bold">{textoPrecioRegistro(f.registro)}</span>
                  {f.es_minimo ? (
                    <span className="block text-sm font-bold text-green-700">★ Más barato</span>
                  ) : f.diferencia_vs_minimo != null ? (
                    <span className="block text-sm text-sube">+{pesos(f.diferencia_vs_minimo)}{f.base === "unidad" ? " x unidad" : ""}</span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Hoja>
  );
}
