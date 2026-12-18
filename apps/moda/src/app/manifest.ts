import type { MetadataRoute } from "next";

// Metadata route estático: Next genera /manifest.webmanifest y enlaza el
// <link rel="manifest">. force-static lo deja compatible con el build de
// Capacitor (output: 'export'). Permite "Agregar a inicio" en iPhone/Android.
export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "MRTPV Retail · Punto de Venta",
    short_name: "MRTPV Retail",
    description: "TPV retail multigiro con inventario, listas de precio y caja en tiempo real",
    start_url: "/",
    display: "standalone",
    background_color: "#dfe5e2",
    theme_color: "#ea580c",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
