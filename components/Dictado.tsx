"use client";
import { useEffect, useRef, useState } from "react";
import { aOperaciones, describir, elegirOpcion, prepararAcciones, type AccionRevisada } from "@/lib/cliente/acciones";
import { iniciarGrabacion, MAX_SEGUNDOS, puedeGrabar, type Grabador } from "@/lib/cliente/audio";
import { avisar, encolarVarias, leer, useApp } from "@/lib/cliente/store";
import type { Interpretacion } from "@/lib/dictado";
import { Boton, Contador, cx } from "./ui";

type Fase = "listo" | "grabando" | "procesando" | "revisar" | "escribir" | "error";

export function Dictado({ onCerrar, titulo = "Dictar lista de compras" }: { onCerrar: () => void; titulo?: string }) {
  const [fase, setFase] = useState<Fase>(puedeGrabar() ? "listo" : "escribir");
  const [segundos, setSegundos] = useState(0);
  const [nivel, setNivel] = useState(0);
  const [error, setError] = useState("");
  const [texto, setTexto] = useState("");
  const [resultado, setResultado] = useState<Interpretacion | null>(null);
  const [acciones, setAcciones] = useState<AccionRevisada[]>([]);
  const grab = useRef<Grabador | null>(null);
  const reloj = useRef<ReturnType<typeof setInterval> | null>(null);
  const items = useApp((e) => e.datos?.items ?? SIN_ITEMS);
  const online = useApp((e) => e.online);

  useEffect(
    () => () => {
      grab.current?.cancelar();
      if (reloj.current) clearInterval(reloj.current);
    },
    [],
  );

  async function empezar() {
    setError("");
    try {
      grab.current = await iniciarGrabacion();
      setSegundos(0);
      setFase("grabando");
      const t0 = Date.now();
      reloj.current = setInterval(() => {
        const s = (Date.now() - t0) / 1000;
        setSegundos(s);
        setNivel(grab.current?.nivel() ?? 0);
        if (s >= MAX_SEGUNDOS) void terminar();
      }, 150);
    } catch (e) {
      const msg = (e as Error)?.name === "NotAllowedError" ? "No hay permiso para usar el micrófono. Activalo en la configuración del celular, o escribí la lista." : "No se pudo usar el micrófono. Podés escribir la lista.";
      setError(msg);
      setFase("error");
    }
  }

  async function terminar() {
    if (reloj.current) clearInterval(reloj.current);
    reloj.current = null;
    const g = grab.current;
    grab.current = null;
    if (!g) return;
    setFase("procesando");
    try {
      const { blob, segundos: dur } = await g.detener();
      if (dur < 0.8) {
        setError("La grabación fue muy corta. Mantené tocado… no: tocá una vez, hablá, y tocá de nuevo al terminar.");
        setFase("error");
        return;
      }
      await enviar({ audio: blob });
    } catch {
      setError("No se pudo grabar el audio. Probá de nuevo o escribí la lista.");
      setFase("error");
    }
  }

  async function enviar(p: { audio?: Blob; texto?: string }) {
    if (!navigator.onLine) {
      setError("Sin internet no se puede interpretar el dictado. Usá «Agregar a mano»: eso sí funciona sin conexión.");
      setFase("error");
      return;
    }
    setFase("procesando");
    const fd = new FormData();
    if (p.audio) fd.append("audio", p.audio, p.audio.type === "audio/wav" ? "dictado.wav" : "dictado");
    if (p.texto) fd.append("texto", p.texto);
    const lista = (leer().datos?.items ?? []).map(({ id, nombre, marca, presentacion, unidad, cantidad, observaciones }) => ({ id, nombre, marca, presentacion, unidad, cantidad, observaciones }));
    fd.append("lista", JSON.stringify(lista));
    try {
      const r = await fetch("/api/dictado", { method: "POST", body: fd, credentials: "same-origin" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "No se pudo interpretar");
      const res = j as Interpretacion;
      setResultado(res);
      setAcciones(prepararAcciones(res.acciones));
      setFase("revisar");
    } catch (e) {
      setError((e as Error).message || "No se pudo interpretar el dictado");
      setFase("error");
    }
  }

  function confirmar() {
    const d = leer().datos;
    if (!d) return;
    const listas = acciones.filter((a) => a._resuelta);
    const ops = aOperaciones(listas, d.items, d.productos, d.rol);
    if (ops.length) {
      encolarVarias(ops);
      avisar(`Listo: ${ops.length} ${ops.length === 1 ? "cambio guardado" : "cambios guardados"}`, "ok");
    }
    onCerrar();
  }

  const pendientes = acciones.filter((a) => !a._resuelta).length;
  const listas = acciones.length - pendientes;

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-white">
      <div className="seguro-arriba flex items-center gap-3 bg-rojo px-4 py-3 text-white">
        <div className="flex-1 text-xl font-bold">{titulo}</div>
        <button onClick={onCerrar} className="rounded-full bg-white/20 px-4 py-2 text-lg font-bold">
          Cerrar ✕
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-6">
        {fase === "listo" && (
          <div className="flex h-full flex-col items-center justify-center gap-8 text-center">
            <p className="text-2xl font-semibold text-gray-700">Tocá el micrófono y decí lo que hay que comprar.</p>
            <button onClick={empezar} className="flex h-56 w-56 items-center justify-center rounded-full bg-rojo text-white shadow-xl active:scale-95" aria-label="Empezar a grabar">
              <Microfono className="h-28 w-28" />
            </button>
            <p className="text-lg text-gray-500">Ej: «diez cajas de Coca de dos litros, cinco bultos de azúcar…»</p>
            <button onClick={() => setFase("escribir")} className="text-lg font-semibold text-azul underline">
              Prefiero escribir
            </button>
          </div>
        )}

        {fase === "grabando" && (
          <div className="flex h-full flex-col items-center justify-center gap-8 text-center">
            <p className="text-3xl font-bold text-rojo">Escuchando…</p>
            <button
              onClick={terminar}
              className="relative flex h-56 w-56 items-center justify-center rounded-full bg-rojo text-white shadow-xl"
              style={{ boxShadow: `0 0 0 ${8 + nivel * 40}px rgb(204 32 32 / 0.18)` }}
              aria-label="Terminar de grabar"
            >
              <span className="text-3xl font-extrabold">LISTO</span>
            </button>
            <p className="text-2xl font-mono text-gray-700">
              {Math.floor(segundos / 60)}:{String(Math.floor(segundos % 60)).padStart(2, "0")}
              <span className="text-gray-400"> / 2:00</span>
            </p>
            <p className="text-xl text-gray-600">Cuando termines, tocá <b>LISTO</b>.</p>
          </div>
        )}

        {fase === "procesando" && (
          <div className="flex h-full flex-col items-center justify-center gap-6 text-center">
            <span className="girar inline-block h-16 w-16 rounded-full border-8 border-gray-200 border-t-rojo" />
            <p className="text-2xl font-semibold text-gray-700">Entendiendo lo que dijiste…</p>
          </div>
        )}

        {fase === "escribir" && (
          <div className="flex flex-col gap-4">
            <p className="text-xl text-gray-700">Escribí lo que hay que comprar, como te salga:</p>
            <textarea
              className="campo min-h-48"
              placeholder="10 cajas coca 2 litros, 5 bultos azúcar, 4 cajas aceite natura 1,5…"
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              autoFocus
            />
            <Boton grande color="rojo" disabled={!texto.trim()} onClick={() => void enviar({ texto })}>
              Interpretar
            </Boton>
            {puedeGrabar() && (
              <button onClick={() => setFase("listo")} className="text-lg font-semibold text-azul underline">
                Mejor dictar con la voz
              </button>
            )}
          </div>
        )}

        {fase === "error" && (
          <div className="flex h-full flex-col items-center justify-center gap-6 text-center">
            <p className="text-2xl font-semibold text-rojo">{error}</p>
            <div className="flex w-full max-w-sm flex-col gap-3">
              {puedeGrabar() && online && (
                <Boton grande color="rojo" onClick={() => setFase("listo")}>
                  Probar de nuevo
                </Boton>
              )}
              <Boton color="blanco" onClick={() => setFase("escribir")}>
                Escribir la lista
              </Boton>
            </div>
          </div>
        )}

        {fase === "revisar" && resultado && (
          <div className="flex flex-col gap-4">
            {resultado.transcripcion && (
              <p className="rounded-2xl bg-gray-100 p-4 text-lg text-gray-600">
                <b>Escuché:</b> «{resultado.transcripcion}»
              </p>
            )}
            {resultado.aviso && <p className="rounded-2xl bg-amber-100 p-4 text-lg font-semibold text-amber-900">{resultado.aviso}</p>}
            {acciones.length === 0 ? (
              <p className="text-xl text-gray-700">No encontré productos en lo que dijiste.</p>
            ) : (
              <>
                <h2 className="text-2xl font-bold">Esto entendí:</h2>
                <ul className="flex flex-col gap-3">
                  {acciones.map((a) => (
                    <FilaAccion
                      key={a._key}
                      a={a}
                      onCambio={(n) => setAcciones((xs) => xs.map((x) => (x._key === a._key ? n : x)))}
                      onQuitar={() => setAcciones((xs) => xs.filter((x) => x._key !== a._key))}
                      items={items}
                    />
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </div>

      {fase === "revisar" && (
        <div className="seguro-abajo flex flex-col gap-2 border-t border-gray-200 bg-white px-5 pt-3">
          {pendientes > 0 && <p className="text-center text-lg font-semibold text-amber-800">Respondé {pendientes === 1 ? "la pregunta" : `las ${pendientes} preguntas`} en amarillo (o sacalas con ✕)</p>}
          <div className="flex gap-3">
            <Boton color="blanco" className="flex-1" onClick={() => setFase(puedeGrabar() ? "listo" : "escribir")}>
              Volver a dictar
            </Boton>
            <Boton color="verde" grande className="flex-[2]" disabled={pendientes > 0 || listas === 0} onClick={confirmar}>
              ✓ CONFIRMAR
            </Boton>
          </div>
        </div>
      )}
    </div>
  );
}

const SIN_ITEMS: never[] = [];

function FilaAccion({ a, onCambio, onQuitar, items }: { a: AccionRevisada; onCambio: (a: AccionRevisada) => void; onQuitar: () => void; items: import("@/lib/tipos").Item[] }) {
  const d = describir(a, items);
  const [cant, setCant] = useState(a.cantidad ?? 1);
  const soloFaltaCantidad = !a._resuelta && (a.opciones?.length ?? 0) === 0;
  return (
    <li className={cx("rounded-2xl border-2 p-4", a._resuelta ? "border-gray-200 bg-white" : "border-amber-400 bg-amber-50")}>
      <div className="flex items-start gap-3">
        <span className="text-2xl" aria-hidden>
          {d.icono}
        </span>
        <div className="flex-1">
          <div className="text-xl font-bold leading-snug">{d.texto}</div>
          {d.detalle && <div className="mt-1 text-base text-gray-600">{d.detalle}</div>}
        </div>
        <button onClick={onQuitar} className="rounded-full bg-gray-100 px-3 py-1 text-lg font-bold text-gray-600" aria-label="Descartar">
          ✕
        </button>
      </div>
      {!a._resuelta && (
        <div className="mt-3">
          <p className="mb-3 text-lg font-bold text-amber-900">{a.duda ?? "¿Cuánto?"}</p>
          {soloFaltaCantidad ? (
            <div className="flex flex-col gap-3">
              <Contador valor={cant} onCambio={setCant} />
              <Boton color="azul" onClick={() => onCambio({ ...a, cantidad: cant, duda: null, _resuelta: true })}>
                Listo
              </Boton>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2">
              {a.opciones.map((o, i) => (
                <button key={i} onClick={() => onCambio(elegirOpcion(a, o, items))} className="rounded-xl border-2 border-azul bg-white px-4 py-3 text-left text-lg font-semibold text-azul active:bg-blue-50">
                  {o.texto}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export function Microfono({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z" />
    </svg>
  );
}
