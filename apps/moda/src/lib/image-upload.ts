// Fotos de producto desde el celular.
//
// El backend (POST /api/upload/image → Cloudinary) acepta JPEG/PNG/WebP de hasta
// 5 MB. Una foto de iPhone pesa 3–8 MB y a veces llega en HEIC, así que aquí se
// reduce a 1200 px por lado y se re-codifica a JPEG antes de subirla: entra en
// el límite, sube rápido con datos móviles y el formato siempre es aceptado.

import { getApiUrl } from "./config";
import { ADMIN_KEYS, getAdminToken } from "./admin-auth";
import { refreshAdminSession } from "./admin-api";

const MAX_SIDE = 1200;
const QUALITY = 0.82;

async function decode(file: Blob): Promise<{ draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      // imageOrientation respeta la rotación EXIF (fotos de iPhone de lado).
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
      return { draw: (ctx, w, h) => ctx.drawImage(bmp, 0, 0, w, h), width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch { /* cae al <img> */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("No se pudo leer la imagen"));
      el.src = url;
    });
    return { draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h), width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

/** Reduce la foto a JPEG de máximo 1200 px. Si el navegador no la puede leer, lanza un error claro. */
export async function compressImage(file: File): Promise<Blob> {
  let src;
  try {
    src = await decode(file);
  } catch {
    throw new Error("Este navegador no pudo abrir la foto. Intenta tomarla de nuevo o elige otra.");
  }
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(src.width, src.height));
    const w = Math.max(1, Math.round(src.width * scale));
    const h = Math.max(1, Math.round(src.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No se pudo procesar la foto.");
    ctx.fillStyle = "#ffffff"; // PNG con transparencia → fondo blanco en JPEG
    ctx.fillRect(0, 0, w, h);
    src.draw(ctx, w, h);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", QUALITY));
    if (!blob) throw new Error("No se pudo procesar la foto.");
    return blob;
  } finally {
    src.close();
  }
}

/** Comprime y sube la foto con la sesión del dueño. Devuelve la URL https pública. */
export async function uploadProductImage(file: File): Promise<string> {
  const blob = await compressImage(file);
  const body = new FormData();
  body.append("image", blob, "producto.jpg");

  const send = () => {
    const headers: Record<string, string> = {};
    const token = getAdminToken();
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const restaurantId = typeof window !== "undefined" ? localStorage.getItem(ADMIN_KEYS.restaurantId) : null;
    if (restaurantId) headers["x-restaurant-id"] = restaurantId;
    return fetch(`${getApiUrl()}/api/upload/image`, { method: "POST", headers, body });
  };

  let res: Response;
  try {
    res = await send();
    // Sesión vencida a mitad del alta: se renueva y se reintenta una vez.
    if (res.status === 401 && (await refreshAdminSession())) res = await send();
  } catch {
    throw new Error("Sin conexión. La foto no se subió.");
  }
  const data = (await res.json().catch(() => null)) as { url?: string; error?: string } | null;
  if (!res.ok || !data?.url) {
    if (res.status === 403) throw new Error("Tu usuario no tiene permiso para subir fotos.");
    if (res.status === 401) throw new Error("Tu sesión venció. Vuelve a entrar para subir la foto.");
    throw new Error(data?.error || "No se pudo subir la foto.");
  }
  return data.url;
}
