// Esquema compartido de la interpretación de dictados (cliente y servidor).
import { z } from "zod";

export const opcionSchema = z.object({
  texto: z.string().describe("Cómo se muestra la opción al usuario, corta. Ej: 'Favorita 000'"),
  producto_catalogo_id: z.string().nullable().describe("id del catálogo si la opción es un producto conocido"),
  nombre: z.string().nullable(),
  marca: z.string().nullable(),
  presentacion: z.string().nullable(),
  unidad: z.string().nullable(),
  cantidad: z.number().nullable(),
});

export const accionSchema = z.object({
  tipo: z
    .enum(["agregar", "sumar", "restar", "cambiar_cantidad", "quitar", "modificar"])
    .describe(
      "agregar: producto nuevo en la lista. sumar/restar: cambiar cantidad relativa de un ítem que YA está en la lista. cambiar_cantidad: fijar la cantidad total de un ítem existente. quitar: sacarlo de la lista. modificar: cambiar marca/presentación/unidad/observaciones de un ítem existente.",
    ),
  item_id: z.string().nullable().describe("id del ítem de la LISTA ACTUAL al que se refiere (para sumar/restar/cambiar_cantidad/quitar/modificar). null si es agregar."),
  producto_catalogo_id: z.string().nullable().describe("id del CATÁLOGO solo si hay UNA coincidencia clara. null si no hay o si hay varias."),
  nombre: z.string().nullable().describe("Nombre genérico del producto, ej 'Gaseosa', 'Azúcar', 'Aceite', 'Harina', 'Yerba'. Para marcas que son el producto (Coca-Cola) usar el nombre de la marca."),
  marca: z.string().nullable().describe("Marca SOLO si se dijo o si viene de la única coincidencia del catálogo"),
  presentacion: z.string().nullable().describe("Tamaño/variedad dicha, ej '2 L', '1,5 L', '1 kg', '000', '500 g'. null si no se dijo"),
  unidad: z.string().nullable().describe("Unidad de compra en singular: caja, bulto, fardo, pack, paquete, bolsa, unidad, kilo, docena, cajon u otra dicha. null si no se dijo"),
  cantidad: z.number().nullable().describe("Cantidad numérica dicha. Para sumar/restar es la cantidad a sumar/restar. null si no se dijo"),
  unidades_por_bulto: z
    .number()
    .nullable()
    .describe("Cuántas unidades trae cada caja/bulto/fardo/pack/display dicho: 'dos cajas DE DOCE' = 12, 'fardo de seis' = 6, 'pack de cuatro' = 4. null si no se dijo. NUNCA es el tamaño (2 L, 10 kg) ni la cantidad pedida."),
  observaciones: z.string().nullable().describe("Aclaraciones dichas, ej 'que sea sin TACC', 'si no hay, traer la de 1 L'"),
  duda: z.string().nullable().describe("Pregunta corta y concreta SOLO sobre el dato ambiguo. null si no hay duda."),
  opciones: z.array(opcionSchema).describe("Opciones para resolver la duda (máx 4). Vacío si no hay duda o si la duda es solo la cantidad."),
});

export const interpretacionSchema = z.object({
  transcripcion: z.string().describe("Lo que dijo la persona, textual"),
  acciones: z.array(accionSchema),
  aviso: z.string().nullable().describe("Mensaje corto si no se entendió nada útil o el audio estaba vacío; si no, null"),
});

export type Accion = z.infer<typeof accionSchema>;
export type OpcionDuda = z.infer<typeof opcionSchema>;
export type Interpretacion = z.infer<typeof interpretacionSchema>;
