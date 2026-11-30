import { exigirRol, respuestaError } from "@/lib/server/auth";
import { cargarEstado } from "@/lib/server/datos";

export async function GET() {
  try {
    const rol = await exigirRol();
    const estado = await cargarEstado(rol);
    return Response.json(estado, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return respuestaError(e);
  }
}
