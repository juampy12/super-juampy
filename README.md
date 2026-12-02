# Compras · Super Juampy

Asistente de compras de mercadería para Super Juampy (Charata, Chaco): el dueño dicta la lista con la voz, el comprador la ve en tiempo real, registra precios por mayorista y la app arma el historial, las variaciones y los gastos.

## Cómo se entra

No hay PIN. Cada persona entra **una sola vez** con su link personal y queda logueada en ese celular (~13 meses):

| Quién | Link | Qué ve |
|---|---|---|
| Dueño (papá) | `https://<dominio>/entrar/<ACCESO_DUENO>` | Dictar, agregar a mano, ver lista |
| Comprador | `https://<dominio>/entrar/<ACCESO_COMPRADOR>` | Todo: lista, compras, precios, proveedores, jornadas |

- Para instalarla como app: abrir el link → menú del navegador → **Agregar a pantalla de inicio**. En iPhone el ícono instalado ya incluye el acceso (el manifest se arma por usuario).
- Si un link se filtra: cambiar `ACCESO_DUENO` / `ACCESO_COMPRADOR` en Vercel y redeployar. Para cerrar **todas** las sesiones abiertas: cambiar `SESSION_VERSION` (por ej. a `2`).
- `/salir` cierra la sesión en ese celular.

## Sucursales (Av. San Martín / Alberdi)

- Cada vez que se entra a la app aparece **«¿Para qué sucursal?»** (no queda fija en el celular). Se vuelve a preguntar si se
  reabre la app o si quedó sin usar un rato (20 min el dueño, 3 h el comprador). Arriba siempre se ve la sucursal elegida
  y tocándola se cambia.
- Cada renglón de la lista pertenece a una sucursal: lo mismo pedido por las dos queda en renglones separados y nunca se suman entre sí.
- El comprador puede elegir una sucursal (compra separada) o **«Las dos juntas»** (compra en conjunto): el mismo producto
  pedido por las dos aparece en un solo renglón; se carga el precio una vez y la cantidad de cada sucursal. Se guarda una
  compra por sucursal con el mismo `grupo_id` (así cada una tiene su gasto, y la variación de precio no se compara contra la otra parte).
- El resumen de la jornada muestra el gasto por sucursal y **qué va a cada una** (también para mandar por WhatsApp).
- Los renglones anteriores a esta función quedan «Sin sucursal»: se ven en las dos y se asignan desde «Editar».
- El dictado guarda el contenido de cajas/bultos («dos cajas **de 12**») como dato (`unidades_por_bulto`), lo que permite
  convertir compras en botellas o en cajas de otro tamaño sin adivinar.

## Arquitectura

- **Next.js 16 + React 19 + TypeScript + Tailwind 4**, desplegado en **Vercel** (región São Paulo `gru1`).
- **Supabase** (mismo proyecto que el POS, `lvaqdqipbaoambdvxudx`), tablas con prefijo `compras_`. Migración en `supabase/migrations/`.
- Todo acceso a datos pasa por el servidor con la service role key. Las tablas tienen **RLS activo sin políticas** y sin permisos para `anon`/`authenticated`: con la clave pública no se puede leer nada.
- **Tiempo real**: un trigger en la base manda un aviso "cambió algo" (sin datos) por Supabase Realtime Broadcast; los celulares vuelven a pedir el estado por la API con su sesión. Además hay refresco cada 30 s y al volver a la app.
- **Sin internet**: la lista queda guardada en el celular (localStorage) y los cambios entran a una cola con IDs únicos; al volver la conexión se envían en orden. Los cambios son idempotentes (no se duplican) y las sumas/restas son atómicas en la base (`compras_item_sumar`), así que si los dos editan a la vez no se pisan. Un service worker permite abrir la app sin conexión.
- **Precios**: `compras_precios` es de solo-agregar. Un trigger impide modificar o borrar registros; las equivocaciones se **anulan** (quedan en el historial tachadas).

### Dictado por voz

1. El celular graba con `MediaRecorder` (funciona en iPhone y Android; no depende de la Web Speech API) y convierte a WAV mono 16 kHz (máx. 2 min).
2. `/api/dictado` manda el audio + la lista actual + el catálogo a **Gemini Flash** (entiende audio directo, no hace falta transcribir aparte):
   - **Principal (gratis):** Google AI Studio con `GOOGLE_GENERATIVE_AI_API_KEY` (clave gratuita, sin tarjeta, en https://aistudio.google.com/apikey). Prueba en orden `gemini-3.6-flash`, `gemini-3.7-flash`, `gemini-3.8-flash`, `gemini-flash-latest` y `gemini-flash-lite-latest` (si uno está saturado pasa al siguiente).
   - **Respaldo:** Vercel AI Gateway (`google/gemini-3.6-flash`), que necesita una tarjeta cargada en Vercel. Si no está activo, simplemente se saltea.
3. La respuesta es JSON validado con Zod (`lib/dictado.ts`): acciones `agregar / sumar / restar / cambiar_cantidad / quitar / modificar`, con `duda` + `opciones` cuando hay ambigüedad.
4. El servidor sanea la respuesta (ids inexistentes, unidades), y el celular muestra "Esto entendí" para confirmar con un botón. Las dudas se preguntan una por una.
5. Alternativa: "Prefiero escribir" usa el mismo intérprete con texto. "Agregar a mano" funciona sin internet.

**Costo**: con la clave gratuita de Google AI Studio, USD 0 (el plan gratis tiene límites por minuto y por día muy por encima del uso de un supermercado; Google puede usar los datos del plan gratis para mejorar sus productos). Si algún día se pasa a pago o al AI Gateway: ~USD 0,002–0,006 por dictado de 1 minuto, unos USD 1–2 por mes.

### Comparación de precios

- Mismo producto + misma unidad + mismo contenido por bulto → se compara el precio de la caja/bulto.
- Si cambió la cantidad por bulto → se compara el **costo por unidad** (precio neto ÷ unidades por bulto).
- Si no hay forma de comparar (otra presentación sin datos por unidad) → "No comparable".
- Siempre se muestra la fecha de cada precio.
- Tests: `npm test` (`lib/calculos.test.ts`).

## Variables de entorno (Vercel)

| Variable | Para qué |
|---|---|
| `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL` | URL del proyecto Supabase |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Clave pública (solo se usa para escuchar el aviso de tiempo real) |
| `SUPABASE_SERVICE_ROLE_KEY` | Clave secreta, solo servidor |
| `COMPRAS_REALTIME_TOPIC` | Canal de avisos (debe coincidir con el de la función `compras_notificar`) |
| `ACCESO_DUENO`, `ACCESO_COMPRADOR` | Final de los links de acceso |
| `SESSION_SECRET` | Firma de las sesiones (≥32 caracteres) |
| `SESSION_VERSION` | Opcional. Cambiarlo invalida todas las sesiones |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Clave gratuita de Google AI Studio para el dictado |
| `DICTADO_MODEL_GOOGLE` | Opcional. Modelos de Google separados por coma (default `gemini-3.6-flash,gemini-3.7-flash,gemini-3.8-flash,gemini-flash-latest,gemini-flash-lite-latest`) |
| `DICTADO_MODEL` | Opcional. Modelo del AI Gateway de respaldo (default `google/gemini-3.6-flash`) |

## Desarrollo local

```bash
npm install
npx vercel env pull .env.local   # o copiar las variables a mano
npx vercel env pull --environment=production  # para tener VERCEL_OIDC_TOKEN y usar el AI Gateway en local
npm run dev
npm test
```

## Pendientes / limitaciones conocidas

- La base de Supabase está en plan gratis: si no se usa durante 7 días se pausa sola. Con el uso diario no debería pasar; si pasa, reactivarla desde supabase.com.
- Para tener el proyecto `tavo-turnos` y este activos a la vez hay que pasar la organización de Supabase a Pro (o pausar otro proyecto).
- El dictado necesita internet (la carga manual no).
- El historial de precios que se guarda en el celular para usar sin conexión son los últimos 5.000 registros; las consultas completas se hacen al servidor.
- Funciones futuras preparadas en el esquema: `compras_productos.pos_product_id` y `codigo_barras` (vínculo con el POS y escaneo), `compras_proveedores.pos_supplier_id`.
