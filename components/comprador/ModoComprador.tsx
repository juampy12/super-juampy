"use client";
import { useState } from "react";
import { pesos } from "@/lib/calculos";
import { borrarDatosLocales, encolar, useApp } from "@/lib/cliente/store";
import { setProveedorActivo, useProveedorActivo } from "@/lib/cliente/proveedorActivo";
import { uuid } from "@/lib/calculos";
import { itemsDeSucursal, NOMBRE_SUCURSAL, type VistaSucursal } from "@/lib/sucursales";
import type { Item, Sucursal } from "@/lib/tipos";
import { ChipSucursal, PedirSucursal } from "../Sucursal";
import { Dictado, Microfono } from "../Dictado";
import { AgregarManual } from "../Productos";
import { BotonWhatsApp, ErroresPendientes, EstadoSync, Hoja, cx } from "../ui";
import { SIN_PRECIOS, useNombresProveedor } from "./comun";
import { ElegirProveedor } from "./ElegirProveedor";
import { Jornada } from "./Jornada";
import { Movimientos } from "./Movimientos";
import { ListaCompras } from "./ListaCompras";
import { Precios } from "./Precios";
import { Proveedores } from "./Proveedores";

const SIN_ITEMS: Item[] = [];
type Pestana = "lista" | "jornada" | "precios" | "proveedores";

export function ModoComprador({ vista, onModoDueno }: { vista: VistaSucursal; onModoDueno: () => void }) {
  const [pestana, setPestana] = useState<Pestana>("lista");
  // dictar / agregar siempre es PARA una sucursal; con "las dos" se pregunta antes
  const [dictando, setDictando] = useState<Sucursal | null>(null);
  const [manual, setManual] = useState<Sucursal | null>(null);
  const [pidiendo, setPidiendo] = useState<"dictar" | "agregar" | null>(null);
  const abrir = (que: "dictar" | "agregar") => {
    if (vista === "ambas") setPidiendo(que);
    else if (que === "dictar") setDictando(vista);
    else setManual(vista);
  };
  const [menu, setMenu] = useState(false);
  const [verMovimientos, setVerMovimientos] = useState(false);
  const [productoPrecios, setProductoPrecios] = useState<string | null>(null);
  const [eligiendoProv, setEligiendoProv] = useState(false);
  const activo = useProveedorActivo();
  const nombresProv = useNombresProveedor();
  const nombreActivo = activo ? nombresProv.get(activo) : undefined;
  const todos = useApp((e) => e.datos?.items ?? SIN_ITEMS);
  const items = itemsDeSucursal(todos, vista);
  const precios = useApp((e) => e.datos?.precios ?? SIN_PRECIOS);
  const jornada = useApp((e) => e.datos?.jornada ?? null);

  const total = items.length;
  const listos = items.filter((i) => i.estado === "comprado" || i.estado === "sin_stock").length;
  const pct = total ? Math.round((listos / total) * 100) : 0;
  const gastado = jornada
    ? precios.filter((p) => p.jornada_id === jornada.id && !p.anulado && (vista === "ambas" || p.sucursal === vista)).reduce((s, p) => s + p.importe_total, 0)
    : 0;

  return (
    <div className="mx-auto flex min-h-dvh max-w-xl flex-col">
      <header className="seguro-arriba sticky top-0 z-30 bg-white shadow-sm">
        <div className="flex items-center gap-2 px-3 py-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-super-juampy-header.png" alt="Super Juampy" className="h-10 w-auto" />
          <div className="flex-1 leading-tight">
            <div className="text-xs font-bold uppercase text-gray-500">{jornada ? (vista === "ambas" ? "Gastado hoy" : `Gastado hoy · ${NOMBRE_SUCURSAL[vista]}`) : "Sin jornada abierta"}</div>
            <div className="text-xl font-extrabold">{pesos(gastado)}</div>
          </div>
          <EstadoSync />
          <button onClick={() => setMenu(true)} className="rounded-xl bg-gray-100 px-3 py-2 text-xl font-bold" aria-label="Menú">
            ⋯
          </button>
        </div>
        <ChipSucursal vista={vista} className="mx-3 mb-2 w-[calc(100%-1.5rem)]" />
        <button onClick={() => setEligiendoProv(true)} className={cx("mx-3 mb-2 flex w-[calc(100%-1.5rem)] items-center justify-between rounded-xl px-3 py-2 text-left", nombreActivo ? "bg-azul text-white" : "border-2 border-dashed border-azul text-azul")}>
          <span className="text-base font-bold">🏪 {nombreActivo ? `Comprando en ${nombreActivo}` : "Elegí en qué mayorista estás"}</span>
          <span className="text-sm font-semibold opacity-90">{nombreActivo ? "Cambiar" : "Elegir"}</span>
        </button>
        <div className="px-3 pb-2">
          <div className="flex justify-between text-sm font-semibold text-gray-600">
            <span>
              {listos} de {total} resueltos
            </span>
            <span>{pct}%</span>
          </div>
          <div className="mt-1 h-3 overflow-hidden rounded-full bg-gray-200" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-lima transition-all" style={{ width: `${pct}%` }} />
          </div>
        </div>
      </header>
      <ErroresPendientes />

      <main className="flex-1 p-3 pb-44">
        {pestana === "lista" && (
          <ListaCompras
            vista={vista}
            onVerProducto={(id) => {
              setProductoPrecios(id);
              setPestana("precios");
            }}
          />
        )}
        {pestana === "jornada" && <Jornada />}
        {pestana === "precios" && <Precios productoInicial={productoPrecios} onLimpiarInicial={() => setProductoPrecios(null)} />}
        {pestana === "proveedores" && <Proveedores />}
      </main>

      {pestana === "lista" && (
        <div className="fixed inset-x-0 bottom-[76px] z-20 mx-auto flex max-w-xl justify-end gap-2 px-3 pb-[env(safe-area-inset-bottom)]">
          <button onClick={() => abrir("dictar")} className="flex items-center gap-2 rounded-full bg-rojo px-5 py-3 text-lg font-bold text-white shadow-lg" aria-label="Dictar">
            <Microfono className="h-6 w-6" /> Dictar
          </button>
          <button onClick={() => abrir("agregar")} className="rounded-full bg-azul px-5 py-3 text-lg font-bold text-white shadow-lg">
            + Agregar
          </button>
        </div>
      )}

      <nav className="seguro-abajo fixed inset-x-0 bottom-0 z-30 mx-auto grid max-w-xl grid-cols-4 border-t border-gray-200 bg-white">
        {(
          [
            ["lista", "☰", "Lista"],
            ["jornada", "$", "Jornada"],
            ["precios", "📈", "Precios"],
            ["proveedores", "🏪", "Proveedores"],
          ] as [Pestana, string, string][]
        ).map(([p, icono, texto]) => (
          <button key={p} onClick={() => setPestana(p)} className={cx("flex flex-col items-center gap-0.5 border-t-4 py-2 text-sm font-bold", pestana === p ? "border-lima text-rojo" : "border-transparent text-gray-500")}>
            <span className="text-2xl leading-none" aria-hidden>
              {icono}
            </span>
            {texto}
          </button>
        ))}
      </nav>

      {dictando && <Dictado sucursal={dictando} onCerrar={() => setDictando(null)} titulo="Dictar productos o cambios" />}
      {pidiendo && (
        <PedirSucursal
          titulo={pidiendo === "dictar" ? "¿Para qué sucursal vas a dictar?" : "¿Para qué sucursal es?"}
          onCerrar={() => setPidiendo(null)}
          onElegir={(s) => {
            if (pidiendo === "dictar") setDictando(s);
            else setManual(s);
            setPidiendo(null);
          }}
        />
      )}
      {eligiendoProv && (
        <ElegirProveedor
          onCerrar={() => setEligiendoProv(false)}
          onElegir={(id, nombreNuevo) => {
            if (id) setProveedorActivo(id);
            else if (nombreNuevo) {
              const nuevoId = uuid();
              encolar({ tipo: "proveedor.upsert", datos: { id: nuevoId, nombre: nombreNuevo } });
              setProveedorActivo(nuevoId);
            }
            setEligiendoProv(false);
          }}
        />
      )}
      {verMovimientos && <Movimientos onCerrar={() => setVerMovimientos(false)} />}
      {manual && <AgregarManual sucursal={manual} onCerrar={() => setManual(null)} />}
      <Hoja abierta={menu} onCerrar={() => setMenu(false)} titulo="Opciones">
        <div className="flex flex-col gap-3">
          <button
            onClick={() => {
              setMenu(false);
              onModoDueno();
            }}
            className="rounded-2xl border-2 border-gray-200 bg-white px-4 py-4 text-left text-lg font-bold"
          >
            👴 Ver como lo ve papá (modo dueño)
          </button>
          <button
            onClick={() => {
              setMenu(false);
              setVerMovimientos(true);
            }}
            className="rounded-2xl border-2 border-gray-200 bg-white px-4 py-4 text-left text-lg font-bold"
          >
            📋 Quién anotó o cambió qué
          </button>
          <BotonWhatsApp items={items} />
          <a href="/api/exportar?tipo=historial" className="rounded-2xl border-2 border-gray-200 bg-white px-4 py-4 text-lg font-bold">
            ⬇ Exportar historial de precios (Excel / CSV)
          </a>
          <a
            href="/salir"
            onClick={() => borrarDatosLocales()}
            className="rounded-2xl border-2 border-rojo bg-white px-4 py-4 text-lg font-bold text-rojo"
          >
            Cerrar sesión en este celular
          </a>
        </div>
      </Hoja>
    </div>
  );
}
