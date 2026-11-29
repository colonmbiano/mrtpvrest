'use client';

// Pedidos recientes del cliente, persistidos en el dispositivo (localStorage),
// con clave por slug de tienda. Resuelve un bug real: tras confirmar un pedido,
// el folio (orderNumber) y el código de entrega (deliveryPin) solo vivían en el
// estado de React de StoreCheckout/PaymentReturn, así que al recargar o reabrir
// la tienda desaparecían — y para un invitado (sin cuenta) no había forma de
// recuperarlos, porque el backend NO re-expone el deliveryPin en ningún endpoint
// público (GET /orders/:id no lo incluye; by-number solo devuelve estado).
//
// Guardamos lo mínimo para volver a mostrarle al cliente su código y re-pollear
// el estado por número: nada sensible más allá del PIN que el propio cliente ya
// vio en pantalla, y con TTL corto porque un código de entrega caduca con el día.

export type RecentOrder = {
  orderId: string;
  orderNumber: string;
  deliveryPin?: string | null;
  // Token de seguimiento del checkout del marketplace (MarketplaceTrackingModal).
  trackingToken?: string | null;
  // Último estado conocido; el banner lo refresca por número al montarse.
  status?: string | null;
  fulfillment?: string | null;
  createdAt: number;
};

const keyFor = (slug: string) => `mrtpv:recent-orders:${slug}`;

// Un código de entrega sirve el día del pedido; 48h cubre husos/retrasos sin
// dejar folios viejos acumulándose en el dispositivo.
const TTL_MS = 48 * 60 * 60 * 1000;
const MAX_ORDERS = 5;

function readRaw(slug: string): RecentOrder[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(keyFor(slug));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (o): o is RecentOrder =>
        !!o && typeof o.orderId === 'string' && typeof o.orderNumber === 'string' && typeof o.createdAt === 'number',
    );
  } catch {
    return [];
  }
}

/** Pedidos recientes vigentes (dentro del TTL), más nuevo primero. */
export function getRecentOrders(slug: string): RecentOrder[] {
  const now = Date.now();
  return readRaw(slug)
    .filter((o) => now - o.createdAt < TTL_MS)
    .sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Guarda (o actualiza) un pedido confirmado. Dedupe por orderNumber: un
 * reintento/actualización del mismo folio no crea duplicados. Cap a MAX_ORDERS.
 */
export function saveRecentOrder(slug: string, order: Omit<RecentOrder, 'createdAt'> & { createdAt?: number }): void {
  if (typeof window === 'undefined') return;
  if (!order?.orderId || !order?.orderNumber) return;
  try {
    const now = Date.now();
    const existing = getRecentOrders(slug);
    const prev = existing.find((o) => o.orderNumber === order.orderNumber);
    const merged: RecentOrder = {
      orderId: order.orderId,
      orderNumber: order.orderNumber,
      // No pisamos un PIN/token ya guardado con un valor vacío (p. ej. el poll de
      // estado no trae el PIN): conservamos lo que el cliente ya vio.
      deliveryPin: order.deliveryPin ?? prev?.deliveryPin ?? null,
      trackingToken: order.trackingToken ?? prev?.trackingToken ?? null,
      status: order.status ?? prev?.status ?? null,
      fulfillment: order.fulfillment ?? prev?.fulfillment ?? null,
      createdAt: prev?.createdAt ?? order.createdAt ?? now,
    };
    const next = [merged, ...existing.filter((o) => o.orderNumber !== order.orderNumber)].slice(0, MAX_ORDERS);
    window.localStorage.setItem(keyFor(slug), JSON.stringify(next));
  } catch {
    /* localStorage lleno o bloqueado: no es crítico, el pedido ya se creó. */
  }
}

/** Actualiza solo el estado de un folio ya guardado (sin crear uno nuevo). */
export function updateRecentOrderStatus(slug: string, orderNumber: string, status: string): void {
  if (typeof window === 'undefined') return;
  try {
    const existing = getRecentOrders(slug);
    if (!existing.some((o) => o.orderNumber === orderNumber)) return;
    const next = existing.map((o) => (o.orderNumber === orderNumber ? { ...o, status } : o));
    window.localStorage.setItem(keyFor(slug), JSON.stringify(next));
  } catch {
    /* no crítico */
  }
}

/** El cliente descartó el pedido del banner (p. ej. ya lo recibió). */
export function dismissRecentOrder(slug: string, orderNumber: string): void {
  if (typeof window === 'undefined') return;
  try {
    const next = getRecentOrders(slug).filter((o) => o.orderNumber !== orderNumber);
    window.localStorage.setItem(keyFor(slug), JSON.stringify(next));
  } catch {
    /* no crítico */
  }
}
