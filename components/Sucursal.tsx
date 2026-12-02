"use client";
// Elegir para qué sucursal se trabaja: aparece cada vez que se entra a la app.
import { useApp } from "@/lib/cliente/store";
import { elegirPersona, elegirSucursal, usePersona } from "@/lib/cliente/sucursal";
import { PERSONAS, type Persona } from "@/lib/personas";
import { CORTO_SUCURSAL, NOMBRE_SUCURSAL, SUCURSALES, type VistaSucursal } from "@/lib/sucursales";
import type { Item, Rol, Sucursal } from "@/lib/tipos";
import { Hoja, cx } from "./ui";

/** Color fijo de cada sucursal, para reconocerla de un vistazo en toda la app. */
export const COLOR_SUCURSAL: Record<Sucursal, { fondo: string; texto: string; borde: string; suave: string }> = {
  san_martin: { fondo: "bg-azul", texto: "text-azul", borde: "border-azul", suave: "bg-blue-50" },
  alberdi: { fondo: "bg-orange-600", texto: "text-orange-700", borde: "border-orange-600", suave: "bg-orange-50" },
};

const faltan = (items: Item[], s: Sucursal) => items.filter((i) => i.sucursal === s && (i.estado === "pendiente" || i.estado === "parcial")).length;

export function ElegirSucursal({ rol, items, onElegida }: { rol: Rol; items: Item[]; onElegida?: (v: VistaSucursal) => void }) {
  const persona = usePersona();
  const elegir = (v: VistaSucursal) => {
    elegirSucursal(v);
    onElegida?.(v);
  };
  const comprador = rol === "comprador";
  return (
    <main className="seguro-arriba seguro-abajo mx-auto flex min-h-dvh max-w-xl flex-col gap-4 p-5">
      <div className="flex flex-col items-center gap-2 pt-2 text-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo-super-juampy-header.png" alt="Super Juampy" className="h-20 w-auto" />
        <h1 className="text-3xl font-extrabold leading-tight">
          {persona && !comprador ? `Hola ${persona.nombre}. ` : ""}
          {comprador ? "¿Para qué sucursal comprás hoy?" : "¿Para qué sucursal es la lista?"}
        </h1>
      </div>
      {SUCURSALES.map((s) => {
        const n = faltan(items, s);
        return (
          <button
            key={s}
            onClick={() => elegir(s)}
            className={cx("flex flex-1 flex-col items-center justify-center gap-1 rounded-3xl p-6 text-white shadow-lg active:brightness-90", COLOR_SUCURSAL[s].fondo)}
          >
            <span className="text-4xl font-extrabold">{NOMBRE_SUCURSAL[s].toUpperCase()}</span>
            <span className="text-xl font-semibold opacity-90">{n === 0 ? "No falta nada" : `Faltan ${n} ${n === 1 ? "producto" : "productos"}`}</span>
          </button>
        );
      })}
      <button onClick={() => elegir("ambas")} className="flex flex-col items-center justify-center gap-1 rounded-3xl border-4 border-gray-800 bg-white p-5 text-gray-900 shadow active:bg-gray-100">
        <span className="text-3xl font-extrabold">LAS DOS JUNTAS</span>
        <span className="text-lg font-semibold text-gray-600">{comprador ? "Compra en conjunto · después repartís" : "Ver y anotar para las dos"}</span>
      </button>
      {!comprador && persona && (
        <button onClick={() => elegirPersona(null)} className="py-2 text-lg font-semibold text-gray-600 underline">
          ← No soy {persona.nombre}
        </button>
      )}
    </main>
  );
}

/**
 * Botón de la barra de arriba: quién está anotando y para qué sucursal. Tocándolo se vuelve a elegir
 * (las empleadas tienen sucursal fija, así que vuelven a "¿Quién sos?").
 */
export function ChipSucursal({ vista, className }: { vista: VistaSucursal; className?: string }) {
  const rol = useApp((e) => e.datos?.rol);
  // en el link de comprador siempre es Juampy: no se muestra (ni se usa) otra persona
  const elegida = usePersona();
  const persona = rol === "dueno" ? elegida : null;
  const color = vista === "ambas" ? "bg-gray-800" : COLOR_SUCURSAL[vista].fondo;
  const fija = persona?.sucursal != null;
  return (
    <button
      onClick={() => (fija ? elegirPersona(null) : elegirSucursal(null))}
      className={cx("flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-white", color, className)}
    >
      <span className="text-base font-extrabold">
        📍 {vista === "ambas" ? "Las dos sucursales" : NOMBRE_SUCURSAL[vista]}
        {persona && persona.rol === "dueno" && <span className="font-semibold opacity-90"> · {persona.nombre}</span>}
      </span>
      <span className="text-sm font-semibold opacity-90">Cambiar</span>
    </button>
  );
}

/** "¿Quién sos?": la primera pantalla del link de dueño (Toro, Daya, Dani). */
export function ElegirPersona({ items }: { items: Item[] }) {
  const elegir = (p: Persona) => elegirPersona(p);
  return (
    <main className="seguro-arriba seguro-abajo mx-auto flex min-h-dvh max-w-xl flex-col gap-4 p-5">
      <div className="flex flex-col items-center gap-2 pt-2 text-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo-super-juampy-header.png" alt="Super Juampy" className="h-20 w-auto" />
        <h1 className="text-3xl font-extrabold leading-tight">¿Quién sos?</h1>
      </div>
      {PERSONAS.map((p) => {
        const color = p.sucursal ? COLOR_SUCURSAL[p.sucursal] : null;
        const n = p.sucursal ? faltan(items, p.sucursal) : null;
        return (
          <button
            key={p.id}
            onClick={() => elegir(p)}
            className={cx(
              "flex flex-1 flex-col items-center justify-center gap-1 rounded-3xl p-5 shadow-lg active:brightness-90",
              color ? cx(color.fondo, "text-white") : "border-4 border-gray-800 bg-white text-gray-900",
            )}
          >
            <span className="text-5xl font-extrabold">{p.nombre.toUpperCase()}</span>
            <span className={cx("text-xl font-semibold", color ? "opacity-90" : "text-gray-600")}>
              {p.detalle}
              {n != null && ` · ${n === 0 ? "no falta nada" : `faltan ${n}`}`}
            </span>
          </button>
        );
      })}
    </main>
  );
}

export function EtiquetaSucursal({ sucursal, className }: { sucursal: Sucursal | null; className?: string }) {
  if (!sucursal) return <span className={cx("rounded-md bg-gray-200 px-1.5 py-0.5 text-xs font-bold text-gray-700", className)}>Sin sucursal</span>;
  return <span className={cx("rounded-md px-1.5 py-0.5 text-xs font-bold text-white", COLOR_SUCURSAL[sucursal].fondo, className)}>{CORTO_SUCURSAL[sucursal]}</span>;
}

/** Con "las dos" elegidas, al agregar o dictar algo nuevo hay que decir para cuál es. */
export function PedirSucursal({ titulo, onElegir, onCerrar }: { titulo: string; onElegir: (s: Sucursal) => void; onCerrar: () => void }) {
  return (
    <Hoja abierta onCerrar={onCerrar} titulo={titulo}>
      <div className="flex flex-col gap-3 pb-2">
        {SUCURSALES.map((s) => (
          <button key={s} onClick={() => onElegir(s)} className={cx("rounded-2xl px-4 py-5 text-2xl font-extrabold text-white active:brightness-90", COLOR_SUCURSAL[s].fondo)}>
            {NOMBRE_SUCURSAL[s]}
          </button>
        ))}
      </div>
    </Hoja>
  );
}

/** Selector chico de sucursal (para editar un renglón). */
export function SelectorSucursal({ valor, onCambio }: { valor: Sucursal | null; onCambio: (s: Sucursal) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {SUCURSALES.map((s) => (
        <button
          key={s}
          type="button"
          onClick={() => onCambio(s)}
          className={cx("rounded-xl border-2 px-3 py-3 text-lg font-bold", valor === s ? cx(COLOR_SUCURSAL[s].fondo, COLOR_SUCURSAL[s].borde, "text-white") : "border-gray-200 bg-white text-gray-700")}
        >
          {NOMBRE_SUCURSAL[s]}
        </button>
      ))}
    </div>
  );
}
