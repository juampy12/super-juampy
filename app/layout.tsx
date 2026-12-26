import JsonLd from "./seo-jsonld";
import "./globals.css";
import AIChat from "@/app/_components/AIChat";
import ServiceWorker from "@/app/_components/ServiceWorker";
import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import localFont from "next/font/local";
import HeaderNav from "./_components/HeaderNav";
import { Toaster } from "react-hot-toast";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
// Fase 5: tipografía de precios (Barlow Condensed, licencia OFL), solo dígitos y signos: 5 KB.
const precio = localFont({ src: "./fonts/precio-600.woff2", weight: "600", variable: "--font-precio", display: "swap" });

export const metadata: Metadata = {
  manifest: "/manifest.json",
  title: "Super Juampy",
  description: "POS y reportes — Super Juampy",
  robots: { index: false, follow: false },
  alternates: { canonical: "https://super-juampy.vercel.app" },
  icons: {
    icon: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    title: "Super Juampy POS",
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  themeColor: "#CC2020",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <body className={`${inter.variable} ${precio.variable} ${inter.className} min-h-dvh bg-[#F3F4F6] text-[#1F2328]`}>
        <HeaderNav />

        <div className="mx-auto max-w-6xl px-4 pb-4">
          <div className="max-w-7xl mx-auto">{children}</div>

          <Toaster position="bottom-center" containerStyle={{ bottom: 80 }} />
          <JsonLd />
        </div>

        <AIChat />
        <ServiceWorker />
      </body>
    </html>
  );
}
