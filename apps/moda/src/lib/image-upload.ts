// Fotos de producto desde el celular.
//
// El backend (POST /api/upload/image → Cloudinary) acepta JPEG/PNG/WebP de hasta
// 5 MB. Una foto de iPhone pesa 3–8 MB y a veces llega en HEIC, así que aquí se
// reduce a 1200 px por lado y se re-codifica a JPEG antes de subirla: entra en
// el límite, sube rápido con datos móviles y el formato siempre es aceptado.

import { getApiUrl } from "./config";
import { ADMIN_KEYS, getAdminToken } from "./admin-auth";
import { refreshAdminSession } from "./admin-api";
import { getTenant } from "./tenant";
import { getToken } from "./token-vault";
import { logoBounds } from "./logo";

/** Con qué sesión se sube: la del dueño (/admin) o la del empleado en la caja (PIN). */
export type UploadAuth = "admin" | "caja";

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

/**
 * Deja listo un logo: le quita el margen vacío, conserva la proporción y pone un
 * fondo que contraste si venía transparente (un logo blanco sobre blanco no se ve).
 */
export async function prepareLogo(file: File): Promise<Blob> {
  let src;
  try {
    src = await decode(file);
  } catch {
    throw new Error("No se pudo abrir esa imagen. Prueba con un JPG o PNG.");
  }
  try {
    const scale = Math.min(1, 1000 / Math.max(src.width, src.height));
    const w = Math.max(1, Math.round(src.width * scale));
    const h = Math.max(1, Math.round(src.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("No se pudo procesar el logo.");
    src.draw(ctx, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    const { box, background } = logoBounds(px, w, h);
    const pad = Math.round(Math.max(box.w, box.h) * 0.06);
    const out = document.createElement("canvas");
    out.width = box.w + pad * 2;
    out.height = box.h + pad * 2;
    const o = out.getContext("2d");
    if (!o) throw new Error("No se pudo procesar el logo.");
    o.fillStyle = background;
    o.fillRect(0, 0, out.width, out.height);
    o.drawImage(canvas, box.x, box.y, box.w, box.h, pad, pad, box.w, box.h);
    const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/jpeg", 0.92));
    if (!blob) throw new Error("No se pudo procesar el logo.");
    return blob;
  } finally {
    src.close();
  }
}

// fetch con la sesión del dueño; si el token venció a mitad del alta se renueva
// y se reintenta una vez.
async function adminFetch(path: string, makeBody: () => BodyInit, auth: UploadAuth = "admin"): Promise<Response> {
  const send = () => {
    const headers: Record<string, string> = {};
    if (auth === "caja") {
      const token = getToken();
      const { restaurantId, locationId } = getTenant();
      if (token) headers["Authorization"] = `Bearer ${token}`;
      if (restaurantId) headers["x-restaurant-id"] = restaurantId;
      if (locationId) headers["x-location-id"] = locationId;
    } else {
      const token = getAdminToken();
      if (token) headers["Authorization"] = `Bearer ${token}`;
      const restaurantId = typeof window !== "undefined" ? localStorage.getItem(ADMIN_KEYS.restaurantId) : null;
      if (restaurantId) headers["x-restaurant-id"] = restaurantId;
    }
    // Con mala señal la subida se queda colgada para siempre: se corta y se reintenta.
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    return fetch(`${getApiUrl()}${path}`, { method: "POST", headers, body: makeBody(), signal: ctrl.signal }).finally(() => clearTimeout(timer));
  };
  let res = await send();
  if (res.status === 401 && auth === "admin" && (await refreshAdminSession())) res = await send();
  return res;
}

const failed = (message: string, status: number) => Object.assign(new Error(message), { status });

/** Sube una foto ya reducida. Devuelve la URL https pública. */
/** `mode` "hero" conserva la proporción; sin él, el servidor recorta a cuadro. */
export async function uploadImageBlob(blob: Blob, auth: UploadAuth = "admin", mode?: "hero"): Promise<string> {
  let res: Response;
  try {
    res = await adminFetch(`/api/upload/image${mode ? `?mode=${mode}` : ""}`, () => {
      const body = new FormData();
      body.append("image", blob, "producto.jpg");
      return body;
    }, auth);
  } catch {
    throw failed("Sin conexión. La foto no se subió.", 0);
  }
  const data = (await res.json().catch(() => null)) as { url?: string; error?: string } | null;
  if (!res.ok || !data?.url) {
    if (res.status === 403) throw failed("Tu usuario no tiene permiso para subir fotos.", 403);
    if (res.status === 401) throw failed("Tu sesión venció. Vuelve a entrar para subir la foto.", 401);
    throw failed(data?.error || "No se pudo subir la foto.", res.ok ? 500 : res.status);
  }
  return data.url;
}

export interface ProductSuggestion { name: string; category: string; brand: string }

/**
 * Pide a la IA nombre, categoría y marca a partir de la foto. Es una ayuda
 * opcional: cualquier fallo (sin IA configurada, sin red, foto rara) devuelve
 * null y el alta sigue como si nada.
 */
export async function suggestProductFromBlob(blob: Blob, opts: { giro: string; categories: string[]; auth?: UploadAuth }): Promise<ProductSuggestion | null> {
  try {
    const res = await adminFetch("/api/ai/suggest-product", () => {
      const body = new FormData();
      body.append("image", blob, "producto.jpg");
      body.append("giro", opts.giro);
      body.append("categories", JSON.stringify(opts.categories.slice(0, 40)));
      return body;
    }, opts.auth);
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<ProductSuggestion>;
    const out = { name: String(data.name || "").trim(), category: String(data.category || "").trim(), brand: String(data.brand || "").trim() };
    return out.name || out.category ? out : null;
  } catch {
    return null;
  }
}

/** Comprime y sube la foto con la sesión del dueño. Devuelve la URL https pública. */
export async function uploadProductImage(file: File): Promise<string> {
  return uploadImageBlob(await compressImage(file));
}
