"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { iniciar, useApp } from "@/lib/cliente/store";
import { configurarRetorno, usePersona, useSucursal } from "@/lib/cliente/sucursal";
import type { Item } from "@/lib/tipos";
import { ModoComprador } from "./comprador/ModoComprador";
import { ModoDueno } from "./ModoDueno";
import { ElegirPersona, ElegirSucursal } from "./Sucursal";
import { Avisos, Cargando } from "./ui";

export default function App() {
  const montado = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const datos = useApp((e) => e.datos);
  const sinSesion = useApp((e) => e.sinSesion);
  const cargado = useApp((e) => e.cargado);
  const [verComoDueno, setVerComoDueno] = useState(false);
  const vista = useSucursal();
  const persona = usePersona();

  useEffect(() => {
    iniciar();
  }, []);

  if (!montado) return <Cargando />;

  if (sinSesion || (cargado && !datos)) {
    return <SinAcceso invalido={typeof location !== "undefined" && location.search.includes("acceso=invalido")} sinConexion={!sinSesion} />;
  }
  if (!datos) return <Cargando texto="Abriendo la lista…" />;

  // el comprador anda horas por los mayoristas; al dueño se le vuelve a preguntar si dejó la app un rato
  configurarRetorno(datos.rol === "comprador" ? 180 : 20);
  const comoDueno = datos.rol === "dueno" || verComoDueno;

  // cada vez que se entra con el link de dueño: ¿quién sos? (Toro, Daya, Dani)
  if (datos.rol === "dueno" && (!persona || persona.rol !== "dueno")) {
    return (
      <>
        <Avisos />
        <ElegirPersona items={datos.items as Item[]} />
      </>
    );
  }
  // ...y ¿para qué sucursal? (Daya y Dani ya entran a la suya)
  if (!vista) {
    return (
      <>
        <Avisos />
        <ElegirSucursal rol={datos.rol} items={datos.items as Item[]} />
      </>
    );
  }

  return (
    <>
      <Avisos />
      {!comoDueno ? (
        <ModoComprador vista={vista} onModoDueno={() => setVerComoDueno(true)} />
      ) : (
        <ModoDueno vista={vista} onVolver={datos.rol === "comprador" ? () => setVerComoDueno(false) : undefined} />
      )}
    </>
  );
}

function SinAcceso({ invalido, sinConexion }: { invalido: boolean; sinConexion: boolean }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-6 p-6 text-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/logo-super-juampy-header.png" alt="Super Juampy" className="h-36 w-auto" />
      <h1 className="text-3xl font-extrabold">Compras Super Juampy</h1>
      {sinConexion ? (
        <p className="text-xl text-gray-700">No hay conexión y este celular todavía no tiene la lista guardada. Probá de nuevo cuando haya internet.</p>
      ) : (
        <>
          {invalido && <p className="rounded-2xl bg-red-100 p-4 text-lg font-semibold text-rojo">Ese link de acceso no es válido.</p>}
          <p className="text-xl text-gray-700">Para entrar, abrí el link de acceso que te mandó Juampy por WhatsApp. Se abre una sola vez y queda guardado.</p>
        </>
      )}
      <button onClick={() => location.reload()} className="rounded-2xl bg-azul px-6 py-4 text-xl font-bold text-white">
        Reintentar
      </button>
    </main>
  );
}
