import "./globals.css";
import type { ReactNode } from "react";

export const metadata = {
  title: "MRTPV Retail · Punto de Venta",
  description: "TPV retail multigiro con inventario, listas de precio y caja en tiempo real",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "MRTPV Retail", statusBarStyle: "default" as const },
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover" as const,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
