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

## Arquitectura

- **Next.js 16 + React 19 + TypeScript + Tailwind 4**, desplegado en **Vercel** (región São Paulo `gru1`).
- **Supabase** (mismo proyecto que el POS, `lvaqdqipbaoambdvxudx`), tablas con prefijo `compras_`. Migración en `supabase/migrations/`.
- Todo acceso a datos pasa por el servidor con la service role key. Las tablas tienen **RLS activo sin políticas** y sin permisos para `anon`/`authenticated`: con la clave pública no se puede leer nada.
- **Tiempo real**: un trigger en la base manda un aviso "cambió algo" (sin datos) por Supabase Realtime Broadcast; los celulares vuelven a pedir el estado por la API con su sesión. Además hay refresco cada 30 s y al volver a la app.
- **Sin internet**: la lista queda guardada en el celular (localStorage) y los cambios entran a una cola con IDs únicos; al volver la conexión se envían en orden. Los cambios son idempotentes (no se duplican) y las sumas/restas son atómicas en la base (`compras_item_sumar`), así que si los dos editan a la vez no se pisan. Un service worker permite abrir la app sin conexión.
- **Precios**: `compras_precios` es de solo-agregar. Un trigger impide modificar o borrar registros; las equivocaciones se **anulan** (quedan en el historial tachadas).

### Dictado por voz

1. El celular graba con `MediaRecorder` (funciona en iPhone y Android; no depende de la Web Speech API) y convierte a WAV mono 16 kHz (máx. 2 min).
2. `/api/dictado` manda el audio + la lista actual + el catálogo a **Gemini 3.6 Flash** por **Vercel AI Gateway** (autenticación automática con OIDC en Vercel, sin API key).
3. La respuesta es JSON validado con Zod (`lib/dictado.ts`): acciones `agregar / sumar / restar / cambiar_cantidad / quitar / modificar`, con `duda` + `opciones` cuando hay ambigüedad.
4. El servidor sanea la respuesta (ids inexistentes, unidades), y el celular muestra "Esto entendí" para confirmar con un botón. Las dudas se preguntan una por una.
5. Alternativa: "Prefiero escribir" usa el mismo intérprete con texto. "Agregar a mano" funciona sin internet.

**Costo estimado**: ~USD 0,002–0,006 por dictado de 1 minuto (audio ~USD 1/M tokens de entrada + catálogo). 300 dictados por mes ≈ USD 1–2. Vercel AI Gateway incluye créditos gratis mensuales; si se agotan hay que cargar saldo en Vercel → AI Gateway.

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
| `DICTADO_MODEL` | Opcional. Modelo del AI Gateway (default `google/gemini-3.6-flash`) |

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
