"use client";
// Quién anotó, cambió o sacó cada cosa de la lista (Toro, Daya, Dani o Juampy).
import { useEffect, useMemo, useState } from "react";
import { useApp } from "@/lib/cliente/store";
import type { Movimiento } from "@/lib/tipos";
import { EtiquetaSucursal } from "../Sucursal";
import { Cargando, Hoja, Vacio, cx } from "../ui";

const ICONO: Record<string, string> = { agrego: "➕", sumo: "➕", resto: "➖", cambio: "✏️", saco: "🗑️" };

export function Movimientos({ onCerrar }: { onCerrar: () => void }) {
  const online = useApp((e) => e.online);
  const [lista, setLista] = useState<Movimiento[] | null>(null);
  const [error, setError] = useState(false);
  const [quien, setQuien] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    fetch("/api/movimientos", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((j: { movimientos: Movimiento[] }) => vivo && setLista(j.movimientos))
      .catch(() => vivo && setError(true));
    return () => {
      vivo = false;
    };
  }, []);

  const personas = useMemo(() => [...new Set((lista ?? []).map((m) => m.por).filter((p): p is string => !!p))], [lista]);
  const visibles = (lista ?? []).filter((m) => !quien || m.por === quien);
  const dia = (iso: string) => new Date(iso).toLocaleDateString("es-AR", { weekday: "long", day: "2-digit", month: "2-digit", timeZone: "America/Argentina/Buenos_Aires" });
  const hora = (iso: string) => new Date(iso).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Argentina/Buenos_Aires" });

  return (
    <Hoja abierta onCerrar={onCerrar} titulo="Quién anotó o cambió qué">
      {error || (!online && !lista) ? (
        <Vacio>{online ? "No se pudo cargar. Probá de nuevo." : "Sin internet: se ve cuando vuelva la conexión."}</Vacio>
      ) : !lista ? (
        <Cargando />
      ) : lista.length === 0 ? (
        <Vacio>Todavía no hay movimientos.</Vacio>
      ) : (
        <>
          {personas.length > 1 && (
            <div className="mb-3 flex flex-wrap gap-2">
              {[null, ...personas].map((p) => (
                <button key={p ?? "todos"} onClick={() => setQuien(p)} className={cx("rounded-full border-2 px-4 py-1.5 text-base font-bold", quien === p ? "border-gray-800 bg-gray-800 text-white" : "border-gray-300 bg-white")}>
                  {p ?? "Todos"}
                </button>
              ))}
            </div>
          )}
          <ul className="flex flex-col">
            {visibles.map((m, k) => (
              <li key={m.id}>
                {(k === 0 || dia(visibles[k - 1].fecha) !== dia(m.fecha)) && <div className="mt-3 mb-1 text-sm font-bold uppercase text-gray-500">{dia(m.fecha)}</div>}
                <div className="flex items-start gap-2 border-b border-gray-100 py-2">
                  <span aria-hidden>{ICONO[m.accion] ?? "•"}</span>
                  <div className="flex-1">
                    <div className="text-base leading-snug">
                      <b>{m.por ?? "Alguien"}</b> · {m.detalle}
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-sm text-gray-500">
                      {hora(m.fecha)} {m.sucursal && <EtiquetaSucursal sucursal={m.sucursal} />}
                    </div>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </Hoja>
  );
}
