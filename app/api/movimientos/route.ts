import { exigirRol, respuestaError } from "@/lib/server/auth";
import { listarMovimientos } from "@/lib/server/datos";

// Quién anotó, cambió o sacó cada cosa de la lista. Solo lo ve el comprador.
export async function GET() {
  try {
    await exigirRol("comprador");
    return Response.json({ movimientos: await listarMovimientos() }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return respuestaError(e);
  }
}
