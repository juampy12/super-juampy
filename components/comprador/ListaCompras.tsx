"use client";
import { useMemo, useState } from "react";
import { cantidadDescontada, compararProveedores, etiquetaUnidad, nombreCompleto, normalizarTexto, numero, pesos, ultimoPrecio } from "@/lib/calculos";
import { avisar, encolar, useApp } from "@/lib/cliente/store";
import { agruparPorProducto, falta, itemsDeSucursal, nombreSucursal, type GrupoLista, type VistaSucursal } from "@/lib/sucursales";
import type { Item, Precio } from "@/lib/tipos";
import { EtiquetaSucursal } from "../Sucursal";
import { EditarItem, QuienAnoto } from "../Productos";
import { BotonWhatsApp, Boton, Vacio, cx, fechaCorta, fechaHora } from "../ui";
import { RegistrarCompra } from "./RegistrarCompra";
import { SIN_PRECIOS, textoPrecioRegistro, useNombresProveedor } from "./comun";

const SIN_ITEMS: Item[] = [];
type Filtro = "pendientes" | "comprados" | "sin_stock" | "todos";

export function ListaCompras({ vista, onVerProducto }: { vista: VistaSucursal; onVerProducto: (producto_id: string) => void }) {
  const todos = useApp((e) => e.datos?.items ?? SIN_ITEMS);
  const items = useMemo(() => itemsDeSucursal(todos, vista), [todos, vista]);
  const precios = useApp((e) => e.datos?.precios ?? SIN_PRECIOS);
  const consultas = useApp((e) => e.datos?.consultas ?? SIN_PRECIOS);
  const registros = useMemo(() => [...precios, ...consultas], [precios, consultas]);
  const nombresProv = useNombresProveedor();
  const [filtro, setFiltro] = useState<Filtro>("pendientes");
  const [modoRegistro, setModoRegistro] = useState<"compra" | "consulta">("compra");
  const [buscar, setBuscar] = useState("");
  const [abierto, setAbierto] = useState<string | null>(null);
  // renglones que se están registrando (más de uno = compra en conjunto para las dos sucursales)
  const [registrando, setRegistrando] = useState<string[] | null>(null);

  const cuenta = {
    pendientes: items.filter((i) => i.estado === "pendiente" || i.estado === "parcial").length,
    comprados: items.filter((i) => i.estado === "comprado").length,
    sin_stock: items.filter((i) => i.estado === "sin_stock").length,
    todos: items.length,
  };

  const visibles = useMemo(() => {
    const q = normalizarTexto(buscar);
    return items
      .filter((i) => {
        if (filtro === "pendientes" && !(i.estado === "pendiente" || i.estado === "parcial")) return false;
        if (filtro === "comprados" && i.estado !== "comprado") return false;
        if (filtro === "sin_stock" && i.estado !== "sin_stock") return false;
        if (q && !normalizarTexto(nombreCompleto(i)).includes(q)) return false;
        return true;
      })
      .sort((a, b) => a.orden - b.orden);
  }, [items, filtro, buscar]);

  // con "las dos": el mismo producto pedido por ambas sucursales va en un solo renglón
  const filas: GrupoLista[] = useMemo(
    () => (vista === "ambas" ? agruparPorProducto(visibles) : visibles.map((i) => ({ clave: i.id, items: [i] }))),
    [visibles, vista],
  );
  const itemAbierto = items.find((i) => i.id === abierto);
  const itemsRegistrando = (registrando ?? []).map((id) => items.find((i) => i.id === id)).filter((i): i is Item => !!i);

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-4 gap-1 rounded-2xl bg-gray-200 p-1">
        {(
          [
            ["pendientes", "Faltan"],
            ["comprados", "Listos"],
            ["sin_stock", "No hay"],
            ["todos", "Todos"],
          ] as [Filtro, string][]
        ).map(([f, t]) => (
          <button key={f} onClick={() => setFiltro(f)} className={cx("rounded-xl px-1 py-2 text-base font-bold", filtro === f ? "bg-white shadow" : "text-gray-600")}>
            {t}
            <span className="block text-sm">{cuenta[f]}</span>
          </button>
        ))}
      </div>
      {items.length > 0 && <BotonWhatsApp items={items} className="w-full !py-2 !text-base" />}
      {vista === "ambas" && cuenta.pendientes > 0 && (
        <p className="rounded-xl bg-gray-100 px-3 py-2 text-sm text-gray-700">Lo que piden las dos sucursales aparece junto: cargás el precio una vez y se reparte solo.</p>
      )}
      {items.length > 8 && <input className="campo !py-3 !text-lg" placeholder="Buscar en la lista…" value={buscar} onChange={(e) => setBuscar(e.target.value)} />}

      {visibles.length === 0 ? (
        <Vacio>{filtro === "pendientes" && items.length > 0 ? "¡No falta nada! 🎉" : "No hay productos acá."}</Vacio>
      ) : (
        <ul className="flex flex-col gap-2">
          {filas.map((f) =>
            f.items.length === 1 ? (
              <FilaItem
                key={f.clave}
                item={f.items[0]}
                mostrarSucursal={vista === "ambas" || !f.items[0].sucursal}
                precios={precios}
                registros={registros}
                nombresProv={nombresProv}
                onAbrir={() => setAbierto(f.items[0].id)}
                onRegistrar={() => {
                  setModoRegistro("compra");
                  setRegistrando([f.items[0].id]);
                }}
              />
            ) : (
              <FilaGrupo
                key={f.clave}
                items={f.items}
                precios={precios}
                registros={registros}
                nombresProv={nombresProv}
                onAbrir={(id) => setAbierto(id)}
                onRegistrar={() => {
                  setModoRegistro("compra");
                  setRegistrando(f.items.filter((i) => i.estado !== "comprado" && i.estado !== "sin_stock").map((i) => i.id));
                }}
              />
            ),
          )}
        </ul>
      )}

      {itemAbierto && (
        <EditarItem
          key={itemAbierto.id}
          item={itemAbierto}
          onCerrar={() => setAbierto(null)}
          extra={
            <AccionesItem
              item={itemAbierto}
              precios={precios}
              nombresProv={nombresProv}
              onRegistrar={(modo) => {
                setAbierto(null);
                setModoRegistro(modo);
                setRegistrando([itemAbierto.id]);
              }}
              onVerPrecios={
                itemAbierto.producto_id && !itemAbierto.producto_id.startsWith("local")
                  ? () => {
                      setAbierto(null);
                      onVerProducto(itemAbierto.producto_id as string);
                    }
                  : undefined
              }
            />
          }
        />
      )}
      {itemsRegistrando.length > 0 && (
        <RegistrarCompra key={itemsRegistrando.map((i) => i.id).join() + modoRegistro} items={itemsRegistrando} modoInicial={modoRegistro} onCerrar={() => setRegistrando(null)} />
      )}
    </div>
  );
}

function FilaItem({
  item: i,
  mostrarSucursal,
  precios,
  registros,
  nombresProv,
  onAbrir,
  onRegistrar,
}: {
  item: Item;
  mostrarSucursal?: boolean;
  precios: Precio[];
  registros: Precio[];
  nombresProv: Map<string, string>;
  onAbrir: () => void;
  onRegistrar: () => void;
}) {
  const ultimo = i.producto_id ? ultimoPrecio(precios, i.producto_id) : null;
  const mejor = i.producto_id && ultimo ? compararProveedores(registros, i.producto_id, ultimo).find((f) => f.es_minimo && f.valor != null) : undefined;
  const comprado = i.estado === "comprado";
  return (
    <li
      className={cx(
        "flex items-stretch gap-2 rounded-2xl border-2 bg-white shadow-sm",
        comprado ? "border-green-300 bg-green-50" : i.estado === "sin_stock" ? "border-gray-300 bg-gray-100" : i.estado === "parcial" ? "border-amber-300" : "border-gray-200",
      )}
    >
      <button onClick={onAbrir} className="flex-1 px-3 py-3 text-left">
        <div className="flex flex-wrap items-baseline gap-x-2">
          {mostrarSucursal && <EtiquetaSucursal sucursal={i.sucursal} className="self-center" />}
          <span className={cx("text-xl font-extrabold", comprado ? "text-green-800" : "text-rojo")}>
            {i.estado === "parcial" ? `${numero(i.cantidad_comprada)} de ${numero(i.cantidad)}` : numero(i.cantidad)} {etiquetaUnidad(i.unidad, i.cantidad)}
            {i.unidades_por_bulto ? ` x${numero(i.unidades_por_bulto)}` : ""}
          </span>
          {comprado && <span className="text-base font-bold text-green-800">✓ Comprado</span>}
          {i.estado === "sin_stock" && <span className="text-base font-bold text-gray-600">✗ Sin stock</span>}
          {i._local && <span className="rounded bg-amber-100 px-1 text-xs font-bold text-amber-800">📱 en el celular, falta enviar</span>}
        </div>
        <div className={cx("text-lg font-semibold leading-tight", comprado && "line-through decoration-2 opacity-70")}>{nombreCompleto(i)}</div>
        {i.observaciones && <div className="text-sm text-gray-600">📝 {i.observaciones}</div>}
        <QuienAnoto item={i} />
        {ultimo && (
          <div className="mt-1 text-sm text-gray-600">
            Pagado: <b>{textoPrecioRegistro(ultimo)}</b> · {nombresProv.get(ultimo.proveedor_id)} · {fechaCorta(ultimo.fecha)}
          </div>
        )}
        {mejor && ultimo && mejor.proveedor_id !== ultimo.proveedor_id && (
          <div className="text-sm font-semibold text-green-700">
            ★ Más barato: {nombresProv.get(mejor.proveedor_id)} {textoPrecioRegistro(mejor.registro)} ({mejor.registro.tipo === "consulta" ? "consultado" : "pagado"} {fechaCorta(mejor.registro.fecha)})
          </div>
        )}
      </button>
      {!comprado && i.estado !== "sin_stock" && (
        <button onClick={onRegistrar} className="m-2 flex w-16 flex-col items-center justify-center rounded-xl bg-verde text-white active:brightness-90" aria-label={`Registrar compra de ${i.nombre}`}>
          <span className="text-2xl font-extrabold">$</span>
          <span className="text-xs font-bold">COMPRÉ</span>
        </button>
      )}
    </li>
  );
}

/** Mismo producto pedido por las dos sucursales: un renglón, con la parte de cada una. */
function FilaGrupo({
  items,
  precios,
  registros,
  nombresProv,
  onAbrir,
  onRegistrar,
}: {
  items: Item[];
  precios: Precio[];
  registros: Precio[];
  nombresProv: Map<string, string>;
  onAbrir: (id: string) => void;
  onRegistrar: () => void;
}) {
  const i0 = items[0];
  const totalFalta = items.reduce((s, i) => s + (i.estado === "sin_stock" ? 0 : falta(i)), 0);
  const todoListo = items.every((i) => i.estado === "comprado" || i.estado === "sin_stock");
  const ultimo = i0.producto_id ? ultimoPrecio(precios, i0.producto_id) : null;
  const mejor = i0.producto_id && ultimo ? compararProveedores(registros, i0.producto_id, ultimo).find((f) => f.es_minimo && f.valor != null) : undefined;
  return (
    <li className={cx("flex items-stretch gap-2 rounded-2xl border-2 bg-white shadow-sm", todoListo ? "border-green-300 bg-green-50" : "border-gray-800")}>
      <div className="flex-1 px-3 py-3">
        <button onClick={() => onAbrir(i0.id)} className="block w-full text-left">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="rounded-md bg-gray-800 px-1.5 py-0.5 text-xs font-bold text-white">LAS DOS</span>
            <span className={cx("text-xl font-extrabold", todoListo ? "text-green-800" : "text-rojo")}>
              {todoListo ? "✓ Comprado" : `Faltan ${numero(totalFalta)} ${etiquetaUnidad(i0.unidad, totalFalta)}${i0.unidades_por_bulto ? ` x${numero(i0.unidades_por_bulto)}` : ""}`}
            </span>
          </div>
          <div className="text-lg font-semibold leading-tight">{nombreCompleto(i0)}</div>
        </button>
        <div className="mt-1 flex flex-wrap gap-2">
          {items.map((i) => (
            <button key={i.id} onClick={() => onAbrir(i.id)} className="flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-2 py-1 text-sm font-semibold">
              <EtiquetaSucursal sucursal={i.sucursal} />
              {i.estado === "parcial" ? `${numero(i.cantidad_comprada)} de ${numero(i.cantidad)}` : numero(i.cantidad)}
              {i.estado === "comprado" && " ✓"}
              {i.estado === "sin_stock" && " ✗"}
              {i._local && " 📱"}
              {i.anotado_por && <span className="font-normal text-gray-500">· {i.anotado_por}</span>}
            </button>
          ))}
        </div>
        {items.some((i) => i.observaciones) && (
          <div className="mt-1 text-sm text-gray-600">
            {items.filter((i) => i.observaciones).map((i) => `📝 ${nombreSucursal(i.sucursal, true)}: ${i.observaciones}`).join(" · ")}
          </div>
        )}
        {ultimo && (
          <div className="mt-1 text-sm text-gray-600">
            Pagado: <b>{textoPrecioRegistro(ultimo)}</b> · {nombresProv.get(ultimo.proveedor_id)} · {fechaCorta(ultimo.fecha)}
          </div>
        )}
        {mejor && ultimo && mejor.proveedor_id !== ultimo.proveedor_id && (
          <div className="text-sm font-semibold text-green-700">
            ★ Más barato: {nombresProv.get(mejor.proveedor_id)} {textoPrecioRegistro(mejor.registro)}
          </div>
        )}
      </div>
      {!todoListo && (
        <button onClick={onRegistrar} className="m-2 flex w-16 flex-col items-center justify-center rounded-xl bg-verde text-white active:brightness-90" aria-label={`Registrar compra de ${i0.nombre} para las dos sucursales`}>
          <span className="text-2xl font-extrabold">$</span>
          <span className="text-xs font-bold">COMPRÉ</span>
        </button>
      )}
    </li>
  );
}

function AccionesItem({
  item,
  precios,
  nombresProv,
  onRegistrar,
  onVerPrecios,
}: {
  item: Item;
  precios: Precio[];
  nombresProv: Map<string, string>;
  onRegistrar: (modo: "compra" | "consulta") => void;
  onVerPrecios?: () => void;
}) {
  const compras = precios.filter((p) => p.item_id === item.id && !p.anulado);
  const [anulando, setAnulando] = useState<string | null>(null);
  const sinStock = item.estado === "sin_stock";
  return (
    <div className="mb-2 flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3">
        <Boton color="verde" className="py-4" onClick={() => onRegistrar("compra")}>
          $ Registrar compra
        </Boton>
        <Boton
          color={sinStock ? "gris" : "blanco"}
          className="py-4"
          onClick={() => {
            encolar({ tipo: "item.upsert", datos: { id: item.id, estado: sinStock ? "pendiente" : "sin_stock" } });
            avisar(sinStock ? "Vuelve a pendientes" : "Marcado sin stock", "ok");
          }}
        >
          {sinStock ? "↺ Sí hay" : "✗ No hay stock"}
        </Boton>
      </div>
      <Boton color="blanco" onClick={() => onRegistrar("consulta")}>
        🔎 Anotar precio consultado (sin comprar)
      </Boton>
      {onVerPrecios && (
        <Boton color="blanco" onClick={onVerPrecios}>
          📈 Ver historial y comparar precios
        </Boton>
      )}
      {compras.length > 0 && (
        <div className="rounded-2xl border-2 border-green-200 bg-green-50 p-3">
          <div className="mb-1 font-bold text-green-900">Compras registradas de este producto</div>
          <ul className="flex flex-col gap-2">
            {compras.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-2 text-base">
                <span>
                  {numero(c.cantidad)} {etiquetaUnidad(c.unidad, c.cantidad)}
                  {c.unidades_por_bulto ? ` x${numero(c.unidades_por_bulto)}` : ""} · {pesos(c.precio_neto)} · {nombresProv.get(c.proveedor_id)}
                  <span className="block text-sm text-gray-600">
                    {fechaHora(c.fecha)} · Total {pesos(c.importe_total)}
                    {cantidadDescontada(c) !== c.cantidad && ` · descontó ${numero(cantidadDescontada(c))} ${etiquetaUnidad(item.unidad, cantidadDescontada(c))} de la lista`}
                  </span>
                  {(c as Precio & { _local?: boolean })._local && <span className="block text-xs font-bold text-amber-800">📱 en el celular, falta enviar</span>}
                </span>
                {anulando === c.id ? (
                  <span className="flex gap-1">
                    <button
                      onClick={() => {
                        encolar({ tipo: "precio.anular", datos: { id: c.id } });
                        setAnulando(null);
                        avisar("Compra anulada", "ok");
                      }}
                      className="rounded-lg bg-rojo px-3 py-2 text-sm font-bold text-white"
                    >
                      Sí, anular
                    </button>
                    <button onClick={() => setAnulando(null)} className="rounded-lg bg-gray-200 px-3 py-2 text-sm font-bold">
                      No
                    </button>
                  </span>
                ) : (
                  <button onClick={() => setAnulando(c.id)} className="rounded-lg border border-rojo px-3 py-2 text-sm font-bold text-rojo">
                    Anular
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
