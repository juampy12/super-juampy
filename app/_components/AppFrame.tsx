"use client";
// Fase 5: el POS ocupa toda la ventana; el resto de las pantallas va en un
// contenedor centrado (como antes).
import { usePathname } from "next/navigation";

export default function AppFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "";
  const fullBleed = pathname === "/ventas" || pathname === "/pos-login";
  if (fullBleed) return <main id="contenido">{children}</main>;
  // Un solo <main> por pantalla: lo pone este marco (las pantallas usan <div>).
  return (
    <main id="contenido" className="mx-auto w-full max-w-[1280px] px-4 pb-6">
      {children}
    </main>
  );
}
