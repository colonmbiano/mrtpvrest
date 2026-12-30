import path from "node:path";
import { fileURLToPath } from "node:url";

const appDir = path.dirname(fileURLToPath(import.meta.url));
const isMobileBuild = process.env.CAPACITOR_BUILD === "true";

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: isMobileBuild ? "export" : undefined,
  images: { unoptimized: true },
  turbopack: { root: path.resolve(appDir, "../..") },
  trailingSlash: true,
  // Cabeceras de seguridad para la versión web (Vercel). En el build de
  // Capacitor (output: export) Next no sirve cabeceras, por eso solo en web.
  ...(isMobileBuild
    ? {}
    : {
        async headers() {
          return [
            {
              source: "/:path*",
              headers: [
                // Nadie puede incrustar la caja ni el admin en un iframe (clickjacking).
                { key: "X-Frame-Options", value: "DENY" },
                { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
                { key: "X-Content-Type-Options", value: "nosniff" },
                { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
                // La cámara se queda para el escáner de códigos; lo demás, apagado.
                { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=()" },
                // Caja y panel son privados: fuera de buscadores.
                { key: "X-Robots-Tag", value: "noindex, nofollow" },
              ],
            },
            {
              // El APK abre la plantilla en el navegador del sistema: forzar la
              // descarga en vez de mostrarla como texto.
              source: "/plantilla-catalogo.csv",
              headers: [
                { key: "Content-Type", value: "text/csv; charset=utf-8" },
                { key: "Content-Disposition", value: 'attachment; filename="plantilla-catalogo.csv"' },
              ],
            },
          ];
        },
      }),
};

export default nextConfig;
