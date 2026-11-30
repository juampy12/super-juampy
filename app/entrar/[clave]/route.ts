import { COOKIE, crearSesion, opcionesCookie, rolDeClave } from "@/lib/server/auth";

// Link de acceso: /entrar/<clave>. Se abre una vez y queda la sesión guardada.
export async function GET(req: Request, ctx: { params: Promise<{ clave: string }> }) {
  const { clave } = await ctx.params;
  const rol = rolDeClave(clave);
  const url = new URL(req.url);
  if (!rol) {
    await new Promise((r) => setTimeout(r, 800)); // frena intentos al azar
    return Response.redirect(new URL("/?acceso=invalido", url), 303);
  }
  const token = await crearSesion(rol);
  const destino = new URL("/", url);
  const res = new Response(null, { status: 303, headers: { Location: destino.toString() } });
  const partes = [
    `${COOKIE}=${token}`,
    `Path=${opcionesCookie.path}`,
    `Max-Age=${opcionesCookie.maxAge}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (opcionesCookie.secure) partes.push("Secure");
  res.headers.append("Set-Cookie", partes.join("; "));
  return res;
}
