"use client";
import { useEffect, useMemo, useState } from "react";
import { nombreCompleto, pesos, resumirJornada, uuid } from "@/lib/calculos";
import { avisar, encolar, sincronizar, useApp } from "@/lib/cliente/store";
import { setProveedorActivo } from "@/lib/cliente/proveedorActivo";
import type { Item, Jornada as TJornada } from "@/lib/tipos";
import { Boton, Cargando, Hoja, Vacio, fechaCorta, fechaHora } from "../ui";
import { nombreSucursal } from "@/lib/sucursales";
import { EtiquetaSucursal } from "../Sucursal";
import { Reparto, SIN_PRECIOS, SIN_PRODUCTOS, SIN_PROVEEDORES, TarjetaNumero, VistaResumen } from "./comun";

const SIN_ITEMS: Item[] = [];

export function Jornada() {
  const jornada = useApp((e) => e.datos?.jornada ?? null);
  const items = useApp((e) => e.datos?.items ?? SIN_ITEMS);
  const precios = useApp((e) => e.datos?.precios ?? SIN_PRECIOS);
  const proveedores = useApp((e) => e.datos?.proveedores ?? SIN_PROVEEDORES);
  const productos = useApp((e) => e.datos?.productos ?? SIN_PRODUCTOS);
  const consultas = useApp((e) => e.datos?.consultas ?? SIN_PRECIOS);
  const online = useApp((e) => e.online);
  const [confirmar, setConfirmar] = useState(false);
  const [historial, setHistorial] = useState<TJornada[] | null>(null);
  const [viendo, setViendo] = useState<TJornada | null>(null);
  const [recarga, setRecarga] = useState(0);

  useEffect(() => {
    if (!online) return;
    let vivo = true;
    fetch("/api/jornadas", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { jornadas: [] }))
      .then((j) => vivo && setHistorial(j.jornadas ?? []))
      .catch(() => vivo && setHistorial([]));
    return () => {
      vivo = false;
    };
  }, [online, recarga, jornada?.id]);

  const resumen = useMemo(() => {
    if (!jornada) return null;
    const nombres = new Map(productos.map((p) => [p.id, nombreCompleto(p)]));
    for (const i of items) if (i.producto_id && !nombres.has(i.producto_id)) nombres.set(i.producto_id, nombreCompleto(i));
    for (const p of precios) if (p.producto_id.startsWith("local:") && !nombres.has(p.producto_id)) {
      const it = items.find((i) => i.id === p.item_id);
      if (it) nombres.set(p.producto_id, nombreCompleto(it));
    }
    return resumirJornada({ jornada_id: jornada.id, fecha: jornada.iniciada_at, precios, consultas, proveedores, nombres, items });
  }, [jornada, precios, consultas, proveedores, productos, items]);

  async function finalizar() {
    if (!jornada) return;
    encolar({ tipo: "jornada.finalizar", datos: { id: jornada.id } });
    setProveedorActivo(null);
    setConfirmar(false);
    avisar("Jornada finalizada. Resumen guardado.", "ok");
    await sincronizar();
    // abrir el resumen guardado por el servidor
    try {
      const r = await fetch("/api/jornadas", { cache: "no-store" });
      const j = (await r.json()) as { jornadas: TJornada[] };
      setHistorial(j.jornadas);
      if (j.jornadas[0]?.resumen) setViendo(j.jornadas[0]);
    } catch {
      setRecarga((x) => x + 1);
    }
  }

  const comprados = items.filter((i) => i.estado === "comprado").length;
  const pendientes = items.filter((i) => i.estado === "pendiente" || i.estado === "parcial");
  const sinStock = items.filter((i) => i.estado === "sin_stock");

  return (
    <div className="flex flex-col gap-4">
      {!jornada ? (
        <div className="flex flex-col gap-3 rounded-3xl border-2 border-gray-200 bg-white p-5 text-center">
          <p className="text-xl font-semibold">No hay una jornada de compras abierta.</p>
          <p className="text-base text-gray-600">Se abre sola al registrar la primera compra, o podés abrirla ahora.</p>
          <Boton grande color="rojo" onClick={() => encolar({ tipo: "jornada.iniciar", datos: { id: uuid() } })}>
            INICIAR JORNADA
          </Boton>
        </div>
      ) : (
        <>
          <div className="rounded-3xl bg-azul p-5 text-white">
            <div className="text-sm font-bold uppercase opacity-80">Jornada en curso · desde {fechaHora(jornada.iniciada_at)}</div>
            <div className="text-5xl font-extrabold">{pesos(resumen?.total ?? 0)}</div>
            <div className="text-lg opacity-90">gastado hasta ahora</div>
            {resumen?.por_sucursal && resumen.por_sucursal.length > 0 && (
              <div className="mt-3 flex flex-col gap-1 border-t border-white/30 pt-2">
                {resumen.por_sucursal.map((x) => (
                  <div key={x.sucursal ?? "sin"} className="flex items-center justify-between text-lg">
                    <span className="flex items-center gap-2 font-semibold">
                      <EtiquetaSucursal sucursal={x.sucursal} className="ring-1 ring-white" /> {nombreSucursal(x.sucursal)}
                    </span>
                    <b>{pesos(x.total)}</b>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="grid grid-cols-3 gap-2">
            <TarjetaNumero titulo="Comprados" valor={comprados} color="verde" chico />
            <TarjetaNumero titulo="Faltan" valor={pendientes.length} color="ambar" chico />
            <TarjetaNumero titulo="Sin stock" valor={sinStock.length} chico />
          </div>
          {resumen && resumen.por_proveedor.length > 0 && (
            <ul className="divide-y divide-gray-200 rounded-2xl border-2 border-gray-200 bg-white">
              {resumen.por_proveedor.map((p) => (
                <li key={p.proveedor_id} className="flex items-center justify-between px-4 py-3">
                  <span className="font-semibold">{p.nombre}</span>
                  <span className="text-lg font-bold">{pesos(p.total)}</span>
                </li>
              ))}
            </ul>
          )}
          {resumen && (resumen.reparto?.length ?? 0) > 0 && (
            <div className="rounded-2xl border-2 border-gray-200 bg-gray-50 p-3">
              <Reparto r={resumen} />
            </div>
          )}
          {sinStock.length > 0 && (
            <p className="rounded-2xl bg-gray-100 p-3 text-base">
              <b>Sin stock:</b> {sinStock.map((i) => nombreCompleto(i)).join(" · ")}
            </p>
          )}
          {resumen && resumen.productos.length > 0 && (
            <details className="rounded-2xl border-2 border-gray-200 bg-white p-4">
              <summary className="cursor-pointer text-lg font-bold">Ver detalle y variaciones</summary>
              <div className="mt-4">
                <VistaResumen r={resumen} enCurso />
              </div>
            </details>
          )}
          <Boton color="rojo" grande onClick={() => setConfirmar(true)}>
            FINALIZAR JORNADA
          </Boton>
        </>
      )}

      <div className="mt-2">
        <h2 className="mb-2 text-xl font-bold">Jornadas anteriores</h2>
        {!online && historial === null ? (
          <Vacio>Sin internet: el historial se ve cuando vuelva la conexión.</Vacio>
        ) : historial === null ? (
          <Cargando />
        ) : historial.length === 0 ? (
          <Vacio>Todavía no hay jornadas cerradas.</Vacio>
        ) : (
          <ul className="flex flex-col gap-2">
            {historial.map((j) => (
              <li key={j.id}>
                <button onClick={() => setViendo(j)} className="flex w-full items-center justify-between rounded-2xl border-2 border-gray-200 bg-white px-4 py-3 text-left active:bg-gray-50">
                  <span>
                    <span className="block text-lg font-bold">{fechaCorta(j.iniciada_at)}</span>
                    <span className="text-sm text-gray-600">
                      {j.resumen?.productos.length ?? 0} compras · ▲{j.resumen?.aumentaron ?? 0} ▼{j.resumen?.bajaron ?? 0}
                    </span>
                  </span>
                  <span className="text-xl font-extrabold">{pesos(j.resumen?.total ?? 0)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <a href="/api/exportar?tipo=historial" className="mt-4 block rounded-2xl border-2 border-azul bg-white px-4 py-3 text-center text-lg font-bold text-azul">
          ⬇ Descargar todo el historial de precios (Excel / CSV)
        </a>
      </div>

      <Hoja
        abierta={confirmar}
        onCerrar={() => setConfirmar(false)}
        titulo="¿Finalizar la jornada?"
        pie={
          <div className="flex gap-3">
            <Boton color="blanco" className="flex-1" onClick={() => setConfirmar(false)}>
              Todavía no
            </Boton>
            <Boton color="rojo" className="flex-1" onClick={() => void finalizar()}>
              Sí, finalizar
            </Boton>
          </div>
        }
      >
        <p className="text-lg">Se guarda el resumen con lo gastado. Lo comprado sale de la lista.</p>
        {pendientes.length > 0 && <p className="mt-3 text-lg font-semibold text-amber-800">Los {pendientes.length} productos que faltan (y los sin stock) quedan en la lista para la próxima.</p>}
      </Hoja>

      <Hoja abierta={!!viendo} onCerrar={() => setViendo(null)} titulo={`Jornada del ${fechaCorta(viendo?.iniciada_at)}`}>
        {viendo?.resumen ? <VistaResumen r={viendo.resumen} jornadaId={viendo.id} /> : <Vacio>Sin resumen.</Vacio>}
      </Hoja>
    </div>
  );
}
