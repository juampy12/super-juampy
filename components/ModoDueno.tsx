"use client";
// Modo dueño: tres acciones, botones gigantes, nada de estadísticas.
import { useState } from "react";
import { nombreCompleto } from "@/lib/calculos";
import { encolar, useApp } from "@/lib/cliente/store";
import { itemsDeSucursal, NOMBRE_SUCURSAL, SUCURSALES, type VistaSucursal } from "@/lib/sucursales";
import type { Item, Sucursal } from "@/lib/tipos";
import { Dictado, Microfono } from "./Dictado";
import { AgregarManual, EditarItem, QuienAnoto, SacarDeLaLista, TextoCantidad } from "./Productos";
import { ChipSucursal, EtiquetaSucursal, PedirSucursal } from "./Sucursal";
import { BotonWhatsApp, ErroresPendientes, EstadoSync, Vacio, cx } from "./ui";

const SIN_ITEMS: Item[] = [];

export function ModoDueno({ vista: sucursal, onVolver }: { vista: VistaSucursal; onVolver?: () => void }) {
  const [vista, setVista] = useState<"inicio" | "lista">("inicio");
  // dictar / agregar siempre es PARA una sucursal; con "las dos" se pregunta antes
  const [dictando, setDictando] = useState<Sucursal | null>(null);
  const [manual, setManual] = useState<Sucursal | null>(null);
  const [pidiendo, setPidiendo] = useState<"dictar" | "agregar" | null>(null);
  const abrir = (que: "dictar" | "agregar") => {
    if (sucursal === "ambas") setPidiendo(que);
    else if (que === "dictar") setDictando(sucursal);
    else setManual(sucursal);
  };
  const todos = useApp((e) => e.datos?.items ?? SIN_ITEMS);
  const items = itemsDeSucursal(todos, sucursal);
  const pendientes = items.filter((i) => i.estado !== "comprado").length;

  return (
    <div className="mx-auto flex min-h-dvh max-w-xl flex-col">
      <header className="seguro-arriba flex items-center gap-3 bg-white px-4 py-2 shadow-sm">
        {vista === "lista" ? (
          <button onClick={() => setVista("inicio")} className="rounded-xl bg-gray-100 px-4 py-3 text-lg font-bold">
            ← Inicio
          </button>
        ) : (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src="/logo-super-juampy-header.png" alt="Super Juampy" className="h-14 w-auto" />
        )}
        <div className="flex-1" />
        <EstadoSync />
        {onVolver && (
          <button onClick={onVolver} className="rounded-xl bg-gray-100 px-3 py-2 text-sm font-bold text-gray-700">
            Modo comprador
          </button>
        )}
      </header>
      <ChipSucursal vista={sucursal} className="mx-4 mt-3" />
      <ErroresPendientes />

      {vista === "inicio" ? (
        <main className="flex flex-1 flex-col gap-4 p-4">
          <button onClick={() => abrir("dictar")} className="flex flex-[3] flex-col items-center justify-center gap-4 rounded-3xl bg-rojo p-6 text-white shadow-lg active:bg-rojo-oscuro">
            <Microfono className="h-24 w-24" />
            <span className="text-center text-3xl font-extrabold leading-tight">
              DICTAR LISTA
              <br />
              DE COMPRAS
            </span>
          </button>
          <button onClick={() => abrir("agregar")} className="flex flex-1 items-center justify-center gap-3 rounded-3xl bg-azul p-5 text-2xl font-extrabold text-white shadow-lg active:bg-azul-oscuro">
            <span className="text-4xl" aria-hidden>
              ✎
            </span>
            AGREGAR A MANO
          </button>
          <button onClick={() => setVista("lista")} className="flex flex-1 items-center justify-center gap-3 rounded-3xl border-4 border-gray-300 bg-white p-5 text-2xl font-extrabold text-gray-900 shadow active:bg-gray-100">
            <span className="text-4xl" aria-hidden>
              ☰
            </span>
            VER LISTA
            <span className="rounded-full bg-lima px-3 py-1 text-xl text-gray-900">{pendientes}</span>
          </button>
        </main>
      ) : (
        <ListaDueno sucursal={sucursal} onDictar={() => abrir("dictar")} onAgregar={() => abrir("agregar")} />
      )}

      {dictando && <Dictado sucursal={dictando} onCerrar={() => setDictando(null)} />}
      {manual && <AgregarManual sucursal={manual} onCerrar={() => setManual(null)} />}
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
    </div>
  );
}

function ListaDueno({ sucursal, onDictar, onAgregar }: { sucursal: VistaSucursal; onDictar: () => void; onAgregar: () => void }) {
  const todos = useApp((e) => e.datos?.items ?? SIN_ITEMS);
  const items = itemsDeSucursal(todos, sucursal);
  const [editando, setEditando] = useState<Item | null>(null);
  const ordenar = (xs: Item[]) => [...xs].sort((a, b) => Number(a.estado === "comprado") - Number(b.estado === "comprado") || a.orden - b.orden);
  // con "las dos": una sección por sucursal (y los viejos sin sucursal al final)
  const secciones: { s: Sucursal | null; items: Item[] }[] =
    sucursal === "ambas"
      ? ([...SUCURSALES, null] as (Sucursal | null)[]).map((s) => ({ s, items: ordenar(items.filter((i) => (i.sucursal ?? null) === s)) })).filter((x) => x.items.length > 0)
      : [{ s: sucursal, items: ordenar(items) }];

  return (
    <>
      <main className="flex-1 p-4 pb-40">
        <h1 className="mb-3 text-3xl font-extrabold leading-tight">
          Lista de compras
          <span className="block text-xl font-bold text-gray-600">{sucursal === "ambas" ? "Las dos sucursales" : NOMBRE_SUCURSAL[sucursal]}</span>
        </h1>
        {items.length > 0 && <BotonWhatsApp items={items} className="mb-4 w-full" />}
        {items.length === 0 ? (
          <Vacio>La lista está vacía. Tocá «Dictar» para empezar.</Vacio>
        ) : (
          secciones.map((sec) => (
            <section key={sec.s ?? "sin"} className="mb-5">
              {sucursal === "ambas" && (
                <h2 className="mb-2 flex items-center gap-2 text-2xl font-extrabold">
                  <EtiquetaSucursal sucursal={sec.s} className="!text-base" /> {sec.s ? NOMBRE_SUCURSAL[sec.s] : "Sin sucursal"}
                </h2>
              )}
              <ul className="flex flex-col gap-3">
                {sec.items.map((i) => (
                  <FilaDueno key={i.id} i={i} mostrarSinSucursal={sucursal !== "ambas"} onEditar={() => setEditando(i)} />
                ))}
              </ul>
            </section>
          ))
        )}
      </main>
      <div className="seguro-abajo fixed inset-x-0 bottom-0 mx-auto flex max-w-xl gap-3 border-t border-gray-200 bg-white/95 px-4 pt-3 backdrop-blur">
        <button onClick={onDictar} className="flex flex-[2] items-center justify-center gap-2 rounded-2xl bg-rojo py-4 text-xl font-extrabold text-white">
          <Microfono className="h-8 w-8" /> DICTAR
        </button>
        <button onClick={onAgregar} className="flex-1 rounded-2xl bg-azul py-4 text-xl font-extrabold text-white">
          + AGREGAR
        </button>
      </div>
      {editando && <EditarItem item={items.find((x) => x.id === editando.id) ?? editando} onCerrar={() => setEditando(null)} />}
    </>
  );
}

function FilaDueno({ i, mostrarSinSucursal, onEditar }: { i: Item; mostrarSinSucursal: boolean; onEditar: () => void }) {
  return (
    <li className={cx("flex items-center gap-3 rounded-2xl border-2 bg-white p-3 shadow-sm", i.estado === "comprado" ? "border-green-300 opacity-70" : "border-gray-200")}>
      <button onClick={onEditar} className="flex-1 text-left">
        <TextoCantidad item={i} className="block text-2xl text-rojo" />
        {mostrarSinSucursal && !i.sucursal && <EtiquetaSucursal sucursal={null} className="mb-1 inline-block" />}
        <span className="block text-xl font-semibold leading-tight">{nombreCompleto(i)}</span>
        {i.observaciones && <span className="block text-base text-gray-600">{i.observaciones}</span>}
        <QuienAnoto item={i} />
        {i.estado === "comprado" && <span className="mt-1 inline-block rounded-lg bg-green-100 px-2 py-0.5 text-base font-bold text-green-800">✓ Comprado</span>}
        {i.estado === "parcial" && <span className="mt-1 inline-block rounded-lg bg-amber-100 px-2 py-0.5 text-base font-bold text-amber-800">Comprado en parte</span>}
        {i.estado === "sin_stock" && <span className="mt-1 inline-block rounded-lg bg-gray-200 px-2 py-0.5 text-base font-bold text-gray-700">✗ No había</span>}
        {i._local && <span className="mt-1 block text-sm font-bold text-amber-800">📱 Guardado en el celular, falta enviar</span>}
      </button>
      <div className="flex flex-col gap-2">
        <button aria-label={`Sumar uno a ${i.nombre}`} onClick={() => encolar({ tipo: "item.sumar", datos: { id: i.id, delta: 1, unidad: i.unidad } })} className="h-14 w-14 rounded-xl bg-gray-200 text-3xl font-bold active:bg-gray-300">
          +
        </button>
        {i.cantidad > 1 ? (
          <button
            aria-label={`Restar uno a ${i.nombre}`}
            onClick={() => encolar({ tipo: "item.sumar", datos: { id: i.id, delta: -1, unidad: i.unidad } })}
            className="h-14 w-14 rounded-xl bg-gray-200 text-3xl font-bold active:bg-gray-300"
          >
            −
          </button>
        ) : (
          // con 1, en vez de "−" se puede sacar directo (pide confirmación)
          <SacarDeLaLista item={i} compacto />
        )}
      </div>
    </li>
  );
}
