import "server-only";
import { generateText, Output, type LanguageModel } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { interpretacionSchema, type Interpretacion } from "../dictado";
import { esAgrupada, normalizarUnidad } from "../calculos";
import type { Item, Producto } from "../tipos";

// IA del dictado: Google AI Studio directo (GOOGLE_GENERATIVE_AI_API_KEY), plan gratuito.
// El AI Gateway de Vercel (que puede generar costos) queda APAGADO salvo que se active a propósito
// con DICTADO_USAR_GATEWAY=1.
export const MODELO_GATEWAY = process.env.DICTADO_MODEL || "google/gemini-3.6-flash";
const MODELOS_GOOGLE = (process.env.DICTADO_MODEL_GOOGLE || "gemini-3.6-flash,gemini-3.7-flash,gemini-3.8-flash,gemini-flash-latest,gemini-flash-lite-latest").split(",").map((m) => m.trim()).filter(Boolean);

function modelos(): { nombre: string; modelo: LanguageModel }[] {
  const lista: { nombre: string; modelo: LanguageModel }[] = [];
  const clave = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (clave) {
    const google = createGoogleGenerativeAI({ apiKey: clave });
    for (const m of MODELOS_GOOGLE) lista.push({ nombre: `google-directo:${m}`, modelo: google(m) });
  }
  if (process.env.DICTADO_USAR_GATEWAY === "1") lista.push({ nombre: `gateway:${MODELO_GATEWAY}`, modelo: MODELO_GATEWAY });
  return lista;
}

const SISTEMA = `Sos el asistente de compras de "Super Juampy", un supermercado de Charata, Chaco, Argentina.
El dueño (un señor mayor, habla en español argentino, de forma natural y a veces desordenada) dicta qué mercadería hay que comprar a los mayoristas.
Tu trabajo es convertir lo que dice en acciones sobre la lista de compras. Respondés SOLO con el JSON pedido.

REGLAS IMPORTANTES
1. NO INVENTES NADA. No agregues productos, marcas, cantidades, unidades ni presentaciones que no se hayan dicho.
   - Si no dijo la marca: marca = null (salvo que haya UNA sola coincidencia clara en el catálogo, ahí podés usar ese producto).
   - Si no dijo la cantidad: cantidad = null y duda = "¿Cuántos/as <unidad> de <producto>?".
   - Si no dijo la unidad: unidad = null (salvo que venga de la única coincidencia del catálogo).
2. Si hay VARIAS posibilidades en el catálogo para lo que dijo (ej: dijo "harina Favorita" y hay "000" y "0000"), NO elijas: poné duda + opciones con cada producto del catálogo (con su producto_catalogo_id).
3. Si hay UNA sola coincidencia clara en el catálogo (ej: dijo "Coca" y el catálogo solo tiene "Coca-Cola 2 L"... ojo: si dijo "Coca de dos litros" y existe Coca-Cola 2 L, es esa), usá su producto_catalogo_id y sus datos.
   Si en el catálogo hay Coca-Cola de varios tamaños y no dijo el tamaño, es una duda.
4. Para modificar algo que YA ESTÁ EN LA LISTA ACTUAL usá su item_id:
   - "agregame cinco cajas más de Coca" -> sumar, cantidad 5, item_id de la Coca de la lista.
   - "sacá el azúcar" -> quitar.
   - "sacame dos bultos de harina" -> restar, cantidad 2.
   - "en vez de diez cajas ponele quince" -> cambiar_cantidad, cantidad 15 (al ítem que tenía 10 o al mencionado).
   - "el aceite tiene que ser Natura" -> modificar, marca "Natura".
   - Si dice "más" de algo que NO está en la lista, es agregar.
   - Si nombra algo que ya está en la lista sin decir "más" (ej: repite "diez cajas de Coca"), usá cambiar_cantidad si la cantidad es distinta, o no hagas nada si es igual.
   - Si no queda claro a qué ítem de la lista se refiere, poné duda con opciones (con item_id en producto_catalogo_id = null y el texto del ítem).
5. Unidades comerciales (siempre en singular): caja, bulto, fardo, pack, paquete, bolsa, unidad, kilo, docena, cajon (cajón), y otras si las dice (maple, bidón, balde, tira, display, horma).
6. Números: "diez" = 10, "una docena" = cantidad 1 unidad docena, "media docena" = 0.5 docena, "litro y medio" = presentación "1,5 L", "dos litros" = "2 L", "un kilo" como presentación = "1 kg", "medio kilo" = "500 g", "tres ceros" = "000", "cuatro ceros" = "0000".
7. Términos argentinos: "Coca" = Coca-Cola, "la Serenísima", "yerba", "fideos", "lavandina", "detergente", "pañales", "fernet", "birra"/"cerveza". Corregí errores obvios de transcripción de marcas conocidas (ej: "naturá" -> "Natura").
8. Nombre: genérico y con mayúscula inicial ("Azúcar", "Aceite", "Harina", "Yerba", "Fideos"). Si el producto ES la marca (Coca-Cola, Sprite, Fernet Branca), nombre = la marca y marca = la marca.
9. Observaciones solo si dijo algo extra ("si no hay, traer de la otra", "que estén frías").
10. Si no se entiende nada o no habla de mercadería: acciones = [] y aviso con una frase corta.
12. NO OMITAS NADA: cada producto o cambio mencionado es UNA acción, en el mismo orden en que se dijo, aunque se repita el producto.
    Si el mismo producto aparece en unidades distintas (ej: "tres botellas más de Coca" y Coca está anotada en cajas), van como acciones separadas
    con su propia unidad (sumar con unidad "botella"); nunca conviertas ni juntes unidades distintas.
13. CONTENIDO DE CAJAS Y BULTOS: si dice cuántas unidades trae cada caja/bulto/fardo/pack ("dos cajas de doce", "un fardo de seis", "pack de cuatro",
    "caja por veinticuatro", "bulto de diez paquetes"), ponelo en unidades_por_bulto (12, 6, 4, 24, 10) y NO lo repitas en observaciones.
    No lo confundas con el tamaño del producto: "bulto de diez kilos de azúcar" -> presentacion "10 kg", unidades_por_bulto null;
    "caja de doce de Coca de medio litro" -> unidad caja, unidades_por_bulto 12, presentacion "500 ml".
    "una docena" ya es 12: unidad docena, unidades_por_bulto null. Si no lo dijo, null (no lo inventes ni lo saques del catálogo).
11. Ignorá muletillas ("este", "eh", "bueno", "anotame", "poneme").`;

function contexto(lista: Item[], catalogo: Producto[]) {
  const l = lista
    .map((i) => `- item_id=${i.id} | ${i.cantidad} ${i.unidad ?? ""}${i.unidades_por_bulto ? ` x${i.unidades_por_bulto}` : ""} | ${i.nombre} | marca=${i.marca ?? "-"} | pres=${i.presentacion ?? "-"}${i.observaciones ? ` | obs=${i.observaciones}` : ""}`)
    .join("\n");
  const c = catalogo
    .map((p) => `- id=${p.id} | ${p.nombre} | marca=${p.marca ?? "-"} | pres=${p.presentacion ?? "-"} | unidad=${p.unidad_compra ?? "-"}${p.unidades_por_bulto ? ` x${p.unidades_por_bulto}` : ""}`)
    .join("\n");
  return `LISTA ACTUAL (lo que ya está anotado):\n${l || "(vacía)"}\n\nCATÁLOGO (productos que se compraron o pidieron antes):\n${c || "(vacío todavía)"}`;
}

export async function interpretar(args: {
  audio?: { datos: Uint8Array; tipo: string } | null;
  texto?: string | null;
  lista: Item[];
  catalogo: Producto[];
}): Promise<Interpretacion> {
  const { audio, texto, lista, catalogo } = args;
  const contenido: (
    | { type: "text"; text: string }
    | { type: "file"; data: Uint8Array; mediaType: string }
  )[] = [{ type: "text", text: contexto(lista, catalogo) }];
  if (audio) {
    contenido.push({ type: "text", text: "Este es el audio del dueño. Transcribilo y convertilo en acciones:" });
    contenido.push({ type: "file", data: audio.datos, mediaType: audio.tipo });
  } else {
    contenido.push({ type: "text", text: `Esto es lo que dijo/escribió el dueño:\n"""${(texto ?? "").slice(0, 4000)}"""` });
  }

  const errores: string[] = [];
  const limite = Date.now() + 55_000;
  for (const { nombre, modelo } of modelos()) {
    const resta = limite - Date.now();
    if (resta < 5_000) break;
    try {
      const { output } = await generateText({
        model: modelo,
        system: SISTEMA,
        temperature: 0,
        maxRetries: 0, // si un modelo está saturado, pasar enseguida al siguiente
        providerOptions: { google: { thinkingConfig: { thinkingLevel: "low" } } },
        output: Output.object({ schema: interpretacionSchema }),
        messages: [{ role: "user", content: contenido }],
        abortSignal: AbortSignal.timeout(resta),
      });
      return sanear(output, lista, catalogo);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error(`[dictado] falló ${nombre}: ${msg}`);
      errores.push(`${nombre}: ${msg.slice(0, 160)}`);
    }
  }
  const cuota = errores.some((e) => /quota|rate.?limit|429|resource.?exhausted/i.test(e));
  throw new Error(
    cuota
      ? "Se alcanzó el límite gratuito de la IA por un rato. Probá en un minuto o cargá a mano."
      : errores.length
        ? "No se pudo interpretar el dictado (la IA no respondió). Probá de nuevo o cargá a mano."
        : "Falta configurar la IA del dictado (GOOGLE_GENERATIVE_AI_API_KEY).",
  );
}

/** Valida que los ids existan y normaliza unidades. Nunca confía ciegamente en el modelo. */
export function sanear(r: Interpretacion, lista: Item[], catalogo: Producto[]): Interpretacion {
  const items = new Set(lista.map((i) => i.id));
  const prods = new Map(catalogo.map((p) => [p.id, p]));
  const acciones = r.acciones
    .map((a) => {
      const b = { ...a, opciones: (a.opciones ?? []).slice(0, 4) };
      if (b.item_id && !items.has(b.item_id)) b.item_id = null;
      if (b.producto_catalogo_id && !prods.has(b.producto_catalogo_id)) b.producto_catalogo_id = null;
      b.opciones = b.opciones.map((o) => ({
        ...o,
        producto_catalogo_id: o.producto_catalogo_id && prods.has(o.producto_catalogo_id) ? o.producto_catalogo_id : null,
        unidad: normalizarUnidad(o.unidad),
      }));
      b.unidad = normalizarUnidad(b.unidad);
      if (b.cantidad !== null && (!Number.isFinite(b.cantidad) || b.cantidad <= 0)) b.cantidad = null;
      // el contenido por caja solo tiene sentido en unidades que agrupan (caja, bulto, fardo, pack…)
      const upb = b.unidades_por_bulto ?? null;
      b.unidades_por_bulto = upb != null && Number.isFinite(upb) && upb > 1 && upb <= 10000 && esAgrupada(b.unidad) && b.unidad !== "docena" ? upb : null;
      // si referencia a ítem inexistente, una modificación se convierte en duda
      if (b.tipo !== "agregar" && !b.item_id) {
        if (b.tipo === "sumar" && b.nombre) {
          b.tipo = "agregar";
        } else if (!b.duda) {
          b.duda = "¿A qué producto de la lista te referís?";
          b.opciones = lista.slice(0, 4).map((i) => ({
            texto: [i.nombre, i.marca, i.presentacion].filter(Boolean).join(" "),
            producto_catalogo_id: null,
            nombre: i.nombre,
            marca: i.marca,
            presentacion: i.presentacion,
            unidad: i.unidad,
            cantidad: null,
          }));
        }
      }
      if (b.tipo === "agregar" && !b.nombre && !b.producto_catalogo_id && !b.opciones.length) return null;
      if (b.tipo === "agregar" && b.producto_catalogo_id) {
        const p = prods.get(b.producto_catalogo_id)!;
        b.nombre = b.nombre || p.nombre;
        b.marca = b.marca ?? p.marca;
        b.presentacion = b.presentacion ?? p.presentacion;
        b.unidad = b.unidad ?? normalizarUnidad(p.unidad_compra);
      }
      if ((b.tipo === "agregar" || b.tipo === "sumar" || b.tipo === "restar" || b.tipo === "cambiar_cantidad") && b.cantidad === null && !b.duda) {
        b.duda = `¿Cuánto${b.unidad ? ` (${b.unidad})` : ""}?`;
      }
      return b;
    })
    .filter((a): a is NonNullable<typeof a> => a !== null);
  return { ...r, acciones };
}
