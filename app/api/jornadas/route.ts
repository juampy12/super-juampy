import { exigirRol, respuestaError } from "@/lib/server/auth";
import { armarResumen, listarJornadas } from "@/lib/server/datos";
import { db } from "@/lib/server/supabase";

export async function GET(req: Request) {
  try {
    await exigirRol("comprador");
    const u = new URL(req.url);
    if (u.searchParams.get("actual")) {
      const j = await db().from("compras_jornadas").select("id,iniciada_at").is("finalizada_at", null).maybeSingle();
      if (!j.data) return Response.json({ resumen: null });
      return Response.json({ resumen: await armarResumen(j.data.id, j.data.iniciada_at) }, { headers: { "Cache-Control": "no-store" } });
    }
    return Response.json({ jornadas: await listarJornadas() }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return respuestaError(e);
  }
}
