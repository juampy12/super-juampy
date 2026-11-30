import { exigirRol, respuestaError } from "@/lib/server/auth";
import { historialDeProducto, preciosEnRango } from "@/lib/server/datos";

export async function GET(req: Request) {
  try {
    await exigirRol("comprador");
    const u = new URL(req.url);
    const producto = u.searchParams.get("producto");
    if (producto) return Response.json({ precios: await historialDeProducto(producto) }, { headers: { "Cache-Control": "no-store" } });
    const desde = u.searchParams.get("desde");
    const hasta = u.searchParams.get("hasta");
    if (!desde || !hasta) return Response.json({ error: "Faltan fechas" }, { status: 400 });
    const precios = await preciosEnRango(desde, hasta, u.searchParams.get("proveedor"));
    return Response.json({ precios }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return respuestaError(e);
  }
}
