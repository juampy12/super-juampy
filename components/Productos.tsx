"use client";
// Carga manual y edición de productos de la lista (compartido por los dos modos).
import { useMemo, useState } from "react";
import { etiquetaUnidad, nombreCompleto, normalizarTexto, normalizarUnidad, numero, uuid } from "@/lib/calculos";
import { renglonCompatible, renglonesOtraUnidad } from "@/lib/lista";
import { avisar, encolar, useApp } from "@/lib/cliente/store";
import type { Item, Producto } from "@/lib/tipos";
import { Boton, Contador, Etiqueta, Hoja, SelectorUnidad, cx } from "./ui";

const SIN_PRODUCTOS: Producto[] = [];
const SIN_ITEMS: Item[] = [];

export function AgregarManual({ onCerrar }: { onCerrar: () => void }) {
  const productos = useApp((e) => e.datos?.productos ?? SIN_PRODUCTOS);
  const items = useApp((e) => e.datos?.items ?? SIN_ITEMS);
  const rol = useApp((e) => e.datos?.rol ?? "dueno");
  const [busqueda, setBusqueda] = useState("");
  const [elegido, setElegido] = useState<Producto | null>(null);
  const [nombre, setNombre] = useState("");
  const [marca, setMarca] = useState("");
  const [presentacion, setPresentacion] = useState("");
  const [unidad, setUnidad] = useState<string | null>(null);
  const [cantidad, setCantidad] = useState(1);
  const [obs, setObs] = useState("");
  const [paso, setPaso] = useState<"buscar" | "datos">("buscar");

  const enLista = useMemo(() => new Set(items.map((i) => i.producto_id).filter(Boolean)), [items]);
  const frecuentes = useMemo(() => productos.filter((p) => !enLista.has(p.id)).slice(0, 12), [productos, enLista]);
  const coincidencias = useMemo(() => {
    const q = normalizarTexto(busqueda);
    if (!q) return [];
    const palabras = q.split(" ");
    return productos
      .filter((p) => {
        const t = normalizarTexto(`${p.nombre} ${p.marca ?? ""} ${p.presentacion ?? ""}`);
        return palabras.every((w) => t.includes(w));
      })
      .slice(0, 8);
  }, [busqueda, productos]);

  function usar(p: Producto) {
    setElegido(p);
    setNombre(p.nombre);
    setMarca(p.marca ?? "");
    setPresentacion(p.presentacion ?? "");
    setUnidad(normalizarUnidad(p.unidad_compra));
    setPaso("datos");
  }

  function nuevo() {
    setElegido(null);
    setNombre(busqueda.trim().replace(/^./, (c) => c.toUpperCase()));
    setPaso("datos");
  }

  function guardar() {
    if (!nombre.trim()) return;
    const pedido = { producto_id: elegido?.id ?? null, nombre, marca: marca.trim() || null, presentacion: presentacion.trim() || null, unidad };
    // solo se suma si es el mismo producto Y la misma unidad (nunca cajas con botellas)
    const igual = renglonCompatible(items, pedido);
    if (igual) {
      encolar({ tipo: "item.sumar", datos: { id: igual.id, delta: cantidad, unidad: igual.unidad } });
      avisar(`Ya estaba: ahora son ${numero(igual.cantidad + cantidad)} ${etiquetaUnidad(igual.unidad, igual.cantidad + cantidad)}`, "ok");
    } else {
      encolar({
        tipo: "item.upsert",
        datos: {
          id: uuid(),
          producto_id: elegido?.id ?? null,
          nombre: nombre.trim(),
          marca: marca.trim() || null,
          presentacion: presentacion.trim() || null,
          unidad,
          cantidad,
          observaciones: obs.trim() || null,
          agregado_por: rol,
          orden: Date.now(),
        },
      });
      avisar(renglonesOtraUnidad(items, pedido).length ? "Agregado aparte (el mismo producto ya estaba en otra unidad)" : "Agregado a la lista", "ok");
    }
    onCerrar();
  }

  return (
    <Hoja
      abierta
      onCerrar={onCerrar}
      titulo={paso === "buscar" ? "Agregar producto" : nombreCompleto({ nombre: nombre || "Producto", marca, presentacion })}
      pie={
        paso === "datos" ? (
          <div className="flex gap-3">
            <Boton color="blanco" onClick={() => setPaso("buscar")}>
              ← Atrás
            </Boton>
            <Boton color="verde" grande className="flex-1" disabled={!nombre.trim()} onClick={guardar}>
              AGREGAR
            </Boton>
          </div>
        ) : undefined
      }
    >
      {paso === "buscar" ? (
        <div>
          <input className="campo" placeholder="Escribí el producto (ej: yerba)" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} autoFocus />
          {busqueda.trim() && (
            <div className="mt-3 flex flex-col gap-2">
              {coincidencias.map((p) => (
                <button key={p.id} onClick={() => usar(p)} className="rounded-xl border-2 border-gray-200 bg-white px-4 py-3 text-left text-lg font-semibold active:bg-gray-50">
                  {nombreCompleto(p)}
                  {p.unidad_compra && <span className="ml-2 text-base font-normal text-gray-500">· {etiquetaUnidad(p.unidad_compra)}</span>}
                </button>
              ))}
              <button onClick={nuevo} className="rounded-xl border-2 border-dashed border-azul bg-blue-50 px-4 py-3 text-left text-lg font-bold text-azul">
                + Agregar «{busqueda.trim()}» como producto nuevo
              </button>
            </div>
          )}
          {!busqueda.trim() && frecuentes.length > 0 && (
            <>
              <Etiqueta>Los que más se piden</Etiqueta>
              <div className="grid grid-cols-2 gap-2">
                {frecuentes.map((p) => (
                  <button key={p.id} onClick={() => usar(p)} className="rounded-xl border-2 border-gray-200 bg-white px-3 py-3 text-left text-base font-semibold leading-tight active:bg-gray-50">
                    {nombreCompleto(p)}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      ) : (
        <div>
          <Etiqueta>Cantidad</Etiqueta>
          <Contador valor={cantidad} onCambio={setCantidad} />
          <Etiqueta>¿En qué viene?</Etiqueta>
          <SelectorUnidad valor={unidad} onCambio={setUnidad} cantidad={cantidad} />
          <Etiqueta>Producto</Etiqueta>
          <input className="campo" value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Nombre" />
          <div className="mt-3 grid grid-cols-2 gap-3">
            <input className="campo" value={marca} onChange={(e) => setMarca(e.target.value)} placeholder="Marca (opcional)" />
            <input className="campo" value={presentacion} onChange={(e) => setPresentacion(e.target.value)} placeholder="Tamaño (ej 2 L)" />
          </div>
          <Etiqueta>Nota (opcional)</Etiqueta>
          <input className="campo" value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Ej: si no hay, traer de 1 L" />
        </div>
      )}
    </Hoja>
  );
}

export function EditarItem({ item, onCerrar, extra }: { item: Item; onCerrar: () => void; extra?: React.ReactNode }) {
  const [cantidad, setCantidad] = useState(item.cantidad);
  const [unidad, setUnidad] = useState<string | null>(item.unidad);
  const [marca, setMarca] = useState(item.marca ?? "");
  const [presentacion, setPresentacion] = useState(item.presentacion ?? "");
  const [nombre, setNombre] = useState(item.nombre);
  const [obs, setObs] = useState(item.observaciones ?? "");
  const [confirmarBorrar, setConfirmarBorrar] = useState(false);
  const rol = useApp((e) => e.datos?.rol);

  function guardar() {
    const d: Partial<Item> & { id: string } = { id: item.id };
    if (cantidad !== item.cantidad) d.cantidad = cantidad;
    if (unidad !== item.unidad) d.unidad = unidad;
    if ((marca.trim() || null) !== item.marca) d.marca = marca.trim() || null;
    if ((presentacion.trim() || null) !== item.presentacion) d.presentacion = presentacion.trim() || null;
    if (nombre.trim() && nombre.trim() !== item.nombre) d.nombre = nombre.trim();
    if ((obs.trim() || null) !== item.observaciones) d.observaciones = obs.trim() || null;
    if (Object.keys(d).length > 1) {
      encolar({ tipo: "item.upsert", datos: d });
      avisar("Cambios guardados", "ok");
    }
    onCerrar();
  }

  function borrar() {
    encolar({ tipo: "item.borrar", datos: { id: item.id } });
    avisar("Producto sacado de la lista", "ok");
    onCerrar();
  }

  const yaComprado = item.cantidad_comprada > 0;

  return (
    <Hoja
      abierta
      onCerrar={onCerrar}
      titulo={nombreCompleto(item)}
      pie={
        <Boton color="verde" grande className="w-full" onClick={guardar}>
          GUARDAR
        </Boton>
      }
    >
      {extra}
      <Etiqueta>Cantidad</Etiqueta>
      <Contador valor={cantidad} onCambio={setCantidad} />
      <Etiqueta>¿En qué viene?</Etiqueta>
      <SelectorUnidad valor={unidad} onCambio={setUnidad} cantidad={cantidad} />
      <Etiqueta>Producto</Etiqueta>
      <input className="campo" value={nombre} onChange={(e) => setNombre(e.target.value)} />
      <div className="mt-3 grid grid-cols-2 gap-3">
        <input className="campo" value={marca} onChange={(e) => setMarca(e.target.value)} placeholder="Marca" />
        <input className="campo" value={presentacion} onChange={(e) => setPresentacion(e.target.value)} placeholder="Tamaño" />
      </div>
      <Etiqueta>Nota</Etiqueta>
      <input className="campo" value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Observaciones" />

      <div className="mt-8 border-t border-gray-200 pt-5">
        {yaComprado && rol === "dueno" ? (
          <p className="text-base text-gray-500">Ya se compró una parte, por eso no se puede borrar.</p>
        ) : !confirmarBorrar ? (
          <button onClick={() => setConfirmarBorrar(true)} className="w-full rounded-2xl border-2 border-rojo px-4 py-3 text-lg font-bold text-rojo">
            Sacar de la lista
          </button>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-center text-lg font-semibold">¿Seguro que lo sacamos?</p>
            <div className="flex gap-3">
              <Boton color="blanco" className="flex-1" onClick={() => setConfirmarBorrar(false)}>
                No
              </Boton>
              <Boton color="rojo" className="flex-1" onClick={borrar}>
                Sí, sacar
              </Boton>
            </div>
          </div>
        )}
      </div>
    </Hoja>
  );
}

export function TextoCantidad({ item, className }: { item: Item; className?: string }) {
  return (
    <span className={cx("font-extrabold", className)}>
      {numero(item.cantidad)} <span className="font-bold">{etiquetaUnidad(item.unidad, item.cantidad)}</span>
    </span>
  );
}
