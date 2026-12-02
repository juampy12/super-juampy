"use client";
// Modo dueño: tres acciones, botones gigantes, nada de estadísticas.
import { useState } from "react";
import { nombreCompleto } from "@/lib/calculos";
import { encolar, useApp } from "@/lib/cliente/store";
import { itemsDeSucursal, NOMBRE_SUCURSAL } from "@/lib/sucursales";
import type { Item, Sucursal } from "@/lib/tipos";
import { Dictado, Microfono } from "./Dictado";
import { AgregarManual, EditarItem, TextoCantidad } from "./Productos";
import { ChipSucursal, EtiquetaSucursal } from "./Sucursal";
import { BotonWhatsApp, ErroresPendientes, EstadoSync, Vacio, cx } from "./ui";

const SIN_ITEMS: Item[] = [];

export function ModoDueno({ sucursal, onVolver }: { sucursal: Sucursal; onVolver?: () => void }) {
  const [vista, setVista] = useState<"inicio" | "lista">("inicio");
  const [dictando, setDictando] = useState(false);
  const [manual, setManual] = useState(false);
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
          <button onClick={() => setDictando(true)} className="flex flex-[3] flex-col items-center justify-center gap-4 rounded-3xl bg-rojo p-6 text-white shadow-lg active:bg-rojo-oscuro">
            <Microfono className="h-24 w-24" />
            <span className="text-center text-3xl font-extrabold leading-tight">
              DICTAR LISTA
              <br />
              DE COMPRAS
            </span>
          </button>
          <button onClick={() => setManual(true)} className="flex flex-1 items-center justify-center gap-3 rounded-3xl bg-azul p-5 text-2xl font-extrabold text-white shadow-lg active:bg-azul-oscuro">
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
        <ListaDueno sucursal={sucursal} onDictar={() => setDictando(true)} onAgregar={() => setManual(true)} />
      )}

      {dictando && <Dictado sucursal={sucursal} onCerrar={() => setDictando(false)} />}
      {manual && <AgregarManual sucursal={sucursal} onCerrar={() => setManual(false)} />}
    </div>
  );
}

function ListaDueno({ sucursal, onDictar, onAgregar }: { sucursal: Sucursal; onDictar: () => void; onAgregar: () => void }) {
  const todos = useApp((e) => e.datos?.items ?? SIN_ITEMS);
  const items = itemsDeSucursal(todos, sucursal);
  const [editando, setEditando] = useState<Item | null>(null);
  const ordenados = [...items].sort((a, b) => Number(a.estado === "comprado") - Number(b.estado === "comprado") || a.orden - b.orden);

  return (
    <>
      <main className="flex-1 p-4 pb-40">
        <h1 className="mb-3 text-3xl font-extrabold leading-tight">
          Lista de compras
          <span className="block text-xl font-bold text-gray-600">{NOMBRE_SUCURSAL[sucursal]}</span>
        </h1>
        {items.length > 0 && <BotonWhatsApp items={items} className="mb-4 w-full" />}
        {ordenados.length === 0 ? (
          <Vacio>La lista está vacía. Tocá «Dictar» para empezar.</Vacio>
        ) : (
          <ul className="flex flex-col gap-3">
            {ordenados.map((i) => (
              <li key={i.id} className={cx("flex items-center gap-3 rounded-2xl border-2 bg-white p-3 shadow-sm", i.estado === "comprado" ? "border-green-300 opacity-70" : "border-gray-200")}>
                <button onClick={() => setEditando(i)} className="flex-1 text-left">
                  <TextoCantidad item={i} className="block text-2xl text-rojo" />
                  {!i.sucursal && <EtiquetaSucursal sucursal={null} className="mb-1 inline-block" />}
                  <span className="block text-xl font-semibold leading-tight">{nombreCompleto(i)}</span>
                  {i.observaciones && <span className="block text-base text-gray-600">{i.observaciones}</span>}
                  {i.estado === "comprado" && <span className="mt-1 inline-block rounded-lg bg-green-100 px-2 py-0.5 text-base font-bold text-green-800">✓ Comprado</span>}
                  {i.estado === "parcial" && <span className="mt-1 inline-block rounded-lg bg-amber-100 px-2 py-0.5 text-base font-bold text-amber-800">Comprado en parte</span>}
                  {i.estado === "sin_stock" && <span className="mt-1 inline-block rounded-lg bg-gray-200 px-2 py-0.5 text-base font-bold text-gray-700">✗ No había</span>}
                  {i._local && <span className="mt-1 block text-sm font-bold text-amber-800">📱 Guardado en el celular, falta enviar</span>}
                </button>
                <div className="flex flex-col gap-2">
                  <button aria-label={`Sumar uno a ${i.nombre}`} onClick={() => encolar({ tipo: "item.sumar", datos: { id: i.id, delta: 1, unidad: i.unidad } })} className="h-14 w-14 rounded-xl bg-gray-200 text-3xl font-bold active:bg-gray-300">
                    +
                  </button>
                  <button
                    aria-label={`Restar uno a ${i.nombre}`}
                    disabled={i.cantidad <= 1}
                    onClick={() => encolar({ tipo: "item.sumar", datos: { id: i.id, delta: -1, unidad: i.unidad } })}
                    className="h-14 w-14 rounded-xl bg-gray-200 text-3xl font-bold active:bg-gray-300 disabled:opacity-30"
                  >
                    −
                  </button>
                </div>
              </li>
            ))}
          </ul>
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
