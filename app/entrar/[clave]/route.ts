import { cookies } from "next/headers";
import { COOKIE, cookieSesion, crearSesion, leerEnlaceInstalacion, leerSesion, rolDeClave } from "@/lib/server/auth";

// Acceso: /entrar/<clave permanente> (el link que se manda por WhatsApp) o /entrar/i.<enlace de instalación>
// (el que usa el ícono de la pantalla de inicio; vence y no es la clave permanente).
export async function GET(req: Request, ctx: { params: Promise<{ clave: string }> }) {
  const { clave } = await ctx.params;
  const url = new URL(req.url);
  const rol = clave.startsWith("i.") ? await leerEnlaceInstalacion(clave.slice(2)) : rolDeClave(clave);
  const res = (destino: string) => new Response(null, { status: 303, headers: { Location: new URL(destino, url).toString(), "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" } });
  if (!rol) {
    // si ya tiene sesión (ej. el ícono con un enlace vencido), entra igual sin error
    const c = await cookies();
    if (await leerSesion(c.get(COOKIE)?.value)) return res("/");
    await new Promise((r) => setTimeout(r, 800)); // frena intentos al azar
    return res("/?acceso=invalido");
  }
  const r = res("/");
  r.headers.append("Set-Cookie", cookieSesion(await crearSesion(rol)));
  return r;
}
