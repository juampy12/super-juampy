"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { etiquetaUnidad, numero, parseNumeroAR, pesos, porcentaje, UNIDADES_PRINCIPALES, type Variacion } from "@/lib/calculos";
import { descartarError, reintentarError, useApp } from "@/lib/cliente/store";
import { textoParaWhatsApp } from "@/lib/lista";
import type { Item } from "@/lib/tipos";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

type Color = "rojo" | "azul" | "verde" | "blanco" | "gris" | "lima";
const COLORES: Record<Color, string> = {
  rojo: "bg-rojo text-white active:bg-rojo-oscuro",
  azul: "bg-azul text-white active:bg-azul-oscuro",
  verde: "bg-verde text-white active:brightness-90",
  lima: "bg-lima text-gray-900 active:brightness-95",
  blanco: "bg-white text-gray-900 border-2 border-gray-300 active:bg-gray-100",
  gris: "bg-gray-200 text-gray-800 active:bg-gray-300",
};

export function Boton({
  children,
  color = "azul",
  grande,
  className,
  ...p
}: { children: ReactNode; color?: Color; grande?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...p}
      className={cx(
        "rounded-2xl font-bold shadow-sm transition select-none disabled:opacity-40 disabled:pointer-events-none",
        grande ? "px-6 py-5 text-2xl" : "px-4 py-3 text-lg",
        COLORES[color],
        className,
      )}
    >
      {children}
    </button>
  );
}

export function Hoja({ abierta, onCerrar, titulo, children, pie }: { abierta: boolean; onCerrar: () => void; titulo: ReactNode; children: ReactNode; pie?: ReactNode }) {
  // El mismo toque que abre la hoja no la tiene que cerrar (algunos celulares mandan un "clic fantasma" al fondo).
  const abiertaDesde = useRef(0);
  useEffect(() => {
    if (!abierta) return;
    abiertaDesde.current = Date.now();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [abierta]);
  if (!abierta) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end bg-black/50"
      onClick={(e) => {
        if (e.target === e.currentTarget && abiertaDesde.current > 0 && Date.now() - abiertaDesde.current > 500) onCerrar();
      }}
    >
      <div
        className="mx-auto flex max-h-[94dvh] w-full max-w-xl flex-col rounded-t-3xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="flex items-center gap-3 border-b border-gray-200 px-5 py-4">
          <div className="flex-1 text-xl font-bold leading-tight">{titulo}</div>
          <button onClick={onCerrar} className="rounded-full bg-gray-100 px-4 py-2 text-lg font-bold text-gray-700" aria-label="Cerrar">
            ✕
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {pie && <div className="seguro-abajo border-t border-gray-200 px-5 pt-3">{pie}</div>}
      </div>
    </div>
  );
}

export function Selector({ valor: v, opciones, onCambio, columnas = 3 }: { valor: string | null; opciones: { valor: string; texto: string }[]; onCambio: (v: string) => void; columnas?: number }) {
  return (
    <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${columnas}, minmax(0, 1fr))` }}>
      {opciones.map((o) => (
        <button
          key={o.valor}
          type="button"
          onClick={() => onCambio(o.valor)}
          className={cx(
            "rounded-xl border-2 px-2 py-3 text-base font-semibold",
            v === o.valor ? "border-azul bg-azul text-white" : "border-gray-300 bg-white text-gray-800",
          )}
        >
          {o.texto}
        </button>
      ))}
    </div>
  );
}

export function SelectorUnidad({ valor, onCambio, cantidad = 2 }: { valor: string | null; onCambio: (v: string) => void; cantidad?: number }) {
  const lista = [...UNIDADES_PRINCIPALES] as string[];
  if (valor && !lista.includes(valor)) lista.push(valor);
  return <Selector valor={valor} onCambio={onCambio} columnas={3} opciones={lista.map((u) => ({ valor: u, texto: etiquetaUnidad(u, cantidad) }))} />;
}

export function Contador({ valor, onCambio, min = 0.5, paso = 1 }: { valor: number; onCambio: (n: number) => void; min?: number; paso?: number }) {
  const [texto, setTexto] = useState(numero(valor, 3).replace(/\./g, ""));
  const [previo, setPrevio] = useState(valor);
  if (previo !== valor) {
    setPrevio(valor);
    setTexto(numero(valor, 3).replace(/\./g, ""));
  }
  return (
    <div className="flex items-stretch gap-3">
      <button type="button" aria-label="Menos" onClick={() => onCambio(Math.max(min, valor - paso))} className="w-20 rounded-2xl bg-gray-200 text-4xl font-bold active:bg-gray-300">
        −
      </button>
      <input
        inputMode="decimal"
        className="campo flex-1 text-center !text-4xl font-bold"
        value={texto}
        onChange={(e) => {
          setTexto(e.target.value);
          const n = parseNumeroAR(e.target.value);
          if (n && n > 0) onCambio(n);
        }}
        onFocus={(e) => e.target.select()}
        aria-label="Cantidad"
      />
      <button type="button" aria-label="Más" onClick={() => onCambio(valor + paso)} className="w-20 rounded-2xl bg-gray-200 text-4xl font-bold active:bg-gray-300">
        +
      </button>
    </div>
  );
}

export function CampoNumero({ valor, onCambio, placeholder, prefijo, grande, ...p }: { valor: string; onCambio: (s: string) => void; placeholder?: string; prefijo?: string; grande?: boolean } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "onChange" | "value">) {
  return (
    <div className="relative">
      {prefijo && <span className={cx("pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 font-bold text-gray-500", grande ? "text-3xl" : "text-xl")}>{prefijo}</span>}
      <input
        {...p}
        inputMode="decimal"
        className={cx("campo", prefijo && (grande ? "!pl-12" : "!pl-9"), grande && "!py-4 !text-3xl font-bold")}
        value={valor}
        placeholder={placeholder}
        onChange={(e) => onCambio(e.target.value)}
      />
    </div>
  );
}

export function Etiqueta({ children }: { children: ReactNode }) {
  return <div className="mb-2 mt-5 text-base font-bold uppercase tracking-wide text-gray-600 first:mt-0">{children}</div>;
}

/** Indicador de variación de precio: color + flecha + texto (no depende solo del color). */
export function IndicadorVariacion({ v, compacto, textoNuevo = "Primera compra registrada" }: { v: Variacion | null; compacto?: boolean; textoNuevo?: string }) {
  if (!v || v.tendencia === "nuevo") {
    return (
      <span className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2 py-1 text-sm font-semibold text-azul">
        {v?.no_comparable ? "≠ No comparable (otra presentación o contenido sin cargar)" : `★ ${textoNuevo}`}
      </span>
    );
  }
  const estilos = {
    sube: "bg-red-50 text-sube border-red-200",
    baja: "bg-green-50 text-baja border-green-200",
    igual: "bg-gray-100 text-igual border-gray-300",
  }[v.tendencia];
  const flecha = { sube: "▲", baja: "▼", igual: "=" }[v.tendencia];
  const texto = { sube: "Aumentó", baja: "Bajó", igual: "Mismo precio" }[v.tendencia];
  return (
    <span className={cx("inline-flex flex-wrap items-center gap-1 rounded-lg border px-2 py-1 text-sm font-bold", estilos)}>
      <span aria-hidden>{flecha}</span>
      {texto}
      {v.tendencia !== "igual" && (
        <>
          {" "}
          {porcentaje(v.pct)}
          {!compacto && v.diferencia != null && <span className="font-semibold">({v.diferencia > 0 ? "+" : "−"}{pesos(Math.abs(v.diferencia))}{v.base === "unidad" ? " por unidad" : ""})</span>}
        </>
      )}
    </span>
  );
}

export function EstadoSync() {
  const online = useApp((e) => e.online);
  const cola = useApp((e) => e.cola.length);
  const sincronizando = useApp((e) => e.sincronizando);
  const errores = useApp((e) => e.errores.length);
  if (errores) return <span className="whitespace-nowrap rounded-full bg-red-100 px-3 py-1 text-sm font-bold text-rojo">⚠ {errores} sin guardar</span>;
  if (cola)
    return (
      <span className="whitespace-nowrap rounded-full bg-amber-100 px-3 py-1 text-sm font-bold text-amber-800" title="Guardado en este celular, falta enviarlo">
        📱 {cola} en el celular{!online ? " · sin internet" : sincronizando ? " · enviando" : ""}
      </span>
    );
  if (!online) return <span className="whitespace-nowrap rounded-full bg-amber-100 px-3 py-1 text-sm font-bold text-amber-800">Sin internet</span>;
  return <span className="whitespace-nowrap rounded-full bg-green-100 px-3 py-1 text-sm font-bold text-green-800">☁ Todo guardado</span>;
}

export function Avisos() {
  const avisos = useApp((e) => e.avisos);
  if (!avisos.length) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-[60] flex flex-col items-center gap-2 px-3">
      {avisos.map((a) => (
        <div
          key={a.id}
          role="status"
          className={cx(
            "max-w-md rounded-2xl px-5 py-3 text-lg font-bold shadow-lg",
            a.tipo === "error" ? "bg-rojo text-white" : a.tipo === "ok" ? "bg-verde text-white" : "bg-gray-900 text-white",
          )}
        >
          {a.texto}
        </div>
      ))}
    </div>
  );
}

export function fechaCorta(iso: string | null | undefined) {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: "America/Argentina/Buenos_Aires" });
}

export function fechaHora(iso: string | null | undefined) {
  if (!iso) return "";
  return new Date(iso).toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Argentina/Buenos_Aires" });
}

export function Vacio({ children }: { children: ReactNode }) {
  return <div className="rounded-2xl border-2 border-dashed border-gray-300 bg-white p-8 text-center text-lg text-gray-500">{children}</div>;
}

export function Cargando({ texto = "Cargando…" }: { texto?: string }) {
  return (
    <div className="flex items-center justify-center gap-3 p-8 text-lg text-gray-600">
      <span className="girar inline-block h-6 w-6 rounded-full border-4 border-gray-300 border-t-azul" />
      {texto}
    </div>
  );
}

/** Cambios que el servidor rechazó: quedan a la vista hasta reintentar o descartar. */
export function ErroresPendientes() {
  const errores = useApp((e) => e.errores);
  if (!errores.length) return null;
  return (
    <div className="mx-3 mt-2 flex flex-col gap-2 rounded-2xl border-2 border-rojo bg-red-50 p-3" role="alert">
      <div className="font-bold text-rojo">⚠ {errores.length === 1 ? "Un cambio no se pudo guardar" : `${errores.length} cambios no se pudieron guardar`}</div>
      {errores.map((e) => (
        <div key={e.op.id} className="rounded-xl bg-white p-2">
          <div className="font-semibold">{e.descripcion}</div>
          <div className="text-sm text-gray-600">{e.mensaje}</div>
          <div className="mt-2 flex gap-2">
            <button onClick={() => reintentarError(e.op.id)} className="rounded-lg bg-azul px-3 py-2 text-sm font-bold text-white">
              Reintentar
            </button>
            <button onClick={() => descartarError(e.op.id)} className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-bold">
              Descartar
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

export function BotonWhatsApp({ items, texto, etiqueta = "Compartir por WhatsApp", className }: { items?: Item[]; texto?: string; etiqueta?: string; className?: string }) {
  return (
    <a
      href={`https://wa.me/?text=${encodeURIComponent(texto ?? textoParaWhatsApp(items ?? []))}`}
      target="_blank"
      rel="noopener noreferrer"
      className={cx("inline-flex items-center justify-center gap-2 rounded-2xl border-2 border-green-600 bg-white px-4 py-3 text-lg font-bold text-green-700 active:bg-green-50", className)}
    >
      <span aria-hidden>💬</span> {etiqueta}
    </a>
  );
}
