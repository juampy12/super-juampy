import { COOKIE } from "@/lib/server/auth";

// Cierra la sesión en este celular y borra los datos guardados por la app (lista y precios).
export async function GET(req: Request) {
  const res = new Response(null, { status: 303, headers: { Location: new URL("/", req.url).toString(), "Clear-Site-Data": '"storage"' } });
  res.headers.append("Set-Cookie", `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
  return res;
}
