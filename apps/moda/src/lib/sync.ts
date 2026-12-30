// Envía al servidor lo que se hizo sin conexión: productos y ventas en el orden en
// que pasaron, y al final las fotos.

import type { ApiError } from "./api";
import { uploadImageBlob } from "./image-upload";
import { timeline } from "./offline-products";
import * as Outbox from "./outbox";
import { readPhoto } from "./photo-store";
import * as Products from "./product-queue";
import * as Retail from "./retail";

export interface SyncResult { sales: number; products: number; photosLost: string[] }

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
const statusOf = (e: unknown) => (e as ApiError)?.status;
/** Sin servidor o sin sesión: lo que sigue en la fila va a fallar igual. */
const isDown = (e: unknown) => Outbox.isTransient(e) && statusOf(e) !== 500;

// Una foto que el servidor no pudo guardar se espacia (1, 2, 4… hasta 30 min) para
// no gastar datos, pero nunca se tira sola.
const photoWait = new Map<string, number>();

/**
 * Un problema con un producto solo detiene SUS ventas, nunca las demás. Se corta
 * en el primer fallo de conexión.
 */
export async function syncAll({ canEdit }: { canEdit: boolean }): Promise<SyncResult> {
  const out: SyncResult = { sales: 0, products: 0, photosLost: [] };
  // Productos con algo atorado: lo que venga después de ellos espera su turno.
  const stuck = new Set<string>();

  for (const { op, sale } of timeline(Products.loadOps().filter((o) => !o.photoOnly), Outbox.loadOutbox())) {
    if (op) {
      const ready = canEdit && !op.rejected && Products.opIsHere(op) && !stuck.has(op.skuId)
        && Products.loadOps().some((o) => o.key === op.key); // lo pudieron editar mientras se enviaba lo anterior
      if (!ready) { stuck.add(op.skuId); continue; }
      try {
        const item = await Retail.sendProduct(op);
        await Retail.absorb(item);
        const still = Products.loadOps().find((o) => o.key === op.key);
        if (!still) stuck.add(op.skuId); // se editó durante el envío: la versión nueva sale en la próxima vuelta
        else if (op.photoId) Products.patchOp(op.key, { photoOnly: true, base: item, input: { ...op.input, qty: undefined }, attempts: 0, lastError: undefined });
        else Products.dropOp(op.key);
        out.products++;
      } catch (e) {
        const forbidden = statusOf(e) === 403;
        const existing = ((e as ApiError)?.data as { existing?: Retail.PendingProduct } | null)?.existing || null;
        Products.patchOp(op.key, { attempts: op.attempts + 1, lastError: forbidden ? Products.FORBIDDEN : why(e), rejected: !Outbox.isTransient(e), existing });
        if (isDown(e)) return out;
        stuck.add(op.skuId);
      }
      continue;
    }
    if (sale.rejected || !Outbox.isHere(sale)) continue;
    const ids = sale.payload.lines.map((l) => l.skuId);
    if (!ids.some((id) => stuck.has(id))) {
      const r = await Outbox.sendPending(sale);
      if (r === "sent") { out.sales++; continue; }
      if (r === "down") return out;
      if (r === "rejected") continue;
    }
    // Espera (o el servidor falló con ella): un cambio de precio posterior no se le adelanta.
    ids.forEach((id) => stuck.add(id));
  }

  if (canEdit) for (const op of Products.opsHere().filter((o) => o.photoOnly && o.photoId)) {
    if (op.attempts && Date.now() < (photoWait.get(op.key) || 0)) continue;
    try {
      const blob = await readPhoto(op.photoId!);
      if (!blob) throw Object.assign(new Error("La foto ya no está en este equipo"), { status: 400 });
      const url = await uploadImageBlob(blob, "caja");
      await Retail.sendPhoto(op.skuId, url);
      await Retail.absorbPhoto(op.skuId, url);
      Products.dropOp(op.key);
    } catch (e) {
      if (isDown(e)) return out;
      if (Outbox.isTransient(e)) { photoWait.set(op.key, Date.now() + Math.min(30, 2 ** op.attempts) * 60000); Products.patchOp(op.key, { attempts: op.attempts + 1, lastError: why(e) }); continue; }
      // El servidor no la quiere: el producto ya está, se vuelve a tomar desde el panel.
      Products.dropOp(op.key);
      out.photosLost.push(op.input.name);
    }
  }
  return out;
}
