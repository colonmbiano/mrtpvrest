import type { MetadataRoute } from "next";

// La caja y el panel del dueño son privados: no deben aparecer en buscadores.
export const dynamic = "force-static";

export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: "*", disallow: "/" }] };
}
