"use client";
// Carga manual y edición de productos de la lista (compartido por los dos modos).
import { useMemo, useState } from "react";
import { esAgrupada, etiquetaUnidad, nombreCompleto, normalizarTexto, normalizarUnidad, numero, parseNumeroAR, uuid } from "@/lib/calculos";
import { renglonCompatible, renglonesOtraUnidad } from "@/lib/lista";
import { avisar, encolar, useApp } from "@/lib/cliente/store";
import { itemsParaSumar, nombreSucursal } from "@/lib/sucursales";
import type { Item, Producto, Sucursal } from "@/lib/tipos";
import { EtiquetaSucursal, SelectorSucursal } from "./Sucursal";
import { Boton, CampoNumero, Contador, Etiqueta, Hoja, SelectorUnidad, cx } from "./ui";

const SIN_PRODUCTOS: Producto[] = [];
const SIN_ITEMS: Item[] = [];

export function AgregarManual({ sucursal, onCerrar }: { sucursal: Sucursal; onCerrar: () => void }) {
  const productos = useApp((e) => e.datos?.productos ?? SIN_PRODUCTOS);
  const todos = useApp((e) => e.datos?.items ?? SIN_ITEMS);
  // solo se suma a renglones de esta sucursal
  const items = useMemo(() => itemsParaSumar(todos, sucursal), [todos, sucursal]);
  const rol = useApp((e) => e.datos?.rol ?? "dueno");
  const [busqueda, setBusqueda] = useState("");
  const [elegido, setElegido] = useState<Producto | null>(null);
  const [nombre, setNombre] = useState("");
  const [marca, setMarca] = useState("");
  const [presentacion, setPresentacion] = useState("");
  const [unidad, setUnidad] = useState<string | null>(null);
  const [cantidad, setCantidad] = useState(1);
  const [obs, setObs] = useState("");
  const [upbTexto, setUpbTexto] = useState("");
  const [paso, setPaso] = useState<"buscar" | "datos">("buscar");
  const upbNum = parseNumeroAR(upbTexto);
  const upb = esAgrupada(unidad) && normalizarUnidad(unidad) !== "docena" && upbNum && upbNum > 1 ? upbNum : null;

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
    setUpbTexto(p.unidades_por_bulto ? String(p.unidades_por_bulto) : "");
    setPaso("datos");
  }

  function nuevo() {
    setElegido(null);
    setNombre(busqueda.trim().replace(/^./, (c) => c.toUpperCase()));
    setPaso("datos");
  }

  function guardar() {
    if (!nombre.trim()) return;
    const pedido = { producto_id: elegido?.id ?? null, nombre, marca: marca.trim() || null, presentacion: presentacion.trim() || null, unidad, unidades_por_bulto: upb };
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
          sucursal,
          unidades_por_bulto: upb,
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
      titulo={
        <span>
          {paso === "buscar" ? "Agregar producto" : nombreCompleto({ nombre: nombre || "Producto", marca, presentacion })}
          <span className="block text-base font-semibold text-gray-600">Para {nombreSucursal(sucursal)}</span>
        </span>
      }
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
          {esAgrupada(unidad) && normalizarUnidad(unidad) !== "docena" && <CampoContenido unidad={unidad} valor={upbTexto} onCambio={setUpbTexto} />}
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
  const [sucursal, setSucursal] = useState<Sucursal | null>(item.sucursal);
  const [upbTexto, setUpbTexto] = useState(item.unidades_por_bulto ? String(item.unidades_por_bulto) : "");
  const upbNum = parseNumeroAR(upbTexto);
  const upb = esAgrupada(unidad) && normalizarUnidad(unidad) !== "docena" && upbNum && upbNum > 1 ? upbNum : null;

  function guardar() {
    const d: Partial<Item> & { id: string } = { id: item.id };
    if (cantidad !== item.cantidad) d.cantidad = cantidad;
    if (unidad !== item.unidad) d.unidad = unidad;
    if ((marca.trim() || null) !== item.marca) d.marca = marca.trim() || null;
    if ((presentacion.trim() || null) !== item.presentacion) d.presentacion = presentacion.trim() || null;
    if (nombre.trim() && nombre.trim() !== item.nombre) d.nombre = nombre.trim();
    if ((obs.trim() || null) !== item.observaciones) d.observaciones = obs.trim() || null;
    if (sucursal && sucursal !== item.sucursal) d.sucursal = sucursal;
    if ((upb ?? null) !== (item.unidades_por_bulto ?? null)) d.unidades_por_bulto = upb;
    if (Object.keys(d).length > 1) {
      encolar({ tipo: "item.upsert", datos: d });
      avisar("Cambios guardados", "ok");
    }
    onCerrar();
  }


  return (
    <Hoja
      abierta
      onCerrar={onCerrar}
      titulo={
        <span>
          {nombreCompleto(item)}
          <EtiquetaSucursal sucursal={item.sucursal} className="ml-2 align-middle" />
        </span>
      }
      pie={
        <Boton color="verde" grande className="w-full" onClick={guardar}>
          GUARDAR
        </Boton>
      }
    >
      {(item.anotado_por || item.cambiado_por) && <QuienAnoto item={item} className="mb-2 !text-base" />}
      <SacarDeLaLista item={item} onSacado={onCerrar} />
      {extra}
      <Etiqueta>Cantidad</Etiqueta>
      <Contador valor={cantidad} onCambio={setCantidad} />
      <Etiqueta>¿En qué viene?</Etiqueta>
      <SelectorUnidad valor={unidad} onCambio={setUnidad} cantidad={cantidad} />
      {esAgrupada(unidad) && normalizarUnidad(unidad) !== "docena" && <CampoContenido unidad={unidad} valor={upbTexto} onCambio={setUpbTexto} />}
      <Etiqueta>Producto</Etiqueta>
      <input className="campo" value={nombre} onChange={(e) => setNombre(e.target.value)} />
      <div className="mt-3 grid grid-cols-2 gap-3">
        <input className="campo" value={marca} onChange={(e) => setMarca(e.target.value)} placeholder="Marca" />
        <input className="campo" value={presentacion} onChange={(e) => setPresentacion(e.target.value)} placeholder="Tamaño" />
      </div>
      <Etiqueta>Nota</Etiqueta>
      <input className="campo" value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Observaciones" />
      <Etiqueta>Sucursal</Etiqueta>
      <SelectorSucursal valor={sucursal} onCambio={setSucursal} />

    </Hoja>
  );
}

export function TextoCantidad({ item, className }: { item: Item; className?: string }) {
  return (
    <span className={cx("font-extrabold", className)}>
      {numero(item.cantidad)} <span className="font-bold">{etiquetaUnidad(item.unidad, item.cantidad)}</span>
      {item.unidades_por_bulto && esAgrupada(item.unidad) ? <span className="font-bold"> x{numero(item.unidades_por_bulto)}</span> : null}
    </span>
  );
}

/** "¿De cuántas unidades es cada caja?" (opcional): permite convertir y comparar precios sin adivinar. */
function CampoContenido({ unidad, valor, onCambio }: { unidad: string | null; valor: string; onCambio: (s: string) => void }) {
  return (
    <div className="mt-3 flex items-center gap-3">
      <span className="text-base font-semibold text-gray-700">Unidades por {etiquetaUnidad(unidad, 1)} (si sabés):</span>
      <div className="w-28">
        <CampoNumero valor={valor} onCambio={onCambio} placeholder="Ej: 12" />
      </div>
    </div>
  );
}

/** "Anotó Daya · 9:40" (y quién lo cambió, si fue otra persona). */
export function QuienAnoto({ item, className }: { item: Item; className?: string }) {
  if (!item.anotado_por && !item.cambiado_por) return null;
  const hora = (iso: string) => new Date(iso).toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Argentina/Buenos_Aires" });
  return (
    <span className={cx("block text-sm text-gray-500", className)}>
      {item.anotado_por && `Anotó ${item.anotado_por}${item.created_at ? ` · ${hora(item.created_at)}` : ""}`}
      {item.cambiado_por && item.cambiado_por !== item.anotado_por && `${item.anotado_por ? " · " : ""}Cambió ${item.cambiado_por}`}
    </span>
  );
}

/**
 * "Sacar de la lista", bien visible arriba de todo (para cuando se anotó algo por error).
 * Pide confirmación. Si ya se compró una parte, el modo dueño no puede borrarlo (se perdería lo pagado).
 */
export function SacarDeLaLista({ item, onSacado, compacto }: { item: Item; onSacado?: () => void; compacto?: boolean }) {
  const rol = useApp((e) => e.datos?.rol);
  const [confirmar, setConfirmar] = useState(false);
  const bloqueado = item.cantidad_comprada > 0 && rol === "dueno";

  function sacar() {
    encolar({ tipo: "item.borrar", datos: { id: item.id } });
    avisar(`${nombreCompleto(item)}: sacado de la lista`, "ok");
    setConfirmar(false);
    onSacado?.();
  }

  if (bloqueado) return compacto ? null : <p className="mb-3 rounded-xl bg-gray-100 px-3 py-2 text-base text-gray-600">Ya se compró una parte, por eso no se puede sacar. Podés cambiar la cantidad.</p>;
  if (!confirmar) {
    return (
      <button
        type="button"
        onClick={() => setConfirmar(true)}
        aria-label={`Sacar ${item.nombre} de la lista`}
        className={compacto ? "h-14 w-14 rounded-xl bg-red-50 text-2xl text-rojo active:bg-red-100" : "mb-3 w-full rounded-2xl border-2 border-rojo bg-white px-4 py-3 text-lg font-bold text-rojo active:bg-red-50"}
      >
        {compacto ? "🗑" : "🗑 Sacar de la lista (lo anoté mal / no va)"}
      </button>
    );
  }
  return (
    <Hoja
      abierta
      onCerrar={() => setConfirmar(false)}
      titulo="¿Sacarlo de la lista?"
      pie={
        <div className="flex gap-3">
          <Boton color="blanco" className="flex-1" onClick={() => setConfirmar(false)}>
            No
          </Boton>
          <Boton color="rojo" className="flex-1" onClick={sacar}>
            Sí, sacar
          </Boton>
        </div>
      }
    >
      <p className="text-xl">
        <b>
          {numero(item.cantidad)} {etiquetaUnidad(item.unidad, item.cantidad)} {nombreCompleto(item)}
        </b>
        {item.sucursal && <EtiquetaSucursal sucursal={item.sucursal} className="ml-2 align-middle" />}
      </p>
    </Hoja>
  );
}
