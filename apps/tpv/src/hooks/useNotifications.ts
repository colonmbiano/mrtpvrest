/**
 * useNotifications.ts
 * Escucha eventos Socket.io del backend y genera notificaciones en tiempo real.
 * Eventos: order:new, new:order (kiosk), order:updated, order:payment:confirmed,
 * order:table-pending (pedido de mesa por QR que espera confirmación),
 * order:web-round (pedido QR sumado como ronda a la cuenta de su mesa)
 */
"use client";
import { money } from "@/lib/format";
import { useEffect, useRef, useCallback, useState } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { io, Socket } from "socket.io-client";
import { toast } from "sonner";
import { getApiUrl } from "@/lib/config";
import { getTenantIds } from "@/lib/tenant";
import { getToken } from "@/lib/token-vault";
import {
  playNotificationSound,
  primeNotificationSound,
  notificationSoundEnabled,
  enableNotificationSound,
} from "@/lib/notificationSound";
import {
  ensureNotifPermission,
  fireLocalNotification,
} from "@/lib/localNotifications";

import { marketplacePendingSummary } from "@/lib/webOrders";

// Etiqueta legible del método de pago para el cuerpo de la notificación.
const PAY_LABEL: Record<string, string> = {
  CASH: "Efectivo",
  CARD: "Tarjeta",
  CARD_PRESENT: "Tarjeta",
  TRANSFER: "Transferencia",
  SPEI: "Transferencia",
  ONLINE: "En línea",
};

// ─── Tipos ───────────────────────────────────────────────────────────────────

export type NotifType =
  | "order_new"        // Nuevo pedido online (tienda)
  | "order_kiosk"      // Pedido de kiosko
  | "order_ready"      // Orden lista en cocina
  | "order_delivered"  // Entrega confirmada por repartidor
  | "order_paid"       // Pago confirmado
  | "order_updated"    // Cambio de estado genérico
  | "table_pending"    // Pedido de mesa por QR que la caja debe confirmar
  | "waiter_call";     // Un mesero llama a la caja desde una mesa

export interface Notification {
  id: string;
  type: NotifType;
  title: string;
  body: string;
  orderNumber?: string;
  total?: number;
  /** Epoch ms. Número (no Date) para que sobreviva a la serialización del
   *  persist de zustand sin romperse al rehidratar. */
  createdAt: number;
  read: boolean;
}

// ─── Store Zustand ────────────────────────────────────────────────────────────

interface NotifState {
  notifications: Notification[];
  unreadCount: number;
  addNotification: (n: Omit<Notification, "id" | "createdAt" | "read">) => void;
  markAllRead: () => void;
  markRead: (id: string) => void;
  clear: () => void;
}

// Persistido en localStorage para que las notificaciones (y el contador sin
// leer) sobrevivan a recargas / reinicios de la terminal: un pedido web que
// entró mientras el TPV estaba cerrado no se pierde de la bandeja.
export const useNotifStore = create<NotifState>()(
  persist(
    (set, _get) => ({
      notifications: [],
      unreadCount: 0,

      addNotification: (n) => {
        const notif: Notification = {
          ...n,
          id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          createdAt: Date.now(),
          read: false,
        };
        set((s) => ({
          notifications: [notif, ...s.notifications].slice(0, 50), // máx 50
          unreadCount: s.unreadCount + 1,
        }));

        // Timbre de notificación vía Web Audio (ver notificationSound.ts). El
        // <audio src="/notification.mp3"> anterior daba 404 —el asset no existe
        // en apps/tpv/public— así que ningún pedido web sonaba.
        playNotificationSound();
      },

      markAllRead: () =>
        set((s) => ({
          notifications: s.notifications.map((n) => ({ ...n, read: true })),
          unreadCount: 0,
        })),

      markRead: (id) =>
        set((s) => ({
          notifications: s.notifications.map((n) =>
            n.id === id ? { ...n, read: true } : n
          ),
          unreadCount: Math.max(0, s.unreadCount - 1),
        })),

      clear: () => set({ notifications: [], unreadCount: 0 }),
    }),
    {
      name: "tpv-notifications",
      storage: createJSONStorage(() => localStorage),
      // No persistimos las funciones, solo los datos.
      partialize: (s) => ({
        notifications: s.notifications,
        unreadCount: s.unreadCount,
      }),
    },
  ),
);

// ─── Hook ─────────────────────────────────────────────────────────────────────

export function useNotifications(opts?: {
  onOrderNew?: (order: any) => void;
  /** Llegó un pedido de mesa por QR por confirmar (p.ej. refrescar la lista). */
  onTablePending?: (data: any) => void;
  /** Un pedido QR se sumó como ronda a la cuenta de su mesa (imprimir la comanda). */
  onWebRound?: (data: any) => void;
}) {
  const socketRef = useRef<Socket | null>(null);
  const { addNotification } = useNotifStore();

  // Los callbacks se guardan en refs que se refrescan tras cada render (vía
  // effect — escribirlo durante el render viola react-hooks), así los handlers
  // permanecen estables (no re-suscriben el socket) pero siempre invocan la
  // última versión del consumidor (p.ej. la auto-impresión del POS).
  const onOrderNewRef = useRef(opts?.onOrderNew);
  const onTablePendingRef = useRef(opts?.onTablePending);
  const onWebRoundRef = useRef(opts?.onWebRound);
  useEffect(() => {
    onOrderNewRef.current = opts?.onOrderNew;
    onTablePendingRef.current = opts?.onTablePending;
    onWebRoundRef.current = opts?.onWebRound;
  });

  const handleOrderNew = useCallback((order: any) => {
    const isOnline =
      order.source === "STORE" ||
      order.source === "ONLINE" ||
      !order.source; // pedidos de la tienda online

    // Marketplace: llega por aceptar (en efectivo al crearse; en línea ya pagado).
    const fromMarketplace = String(order.source || "").toUpperCase() === "MARKETPLACE";

    addNotification({
      type: "order_new",
      title: fromMarketplace ? "Pedido del marketplace por aceptar" : isOnline ? "Pedido en línea recibido" : "Nuevo pedido",
      body: `${order.orderNumber || `#${String(order.id).slice(-6).toUpperCase()}`} · ${
        order.customerName || "Cliente"
      } · ${money(order.total ?? 0)}`,
      orderNumber: order.orderNumber,
      total: Number(order.total ?? 0),
    });

    // Hook para consumidores que necesitan reaccionar al pedido entrante
    // (auto-impresión de comanda en la caja). No debe romper la notificación.
    try { onOrderNewRef.current?.(order); } catch { /* noop */ }
  }, [addNotification]);

  const handleOrderKiosk = useCallback((data: any) => {
    addNotification({
      type: "order_kiosk",
      title: "🖥️ Pedido de kiosko",
      body: `Orden ${data.orderId || ""} · Requiere confirmación`,
      orderNumber: data.orderId,
    });
  }, [addNotification]);

  const handleOrderUpdated = useCallback((order: any) => {
    if (order.status === "DELIVERED") {
      addNotification({
        type: "order_delivered",
        title: "✅ Entrega confirmada",
        body: `${order.orderNumber || ""} · ${order.customerName || "Cliente"} ha recibido su pedido`,
        orderNumber: order.orderNumber,
        total: Number(order.total ?? 0),
      });
    } else if (order.status === "READY") {
      addNotification({
        type: "order_ready",
        title: "🍳 Orden lista en cocina",
        body: `${order.orderNumber || ""} · Lista para entregar`,
        orderNumber: order.orderNumber,
      });
    }
    // otros estados no generan notificación (demasiado ruido)
  }, [addNotification]);

  const handleOrderPaid = useCallback((data: any) => {
    const folio =
      data.orderNumber ||
      (data.orderId ? `#${String(data.orderId).slice(-6).toUpperCase()}` : "");
    const monto =
      typeof data.total === "number" ? ` · ${money(Number(data.total))}` : "";
    const metodo = data.paymentMethod
      ? ` · ${PAY_LABEL[data.paymentMethod] || data.paymentMethod}`
      : "";
    const body = `Pedido ${folio}${monto}${metodo}`.trim();

    addNotification({
      type: "order_paid",
      title: "💳 Pago confirmado",
      body,
      orderNumber: data.orderNumber || undefined,
      total: typeof data.total === "number" ? data.total : undefined,
    });

    // Push nativo en la bandeja de Android (tablet de caja): se ve aunque el
    // TPV esté minimizado. No-op en web (ahí basta el aviso in-app + sonido).
    fireLocalNotification("💳 Pago confirmado", body);
  }, [addNotification]);

  // 🔔 Un mesero llama a la caja desde una mesa. Además de la bandeja+sonido
  // (addNotification), mostramos un toast prominente y persistente: el cajero
  // suele estar cobrando y no mirando la campana, así que la llamada debe
  // saltar a la vista hasta que la descarte.
  const handleWaiterCall = useCallback((data: any) => {
    const mesa = data?.tableName || "una mesa";
    const zona = data?.zoneName ? ` · ${data.zoneName}` : "";
    const quien = data?.waiterName ? ` (${data.waiterName})` : "";
    const body = `${mesa}${zona}${quien}`.trim();

    addNotification({
      type: "waiter_call",
      title: "🔔 Mesa te llama",
      body,
    });

    toast("🔔 Mesa te llama", {
      description: body,
      duration: 10_000,
    });

    // Bandeja nativa de Android para la tablet de caja minimizada.
    fireLocalNotification("🔔 Mesa te llama", body);
  }, [addNotification]);

  // Pedido de mesa hecho por QR desde internet a una mesa libre: no entra a
  // cocina hasta que la caja confirme que hay gente sentada. Toast persistente
  // como la llamada de mesero: si nadie lo ve, el cliente se queda esperando.
  const handleTablePending = useCallback((data: any) => {
    const folio = data?.orderNumber || (data?.id ? `#${String(data.id).slice(-6).toUpperCase()}` : "");
    const mesa = data?.tableNumber != null ? `Mesa ${data.tableNumber}` : "Una mesa";
    const body = `${mesa} · Pedido ${folio} · revisa que haya clientes y acéptalo en Pedidos web`.trim();

    addNotification({
      type: "table_pending",
      title: "🪑 Mesa por confirmar",
      body,
      orderNumber: data?.orderNumber,
      total: typeof data?.total === "number" ? data.total : undefined,
    });

    toast("🪑 Mesa por confirmar", {
      description: body,
      duration: 15_000,
    });

    fireLocalNotification("🪑 Mesa por confirmar", body);

    try { onTablePendingRef.current?.(data); } catch { /* noop */ }
  }, [addNotification]);

  // Pedido QR de una mesa con cuenta abierta: entra como ronda de esa cuenta
  // (no como pedido aparte). Nadie la capturó en un TPV, así que la caja
  // imprime su comanda igual que la de un pedido web (onWebRound).
  const handleWebRound = useCallback((data: any) => {
    const folio = data?.orderNumber || (data?.id ? `#${String(data.id).slice(-6).toUpperCase()}` : "");
    const mesa = data?.tableName || (data?.tableNumber != null ? `Mesa ${data.tableNumber}` : "Una mesa");
    const quien = data?.customerName ? ` · ${data.customerName}` : "";

    addNotification({
      type: "order_new",
      title: "🍽️ Ronda por QR",
      body: `${mesa} · cuenta ${folio}${quien} · ${money(Number(data?.total ?? 0))}`,
      orderNumber: data?.orderNumber,
      total: typeof data?.total === "number" ? data.total : undefined,
    });

    try { onWebRoundRef.current?.(data); } catch { /* noop */ }
  }, [addNotification]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    // Desbloquea el audio en el primer gesto del cajero para sortear la
    // política de autoplay; sin esto el primer pedido web no sonaría.
    primeNotificationSound();

    // Pide (una vez) permiso de notificaciones nativas para el push de pago
    // confirmado en la bandeja de Android. No-op en web.
    ensureNotifPermission().catch(() => {});

    const { restaurantId, locationId } = getTenantIds();
    if (!restaurantId) return;

    const baseUrl = getApiUrl();

    // El backend solo une el socket a los rooms de notificaciones
    // (`restaurant:…:admins`) si el handshake trae un token JWT válido cuyo
    // restaurantId coincide con el de la query —ver el guard `canJoinRestaurant`
    // en apps/backend/src/index.js—. Sin token, `socket.data.user` queda null,
    // el guard falla y la tablet NO se une a ningún room: no llega ni un pedido
    // web (`order:new`) ni una entrega del repartidor (`order:updated`). El
    // token del TPV (PIN de empleado o device) ya incluye restaurantId, así que
    // pasarlo en `auth` es todo lo que hace falta. Misma fuente que el
    // interceptor de api.ts (token-vault) para no divergir; getToken es async
    // (espera la hidratación del vault), por eso el setup va en una IIFE y el
    // cleanup chequea `cancelled`.
    let cancelled = false;

    void (async () => {
      const token = await getToken();
      if (cancelled) return;

      const socket = io(baseUrl, {
        query: { restaurantId },
        auth: { token },
        transports: ["websocket", "polling"],
        reconnectionAttempts: 5,
        reconnectionDelay: 2000,
      });

      socketRef.current = socket;

      socket.on("connect", () => {
        // Unirse al room de admins de esta sucursal
        socket.emit("join:admin");
        if (locationId) {
          socket.emit("join:location:admin", locationId);
        }
      });

      socket.on("order:new",               handleOrderNew);
      socket.on("new:order",               handleOrderKiosk);
      socket.on("order:updated",           handleOrderUpdated);
      socket.on("order:paid",              handleOrderPaid);
      socket.on("order:payment:confirmed", handleOrderPaid);
      socket.on("waiter:call",             handleWaiterCall);
      socket.on("order:table-pending",     handleTablePending);
      socket.on("order:web-round",         handleWebRound);
    })();

    return () => {
      cancelled = true;
      const socket = socketRef.current;
      if (!socket) return;
      socket.off("order:new",               handleOrderNew);
      socket.off("new:order",               handleOrderKiosk);
      socket.off("order:updated",           handleOrderUpdated);
      socket.off("order:paid",              handleOrderPaid);
      socket.off("order:payment:confirmed", handleOrderPaid);
      socket.off("waiter:call",             handleWaiterCall);
      socket.off("order:table-pending",     handleTablePending);
      socket.off("order:web-round",         handleWebRound);
      socket.disconnect();
      socketRef.current = null;
    };
  }, [handleOrderNew, handleOrderKiosk, handleOrderUpdated, handleOrderPaid, handleWaiterCall, handleTablePending, handleWebRound]);
}


// El panel permanece montado aunque esté cerrado. El recordatorio sigue activo
// hasta que el servidor deja de devolver pedidos por aceptar.
export function useMarketplacePendingAlerts(orders: Parameters<typeof marketplacePendingSummary>[0]) {
  const [now, setNow] = useState(Date.now);
  const [soundReady, setSoundReady] = useState(false);
  const summary = marketplacePendingSummary(orders, now);
  const hasPending = summary.count > 0;

  useEffect(() => {
    if (!hasPending) return;
    primeNotificationSound();
    const remind = () => {
      playNotificationSound();
      setSoundReady(notificationSoundEnabled());
    };
    remind();
    const alarm = window.setInterval(remind, 30_000);
    const clock = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      window.clearInterval(alarm);
      window.clearInterval(clock);
    };
  }, [hasPending]);

  const activateSound = useCallback(async () => {
    const enabled = await enableNotificationSound();
    setSoundReady(enabled);
    if (enabled) playNotificationSound();
  }, []);

  return { now, overdue: summary.overdue, needsSound: hasPending && !soundReady, activateSound };
}
