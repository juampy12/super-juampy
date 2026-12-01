"use client";
import { useMemo, useState } from "react";
import { useApp } from "@/lib/cliente/store";
import { Boton, Hoja } from "../ui";
import { SIN_PRECIOS, SIN_PROVEEDORES } from "./comun";

/** Lista de mayoristas (los usados últimamente primero) + crear uno nuevo. */
export function ElegirProveedor({ onCerrar, onElegir }: { onCerrar: () => void; onElegir: (id: string | null, nombreNuevo: string | null) => void }) {
  const proveedores = useApp((e) => e.datos?.proveedores ?? SIN_PROVEEDORES);
  const precios = useApp((e) => e.datos?.precios ?? SIN_PRECIOS);
  const [nuevo, setNuevo] = useState("");
  const ordenados = useMemo(() => {
    const recientes: string[] = [];
    for (const p of precios) if (!recientes.includes(p.proveedor_id)) recientes.push(p.proveedor_id);
    return [...proveedores].sort((a, b) => {
      const ia = recientes.indexOf(a.id);
      const ib = recientes.indexOf(b.id);
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib) || a.nombre.localeCompare(b.nombre);
    });
  }, [precios, proveedores]);
  const repetido = proveedores.find((p) => p.nombre.trim().toLowerCase() === nuevo.trim().toLowerCase());

  return (
    <Hoja abierta onCerrar={onCerrar} titulo="¿En qué mayorista estás?">
      <div className="flex flex-col gap-2">
        {ordenados.map((p) => (
          <button key={p.id} onClick={() => onElegir(p.id, null)} className="rounded-2xl border-2 border-gray-200 bg-white px-4 py-4 text-left text-xl font-bold active:bg-gray-50">
            {p.nombre}
          </button>
        ))}
      </div>
      <div className="mt-5 flex gap-2">
        <input className="campo" placeholder="Mayorista nuevo" value={nuevo} onChange={(e) => setNuevo(e.target.value)} autoFocus={proveedores.length === 0} />
        <Boton color="azul" disabled={!nuevo.trim()} onClick={() => (repetido ? onElegir(repetido.id, null) : onElegir(null, nuevo.trim()))}>
          Usar
        </Boton>
      </div>
    </Hoja>
  );
}
