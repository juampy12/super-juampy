// Quién está usando la app. El link de dueño lo comparten Toro y las empleadas: al entrar cada uno toca su nombre.
// Las empleadas quedan atadas a su sucursal; Toro elige (una o las dos). El link de comprador es siempre Juampy.
import type { Rol, Sucursal } from "./tipos";

export interface Persona {
  id: string;
  nombre: string;
  rol: Rol;
  /** Sucursal fija: al tocar el nombre se entra directo. null = elige (o puede trabajar con las dos). */
  sucursal: Sucursal | null;
  detalle: string;
}

export const PERSONAS: Persona[] = [
  { id: "toro", nombre: "Toro", rol: "dueno", sucursal: null, detalle: "Dueño · las dos sucursales" },
  { id: "daya", nombre: "Daya", rol: "dueno", sucursal: "alberdi", detalle: "Alberdi" },
  { id: "dani", nombre: "Dani", rol: "dueno", sucursal: "san_martin", detalle: "Av. San Martín" },
];

export const COMPRADOR: Persona = { id: "juampy", nombre: "Juampy", rol: "comprador", sucursal: null, detalle: "Comprador" };

export function personasDeRol(rol: Rol): Persona[] {
  return rol === "comprador" ? [COMPRADOR] : PERSONAS;
}

export function buscarPersona(id: string | null | undefined): Persona | null {
  if (!id) return null;
  return [...PERSONAS, COMPRADOR].find((p) => p.id === id) ?? null;
}

/**
 * Nombre que se guarda como autor de un cambio. Nunca se confía ciegamente en el celular:
 * el link de comprador siempre es Juampy; el de dueño solo acepta las personas de ese link.
 */
export function autorValido(rol: Rol, porId: unknown): string | null {
  if (rol === "comprador") return COMPRADOR.nombre;
  const p = typeof porId === "string" ? buscarPersona(porId) : null;
  return p && p.rol === "dueno" ? p.nombre : null;
}
