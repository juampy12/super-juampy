import { exigirRol, respuestaError } from "@/lib/server/auth";
import { catalogoParaDictado } from "@/lib/server/datos";
import { interpretar } from "@/lib/server/dictado";
import type { Item } from "@/lib/tipos";

export const maxDuration = 60;

const MAX_AUDIO = 4 * 1024 * 1024;

export async function POST(req: Request) {
  try {
    await exigirRol();
    const form = await req.formData();
    const audio = form.get("audio");
    const texto = form.get("texto");
    let lista: Item[] = [];
    try {
      lista = JSON.parse(String(form.get("lista") ?? "[]")) as Item[];
    } catch {
      lista = [];
    }
    lista = lista.slice(0, 300);

    let audioDatos: { datos: Uint8Array; tipo: string } | null = null;
    if (audio instanceof Blob && audio.size > 0) {
      if (audio.size > MAX_AUDIO) return Response.json({ error: "El audio es muy largo. Probá dictar en partes." }, { status: 413 });
      const tipo = (audio.type || "audio/wav").split(";")[0];
      audioDatos = { datos: new Uint8Array(await audio.arrayBuffer()), tipo };
    } else if (typeof texto !== "string" || !texto.trim()) {
      return Response.json({ error: "No llegó audio ni texto" }, { status: 400 });
    }

    const catalogo = await catalogoParaDictado();
    const resultado = await interpretar({
      audio: audioDatos,
      texto: typeof texto === "string" ? texto : null,
      lista,
      catalogo,
    });
    return Response.json(resultado, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (/timeout|aborted/i.test(msg)) return Response.json({ error: "Tardó demasiado en entender el audio. Probá de nuevo." }, { status: 504 });
    return respuestaError(e);
  }
}
