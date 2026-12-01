"use client";
// Registro de compra (o de precio consultado) en pocos toques:
// mayorista activo ya elegido → precio → cantidad → guardar.
import { useMemo, useState } from "react";
import {
  calcularCompra,
  compararProveedores,
  contenidoEnUnidades,
  esAgrupada,
  etiquetaUnidad,
  nombreCompleto,
  normalizarUnidad,
  numero,
  parseNumeroAR,
  pesos,
  precioAnterior,
  uuid,
  variacionMismoProveedor,
} from "@/lib/calculos";
import { avisar, encolar, useApp } from "@/lib/cliente/store";
import { setProveedorActivo, useProveedorActivo } from "@/lib/cliente/proveedorActivo";
import { cantidadParaLista, textoCantidad } from "@/lib/lista";
import type { Item, Precio } from "@/lib/tipos";
import { Boton, CampoNumero, Contador, Etiqueta, Hoja, IndicadorVariacion, SelectorUnidad, cx, fechaCorta } from "../ui";
import { SIN_PRECIOS, SIN_PRODUCTOS, SIN_PROVEEDORES, textoPrecioRegistro, useNombresProveedor } from "./comun";
import { ElegirProveedor } from "./ElegirProveedor";

type Modo = "compra" | "consulta";

export function RegistrarCompra({ item, onCerrar, modoInicial = "compra" }: { item: Item; onCerrar: () => void; modoInicial?: Modo }) {
  const precios = useApp((e) => e.datos?.precios ?? SIN_PRECIOS);
  const consultas = useApp((e) => e.datos?.consultas ?? SIN_PRECIOS);
  const proveedores = useApp((e) => e.datos?.proveedores ?? SIN_PROVEEDORES);
  const productos = useApp((e) => e.datos?.productos ?? SIN_PRODUCTOS);
  const nombresProv = useNombresProveedor();
  const activo = useProveedorActivo();
  const producto = productos.find((p) => p.id === item.producto_id) ?? null;
  const productoId = item.producto_id ?? "";

  const [modo, setModo] = useState<Modo>(modoInicial);
  const [proveedorId, setProveedorId] = useState<string | null>(activo && proveedores.some((p) => p.id === activo) ? activo : null);
  const [eligiendoProv, setEligiendoProv] = useState(false);
  const [nuevoProvNombre, setNuevoProvNombre] = useState<string | null>(null);

  const [unidad, setUnidad] = useState<string | null>(normalizarUnidad(item.unidad) ?? normalizarUnidad(producto?.unidad_compra));
  // contenido: el de la última compra en la MISMA unidad, o el del catálogo si coincide la unidad
  const contenidoSugerido = (u: string | null) => {
    const ult = precios.find((p) => p.producto_id === productoId && !p.anulado && normalizarUnidad(p.unidad) === normalizarUnidad(u) && p.unidades_por_bulto);
    if (ult?.unidades_por_bulto) return ult.unidades_por_bulto;
    if (producto && normalizarUnidad(producto.unidad_compra) === normalizarUnidad(u)) return producto.unidades_por_bulto;
    return null;
  };
  const [upbTexto, setUpbTexto] = useState(() => {
    const u = contenidoSugerido(unidad);
    return u ? String(u) : "";
  });
  const [cantidad, setCantidad] = useState(item.cantidad > item.cantidad_comprada ? item.cantidad - item.cantidad_comprada : 1);
  const [precioTexto, setPrecioTexto] = useState("");
  const [descTexto, setDescTexto] = useState("");
  const [verUnidad, setVerUnidad] = useState(false);
  const [verDescuento, setVerDescuento] = useState(false);
  // para compras en otra unidad sin equivalencia: el comprador dice cuánto cubre de la lista
  const [cubreTexto, setCubreTexto] = useState("");
  const [noDescontar, setNoDescontar] = useState(false);

  const precio = parseNumeroAR(precioTexto);
  const upbNum = parseNumeroAR(upbTexto);
  const upb = esAgrupada(unidad) && upbNum && upbNum > 0 ? upbNum : null;
  const desc = parseNumeroAR(descTexto) ?? 0;
  const cant = modo === "compra" ? cantidad : 1;
  const calc = precio != null ? calcularCompra({ cantidad: cant, unidad, unidades_por_bulto: upb, precio_unidad_compra: precio, descuento_pct: desc }) : null;
  const borrador = calc ? { precio_neto: calc.precio_neto, costo_unitario: calc.costo_unitario, unidad: normalizarUnidad(unidad), unidades_por_bulto: upb } : null;

  // variación en el MISMO proveedor
  const variacion = borrador && proveedorId && productoId ? variacionMismoProveedor(precios, productoId, { ...borrador, proveedor_id: proveedorId }) : null;
  // otros mayoristas (pagados o consultados), comparados contra lo que se está cargando
  const registros = useMemo(() => [...precios, ...consultas], [precios, consultas]);
  const otros = productoId
    ? compararProveedores(
        registros.filter((p) => p.proveedor_id !== proveedorId),
        productoId,
        borrador ?? undefined,
      )
    : [];

  // "mismo precio que la última vez": solo si coincide unidad y contenido
  const mismaPresentacion = (p: Precio) => normalizarUnidad(p.unidad) === normalizarUnidad(unidad) && (p.unidades_por_bulto ?? null) === (upb ?? null);
  const deEsteProveedor = productoId && proveedorId ? precioAnterior(precios, productoId, undefined, { proveedor_id: proveedorId }) : null;
  const ultimoIgual: Precio | null = !productoId
    ? null
    : deEsteProveedor && mismaPresentacion(deEsteProveedor)
      ? deEsteProveedor
      : (precios.find((p) => p.producto_id === productoId && !p.anulado && mismaPresentacion(p)) ?? null);

  // cuánto descuenta de la lista
  const conversion = modo === "compra" ? cantidadParaLista({ item, producto, cantidad, unidad, unidades_por_bulto: upb }) : null;
  const unidadesDistintas = normalizarUnidad(item.unidad) !== null && normalizarUnidad(item.unidad) !== normalizarUnidad(unidad);
  const cubre = parseNumeroAR(cubreTexto);
  const cantidadLista: number | null | undefined =
    modo !== "compra" ? null : noDescontar ? null : conversion != null ? conversion : cubre != null && cubre >= 0 ? cubre : undefined;

  const provNombre = proveedorId ? nombresProv.get(proveedorId) : nuevoProvNombre;
  const provValido = !!proveedorId || !!nuevoProvNombre?.trim();
  const puedeGuardar = provValido && precio != null && precio >= 0 && (modo === "consulta" || (cantidad > 0 && cantidadLista !== undefined));

  function guardar() {
    if (!puedeGuardar || precio == null) return;
    let provId = proveedorId;
    let nombreProv = provNombre ?? "";
    if (!provId) {
      const existente = proveedores.find((p) => p.nombre.trim().toLowerCase() === (nuevoProvNombre ?? "").trim().toLowerCase());
      if (existente) {
        provId = existente.id;
        nombreProv = existente.nombre;
      } else {
        provId = uuid();
        nombreProv = (nuevoProvNombre ?? "").trim();
        encolar({ tipo: "proveedor.upsert", datos: { id: provId, nombre: nombreProv } });
      }
    }
    const comunes = {
      id: uuid(),
      item_id: item.id,
      producto_id: item.producto_id && !item.producto_id.startsWith("local") ? item.producto_id : null,
      nombre: item.nombre,
      marca: item.marca,
      presentacion: item.presentacion,
      proveedor_id: provId,
      proveedor_nombre: nombreProv,
      unidad,
      unidades_por_bulto: upb,
      precio_unidad_compra: precio,
      descuento_pct: desc,
      fecha: new Date().toISOString(),
    };
    if (modo === "compra") {
      encolar({ tipo: "precio.registrar", datos: { ...comunes, cantidad, cantidad_lista: cantidadLista ?? null } });
      avisar(`Compra guardada: ${pesos(calc?.importe_total)}`, "ok");
    } else {
      encolar({ tipo: "consulta.registrar", datos: { ...comunes, notas: null } });
      avisar("Precio consultado guardado (no suma gastos)", "ok");
    }
    setProveedorActivo(provId);
    onCerrar();
  }

  const unidadTxt = etiquetaUnidad(unidad, 1) || "unidad";
  const contenido = contenidoEnUnidades(unidad, upb);

  return (
    <Hoja
      abierta
      onCerrar={onCerrar}
      titulo={
        <span>
          {nombreCompleto(item)}
          <span className="block text-base font-semibold text-gray-600">
            Pedido: {textoCantidad(item.cantidad, item.unidad)}
            {item.cantidad_comprada > 0 && ` · ya ${textoCantidad(item.cantidad_comprada, item.unidad)}`}
          </span>
        </span>
      }
      pie={
        <div className="flex flex-col gap-2">
          {calc && modo === "compra" && (
            <div className="flex items-baseline justify-between px-1">
              <span className="text-lg font-semibold text-gray-600">Total</span>
              <span className="text-3xl font-extrabold">{pesos(calc.importe_total)}</span>
            </div>
          )}
          <Boton color={modo === "compra" ? "verde" : "azul"} grande className="w-full" disabled={!puedeGuardar} onClick={guardar}>
            {modo === "compra" ? "GUARDAR COMPRA" : "GUARDAR PRECIO CONSULTADO"}
          </Boton>
        </div>
      }
    >
      <div className="grid grid-cols-2 gap-1 rounded-2xl bg-gray-200 p-1">
        {(
          [
            ["compra", "Lo compré"],
            ["consulta", "Solo pregunté el precio"],
          ] as [Modo, string][]
        ).map(([m, t]) => (
          <button key={m} onClick={() => setModo(m)} className={cx("rounded-xl px-2 py-3 text-base font-bold", modo === m ? "bg-white shadow" : "text-gray-600")}>
            {t}
          </button>
        ))}
      </div>
      {modo === "consulta" && <p className="mt-2 text-sm text-gray-600">Se guarda para comparar, sin sumar gastos ni marcar nada de la lista.</p>}

      {/* Mayorista */}
      <button onClick={() => setEligiendoProv(true)} className={cx("mt-4 flex w-full items-center justify-between rounded-2xl border-2 px-4 py-3 text-left", provValido ? "border-gray-200 bg-white" : "border-amber-400 bg-amber-50")}>
        <span>
          <span className="block text-sm font-bold uppercase text-gray-500">Mayorista</span>
          <span className="text-xl font-bold">{provNombre ?? "Elegí el mayorista"}</span>
        </span>
        <span className="text-base font-semibold text-azul">Cambiar</span>
      </button>

      {/* Precio */}
      <Etiqueta>
        Precio por {unidadTxt}
        {contenido && esAgrupada(unidad) ? ` de ${numero(contenido)}` : ""}
      </Etiqueta>
      <CampoNumero grande prefijo="$" valor={precioTexto} onCambio={setPrecioTexto} placeholder="0" autoFocus={provValido} />
      {ultimoIgual && !precioTexto && (
        <button onClick={() => setPrecioTexto(String(ultimoIgual.precio_unidad_compra).replace(".", ","))} className="mt-2 text-base font-semibold text-azul underline">
          Mismo precio que el {fechaCorta(ultimoIgual.fecha)} en {nombresProv.get(ultimoIgual.proveedor_id)}: {pesos(ultimoIgual.precio_unidad_compra)}
        </button>
      )}

      {/* Unidad y contenido */}
      <div className="mt-3 flex flex-wrap items-center gap-2 text-base">
        <span className="rounded-lg bg-gray-100 px-3 py-1 font-semibold">
          En {etiquetaUnidad(unidad, 2) || "sin unidad"}
          {esAgrupada(unidad) && (upb ? ` de ${numero(upb)} unidades` : " (contenido sin cargar)")}
        </span>
        <button onClick={() => setVerUnidad((v) => !v)} className="font-semibold text-azul underline">
          {verUnidad ? "Listo" : "Cambiar"}
        </button>
      </div>
      {esAgrupada(unidad) && (
        <div className="mt-2 flex items-center gap-3">
          <span className="text-base font-semibold text-gray-700">Unidades por {unidadTxt}:</span>
          <div className="w-28">
            <CampoNumero valor={upbTexto} onCambio={setUpbTexto} placeholder="¿?" />
          </div>
          {!upb && <span className="text-sm text-amber-800">Cargalo para poder comparar precios</span>}
        </div>
      )}
      {verUnidad && (
        <div className="mt-2">
          <SelectorUnidad
            valor={unidad}
            onCambio={(u) => {
              setUnidad(u);
              const s = contenidoSugerido(u);
              setUpbTexto(s ? String(s) : "");
            }}
          />
        </div>
      )}

      {/* Cantidad (solo compras) */}
      {modo === "compra" && (
        <>
          <Etiqueta>¿Cuántas {etiquetaUnidad(unidad, 2) || "unidades"} compraste?</Etiqueta>
          <Contador valor={cantidad} onCambio={setCantidad} />
          {unidadesDistintas && (
            <div className={cx("mt-3 rounded-2xl border-2 p-3", conversion != null ? "border-green-200 bg-green-50" : "border-amber-300 bg-amber-50")}>
              {conversion != null ? (
                <p className="text-base font-semibold text-green-900">
                  Equivale a {textoCantidad(conversion, item.unidad)} de la lista ({textoCantidad(cantidad, unidad)}).
                </p>
              ) : (
                <>
                  <p className="text-base font-semibold text-amber-900">
                    La lista pide {etiquetaUnidad(item.unidad)} y compraste {etiquetaUnidad(unidad)}. ¿Cuántas {etiquetaUnidad(item.unidad)} de la lista cubre esta compra?
                  </p>
                  {!noDescontar && (
                    <div className="mt-2 w-40">
                      <CampoNumero valor={cubreTexto} onCambio={setCubreTexto} placeholder="Ej: 2" />
                    </div>
                  )}
                  <label className="mt-2 flex items-center gap-2 text-base">
                    <input type="checkbox" className="h-6 w-6" checked={noDescontar} onChange={(e) => setNoDescontar(e.target.checked)} />
                    No descontar de la lista
                  </label>
                </>
              )}
            </div>
          )}
        </>
      )}

      <button onClick={() => setVerDescuento((v) => !v)} className="mt-4 text-base font-semibold text-azul underline">
        {verDescuento ? "Sin descuento" : "¿Tuvo descuento?"}
      </button>
      {verDescuento && (
        <div className="mt-2 w-40">
          <CampoNumero valor={descTexto} onCambio={setDescTexto} placeholder="% descuento" />
        </div>
      )}
      {calc?.costo_unitario != null && contenido && contenido > 1 && (
        <p className="mt-2 text-base text-gray-700">
          Costo por unidad: <b>{pesos(calc.costo_unitario)}</b>
        </p>
      )}

      {/* Historial del mismo proveedor */}
      {variacion && (
        <div className="mt-4 rounded-2xl border-2 border-gray-200 bg-gray-50 p-3">
          <div className="mb-1 text-sm font-bold uppercase text-gray-500">En {provNombre}</div>
          <IndicadorVariacion v={variacion} textoNuevo="Primera compra en este mayorista" />
          {variacion.anterior && variacion.tendencia !== "nuevo" && (
            <p className="mt-1 text-sm text-gray-700">
              Antes: {pesos(variacion.valor_anterior)}
              {variacion.base === "unidad" ? " por unidad" : ""} el {fechaCorta(variacion.anterior.fecha)} → ahora {pesos(variacion.valor_actual)}
            </p>
          )}
          {variacion.no_comparable && variacion.anterior && (
            <p className="mt-1 text-sm text-gray-700">
              Último acá: {textoPrecioRegistro(variacion.anterior)} el {fechaCorta(variacion.anterior.fecha)} (otra presentación o contenido sin cargar)
            </p>
          )}
        </div>
      )}

      {/* Otros mayoristas */}
      {otros.length > 0 && (
        <>
          <Etiqueta>Otros mayoristas</Etiqueta>
          <ul className="divide-y divide-gray-200 rounded-2xl border-2 border-gray-200 bg-white">
            {otros.map((f) => {
              const dif = borrador && f.base && f.valor != null ? (f.base === "unidad" ? (borrador.costo_unitario as number) : borrador.precio_neto) - f.valor : null;
              return (
                <li key={f.proveedor_id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span>
                    <b>{nombresProv.get(f.proveedor_id)}</b>
                    <span className="block text-sm text-gray-500">
                      {f.registro.tipo === "consulta" ? "Consultado" : "Pagado"} el {fechaCorta(f.registro.fecha)}
                    </span>
                  </span>
                  <span className="text-right">
                    <span className="font-bold">{textoPrecioRegistro(f.registro)}</span>
                    {f.valor == null ? (
                      <span className="block text-sm text-gray-500">no comparable</span>
                    ) : dif != null && Math.abs(dif) >= 0.01 ? (
                      <span className={cx("block text-sm font-bold", dif > 0 ? "text-baja" : "text-sube")}>
                        {dif > 0 ? `▼ ${pesos(dif)} más barato allá` : `▲ ${pesos(-dif)} más caro allá`}
                        {f.base === "unidad" ? " x unidad" : ""}
                      </span>
                    ) : dif != null ? (
                      <span className="block text-sm text-gray-600">= mismo precio</span>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {eligiendoProv && (
        <ElegirProveedor
          onCerrar={() => setEligiendoProv(false)}
          onElegir={(id, nombreNuevo) => {
            if (id) {
              setProveedorId(id);
              setNuevoProvNombre(null);
            } else {
              setProveedorId(null);
              setNuevoProvNombre(nombreNuevo);
            }
            setEligiendoProv(false);
          }}
        />
      )}
    </Hoja>
  );
}
