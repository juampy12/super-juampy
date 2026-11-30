import "server-only";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import type { Rol } from "../tipos";

export const COOKIE = "sjc_sesion";
const DURACION_SEG = 60 * 60 * 24 * 400; // ~13 meses: sesión persistente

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
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secreto(), { algorithms: ["HS256"] });
    if ((payload.v ?? "1") !== (process.env.SESSION_VERSION ?? "1")) return null;
    return payload.rol === "dueno" || payload.rol === "comprador" ? payload.rol : null;
  } catch {
    return null;
  }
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
  return leerSesion(c.get(COOKIE)?.value);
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
