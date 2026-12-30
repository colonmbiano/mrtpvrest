import { useCallback, useEffect, useState } from "react";
import api from "@/lib/api";
import { payMethodLabel } from "./account";

/** Domicilio que el repartidor ya entregó y que la caja todavía no recibe. */
export interface DeliveredOrder {
  id: string;
  orderNumber: string;
  customerName: string;
  total: number;
  driver: string;
  /** Lo trae el repartidor; lo demás (transferencia) solo se confirma. */
  isCash: boolean;
  methodLabel: string;
  deliveredAt: string;
}

const HOUR = 3_600_000;
// El servicio cruza la medianoche: antes de las 6 am, "hoy" sigue siendo ayer.
const businessDay = (ms: number) =>
  new Date(ms - 6 * HOUR).toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });

/** Respuesta de /driver-cash/pending-collection → solo las entregas de hoy, la más vieja primero. */
export function deliveredToday(rows: unknown, now: number): DeliveredOrder[] {
  const today = businessDay(now);
  return (Array.isArray(rows) ? rows : [])
    .filter((o: any) => Number.isFinite(Date.parse(o?.updatedAt)) && businessDay(Date.parse(o.updatedAt)) === today)
    .map((o: any) => ({
      id: String(o.id),
      orderNumber: o.orderNumber || String(o.id).slice(-6).toUpperCase(),
      customerName: o.customerName || "Público general",
      total: Number(o.total ?? 0),
      driver: o.driverName || "Sin repartidor",
      isCash: o.paymentMethod !== "TRANSFER",
      methodLabel: o.paymentMethod === "TRANSFER" ? payMethodLabel("TRANSFER") : payMethodLabel("CASH"),
      deliveredAt: o.updatedAt,
    }))
    .sort((a, b) => Date.parse(a.deliveredAt) - Date.parse(b.deliveredAt));
}

/**
 * Entregas de hoy sin cobrar. `orders` es null mientras no se sabe o si este
 * empleado no puede recibir dinero de repartidores (el servidor responde 403).
 * Se vuelve a pedir cada vez que cambia `refreshKey`.
 */
export function useDeliveredUnpaid(enabled: boolean, refreshKey: unknown) {
  const [orders, setOrders] = useState<DeliveredOrder[] | null>(null);

  const reload = useCallback(async () => {
    try {
      const { data } = await api.get("/api/driver-cash/pending-collection");
      setOrders(deliveredToday(data, Date.now()));
    } catch (err: any) {
      // Sin red se conserva lo último que se supo.
      if (err?.response?.status === 403) setOrders(null);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) reload(); });
    return () => { cancelled = true; };
  }, [enabled, refreshKey, reload]);

  /** Confirma que la caja ya tiene el dinero. Lanza con el texto del servidor si no se pudo. */
  const collect = useCallback(async (order: DeliveredOrder) => {
    try {
      await api.put(`/api/orders/${order.id}/confirm-cash`, { paymentMethod: order.isCash ? "CASH" : "TRANSFER" });
    } catch (err: any) {
      throw new Error(err?.response?.data?.error || "Sin conexión con el servidor");
    }
    setOrders((cur) => cur?.filter((o) => o.id !== order.id) ?? cur);
  }, []);

  return { orders: enabled ? orders : null, reload, collect };
}
