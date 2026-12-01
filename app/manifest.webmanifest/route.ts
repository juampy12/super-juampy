import { cookies } from "next/headers";
import { COOKIE, crearEnlaceInstalacion, leerSesion } from "@/lib/server/auth";

// El manifest se arma por usuario: en iPhone la app instalada en la pantalla de inicio no comparte la sesión
// de Safari, por eso el start_url lleva un ENLACE DE INSTALACIÓN firmado que vence en 30 días
// (nunca la clave permanente). Pasado ese plazo, el ícono sigue entrando porque ya tiene su propia sesión.
export async function GET() {
  const c = await cookies();
  const rol = await leerSesion(c.get(COOKIE)?.value);
  const start = rol ? `/entrar/i.${await crearEnlaceInstalacion(rol)}` : "/";
  const manifest = {
    id: "/",
    name: "Compras Super Juampy",
    short_name: "Compras SJ",
    description: "Lista de compras y precios de Super Juampy",
    start_url: start,
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#ffffff",
    theme_color: "#CC2020",
    lang: "es-AR",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
  return new Response(JSON.stringify(manifest), {
    headers: { "Content-Type": "application/manifest+json", "Cache-Control": "private, no-store" },
  });
}
