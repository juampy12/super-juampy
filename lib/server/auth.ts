import "server-only";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import type { Rol } from "../tipos";

export const COOKIE = "sjc_sesion";
// Sesión deslizante: dura 90 días desde el último uso y se renueva sola (máximo que permiten los navegadores: 400).
const DURACION_SEG = 60 * 60 * 24 * 90;
const RENOVAR_DESPUES_SEG = 60 * 60 * 24 * 7;
// Enlace de instalación (para el ícono en la pantalla de inicio): firmado y con vencimiento, no es la clave permanente.
const INSTALACION_SEG = 60 * 60 * 24 * 30;

function secreto() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET no configurado");
  return new TextEncoder().encode(s);
}

/** Compara strings en tiempo constante. */
function iguales(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/** Devuelve el rol que corresponde a una clave de acceso (el final del link). */
export function rolDeClave(clave: string): Rol | null {
  const d = process.env.ACCESO_DUENO;
  const c = process.env.ACCESO_COMPRADOR;
  if (c && iguales(clave, c)) return "comprador";
  if (d && iguales(clave, d)) return "dueno";
  return null;
}

export function claveDeRol(rol: Rol): string | null {
  return (rol === "comprador" ? process.env.ACCESO_COMPRADOR : process.env.ACCESO_DUENO) ?? null;
}

export async function crearSesion(rol: Rol): Promise<string> {
  // La versión permite invalidar todas las sesiones cambiando SESSION_VERSION.
  return new SignJWT({ rol, v: process.env.SESSION_VERSION ?? "1" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${DURACION_SEG}s`)
    .sign(secreto());
}

export async function leerSesion(token: string | undefined): Promise<Rol | null> {
  return (await leerSesionCompleta(token))?.rol ?? null;
}

export async function leerSesionCompleta(token: string | undefined): Promise<{ rol: Rol; iat: number } | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secreto(), { algorithms: ["HS256"] });
    if ((payload.v ?? "1") !== (process.env.SESSION_VERSION ?? "1")) return null;
    if (payload.tipo === "instalar") return null; // un enlace de instalación no es una sesión
    const rol = payload.rol === "dueno" || payload.rol === "comprador" ? payload.rol : null;
    return rol ? { rol, iat: Number(payload.iat ?? 0) } : null;
  } catch {
    return null;
  }
}

export async function crearEnlaceInstalacion(rol: Rol): Promise<string> {
  return new SignJWT({ rol, tipo: "instalar", v: process.env.SESSION_VERSION ?? "1" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${INSTALACION_SEG}s`)
    .sign(secreto());
}

export async function leerEnlaceInstalacion(token: string): Promise<Rol | null> {
  try {
    const { payload } = await jwtVerify(token, secreto(), { algorithms: ["HS256"] });
    if (payload.tipo !== "instalar" || (payload.v ?? "1") !== (process.env.SESSION_VERSION ?? "1")) return null;
    return payload.rol === "dueno" || payload.rol === "comprador" ? payload.rol : null;
  } catch {
    return null;
  }
}

/** Arma el encabezado Set-Cookie de la sesión. */
export function cookieSesion(token: string): string {
  const partes = [`${COOKIE}=${token}`, "Path=/", `Max-Age=${DURACION_SEG}`, "HttpOnly", "SameSite=Lax"];
  if (process.env.NODE_ENV === "production") partes.push("Secure");
  return partes.join("; ");
}

export const opcionesCookie = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: DURACION_SEG,
};

export async function rolActual(): Promise<Rol | null> {
  const c = await cookies();
  const s = await leerSesionCompleta(c.get(COOKIE)?.value);
  if (!s) return null;
  // renovación: si la sesión tiene más de 7 días, se emite una nueva (90 días más desde hoy)
  if (Date.now() / 1000 - s.iat > RENOVAR_DESPUES_SEG) {
    try {
      c.set(COOKIE, await crearSesion(s.rol), opcionesCookie);
    } catch {
      /* en algunos contextos no se puede escribir la cookie: no pasa nada */
    }
  }
  return s.rol;
}

export class ErrorHttp extends Error {
  constructor(public status: number, mensaje: string) {
    super(mensaje);
  }
}

export async function exigirRol(...permitidos: Rol[]): Promise<Rol> {
  const rol = await rolActual();
  if (!rol) throw new ErrorHttp(401, "Sin sesión. Abrí tu link de acceso.");
  if (permitidos.length && !permitidos.includes(rol)) throw new ErrorHttp(403, "No tenés permiso para esto.");
  return rol;
}

export function respuestaError(e: unknown) {
  if (e instanceof ErrorHttp) return Response.json({ error: e.message }, { status: e.status });
  console.error(e);
  const msg = e instanceof Error ? e.message : "Error inesperado";
  return Response.json({ error: msg }, { status: 500 });
}
