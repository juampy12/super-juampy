import { exigirRol, respuestaError } from "@/lib/server/auth";
import { aplicarOps } from "@/lib/server/datos";

export async function POST(req: Request) {
  try {
    const rol = await exigirRol();
    const body = (await req.json()) as { ops?: unknown[] };
    if (!Array.isArray(body.ops)) return Response.json({ error: "Faltan operaciones" }, { status: 400 });
    const resultados = await aplicarOps(rol, body.ops);
    return Response.json({ resultados }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return respuestaError(e);
  }
}
