// Cola de ventas pendientes de enviar al backend.
//
// Una venta cobrada sin conexión se guarda en disco con su llave de idempotencia
// y se reintenta hasta que el backend la acepta. Lo que hace segura la reentrega
// es `clientSaleId`: el backend dedupea por (restaurantId, clientSaleId), así que
// reintentar N veces cobra UNA vez.

import * as Retail from "./retail";
import type { ApiError } from "./api";
import { getTenant } from "./tenant";

const KEY = "moda-pos-outbox";

export interface PendingSale {
  clientSaleId: string;
  payload: Parameters<typeof Retail.createSale>[0];
  total: number;
  createdAt: number;
  attempts: number;
  /** Tienda donde se cobró. Las filas de versiones viejas no lo traen. */
  restaurantId?: string | null;
  locationId?: string | null;
  cashier?: string;
  /** Artículos legibles, para que un encargado sepa qué está revisando. */
  items?: { name: string; qty: number; unit?: string; amount: number }[];
  lastError?: string;
  lastStatus?: number;
  /** El servidor la rechazó (existencia, precio, permiso). No se reintenta sola:
   *  un encargado decide en el panel de ventas por enviar. */
  rejected?: boolean;
  /** Registrar como se cobró: su producto se unió a otro con distinto precio. */
  force?: boolean;
}

function read(): PendingSale[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const arr = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function write(list: PendingSale[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

/** ¿Se cobró en la sucursal a la que está ligada la caja ahora? */
export function isHere(s: PendingSale): boolean {
  const t = getTenant();
  return (!s.restaurantId || s.restaurantId === t.restaurantId) && (!s.locationId || s.locationId === t.locationId);
}

export const loadOutbox = read;
export const replaceOutbox = write;
export const pendingCount = () => read().filter((s) => !s.rejected).length;
export const rejectedCount = () => read().filter((s) => s.rejected).length;

/**
 * Guarda una venta ya cobrada. Devuelve false si el dispositivo no pudo
 * escribirla: quien llama NO debe dar la venta por hecha.
 */
export function enqueue(sale: Omit<PendingSale, "attempts" | "restaurantId" | "locationId">): boolean {
  const list = read();
  if (list.some((s) => s.clientSaleId === sale.clientSaleId)) return true;
  const { restaurantId, locationId } = getTenant();
  list.push({ ...sale, restaurantId, locationId, attempts: 0 });
  return write(list);
}

export function remove(clientSaleId: string): void {
  write(read().filter((s) => s.clientSaleId !== clientSaleId));
}

function patch(clientSaleId: string, change: Partial<PendingSale>): void {
  const list = read();
  const row = list.find((s) => s.clientSaleId === clientSaleId);
  if (!row) return;
  Object.assign(row, change);
  write(list);
}

/** ¿El fallo pasa solo (red, servidor, sesión vencida) o necesita a alguien? */
export function isTransient(e: unknown): boolean {
  const status = (e as ApiError)?.status;
  return status === undefined || status === 0 || status >= 500 || [401, 408, 429].includes(status);
}

/** Un 403 depende de QUIÉN está en la caja: al entrar otra persona se reintenta. */
export function retryForbidden(): void {
  write(read().map((s) => (s.rejected && s.lastStatus === 403 ? { ...s, rejected: false } : s)));
}

const send = (s: PendingSale, extra: { force?: boolean; overrideToken?: string } = {}) =>
  Retail.createSale(
    { ...s.payload, clientSaleId: s.clientSaleId, soldAt: new Date(s.createdAt).toISOString(), forceOffline: extra.force },
    extra.overrideToken,
  );

/** Envía una venta guardada. "down" = sin conexión: no vale la pena seguir. */
export async function sendPending(sale: PendingSale): Promise<"sent" | "down" | "rejected" | "failed"> {
  try {
    await send(sale, { force: sale.force });
    remove(sale.clientSaleId);
    return "sent";
  } catch (e) {
    const transient = isTransient(e);
    const status = (e as ApiError)?.status;
    patch(sale.clientSaleId, { attempts: sale.attempts + 1, lastError: e instanceof Error ? e.message : String(e), lastStatus: status, rejected: !transient });
    return !transient ? "rejected" : status === 500 ? "failed" : "down";
  }
}

/** Un encargado la registra tal como se cobró, aunque ya no cuadre. */
export async function forceSale(clientSaleId: string, overrideToken?: string): Promise<void> {
  const sale = read().find((s) => s.clientSaleId === clientSaleId);
  if (!sale) return;
  try {
    await send(sale, { force: true, overrideToken });
    remove(clientSaleId);
  } catch (e) {
    patch(clientSaleId, { lastError: e instanceof Error ? e.message : String(e), lastStatus: (e as ApiError)?.status });
    throw e;
  }
}

/** Vuelve a poner en la fila una rechazada: ya se corrigió existencia o precio. */
export const requeue = (clientSaleId: string): void => patch(clientSaleId, { rejected: false });
