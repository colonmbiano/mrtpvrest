import { Armchair, Bike, ShoppingBag } from "lucide-react";
import { ORDER_TYPE_SHORT, type OrderTypeId } from "@/lib/orderTypes";

export interface AccountItem {
  id?: string;
  name: string;
  quantity: number;
  subtotal: number;
  notes?: string | null;
}

/** Cuenta de la pantalla de inicio: abierta (para retomarla) o ya cobrada. */
export interface OpenAccount {
  id: string;
  orderNumber: string;
  /** Nombre del cliente o etiqueta del ticket. */
  customerName: string;
  rawType: OrderTypeId;
  tableName: string | null;
  phone: string | null;
  numberOfGuests: number | null;
  itemsCount: number;
  items?: AccountItem[];
  total: number;
  status: string;
  /** Alta del pedido; en las cobradas, la hora del cobro. */
  createdAt?: string;
  driver?: string | null;
  /** Empleado que tomó el pedido. Null en pedidos en línea. */
  takenBy?: string | null;
  /** Vino de la tienda en línea, WhatsApp o el marketplace. */
  isWeb?: boolean;
  /** Solo cobradas: método de pago tal como lo guarda el servidor. */
  paymentMethod?: string | null;
  /** Marketplace: por qué no se cobra en caja ("Por aceptar", "Pagado en línea"…). */
  chargeBlocked?: string | null;
  /** Marketplace: sus productos no se editan, solo se consultan. */
  itemsLocked?: boolean;
}

/** Icono y color de cada tipo de pedido, iguales en las tarjetas y en la lista. */
export const ORDER_TYPES: { id: OrderTypeId; label: string; icon: typeof Bike; color: string; key: string }[] = [
  { id: "DINE_IN", label: ORDER_TYPE_SHORT.DINE_IN, icon: Armchair, color: "var(--warning)", key: "1" },
  { id: "TAKEOUT", label: ORDER_TYPE_SHORT.TAKEOUT, icon: ShoppingBag, color: "var(--info)", key: "2" },
  { id: "DELIVERY", label: ORDER_TYPE_SHORT.DELIVERY, icon: Bike, color: "#E8590C", key: "3" },
];
export const orderTypeOf = (type: string) => ORDER_TYPES.find((t) => t.id === type) ?? ORDER_TYPES[1]!;

export const accountTitle = (a: OpenAccount) =>
  a.rawType === "DINE_IN" ? a.tableName || a.customerName : a.customerName;

const PAY_METHODS: Record<string, string> = {
  CASH: "Efectivo",
  CASH_ON_DELIVERY: "Efectivo",
  CARD: "Tarjeta",
  CARD_PRESENT: "Tarjeta",
  TRANSFER: "Transferencia",
  SPEI: "Transferencia",
  OXXO: "OXXO",
  ONLINE: "En línea",
  MIXED: "Mixto",
  COURTESY: "Cortesía",
  EMPLOYEE_ACCOUNT: "Cuenta de empleado",
};
export const payMethodLabel = (method?: string | null) => (method ? PAY_METHODS[method.toUpperCase()] ?? method : "Pagado");

export function mapOrderItems(raw: any): AccountItem[] {
  return (Array.isArray(raw) ? raw : []).map((it: any) => {
    const quantity = Number(it.quantity ?? 1);
    return {
      id: it.id ? String(it.id) : undefined,
      name: it.name || it.menuItem?.name || "Producto",
      quantity,
      subtotal: Number(it.subtotal ?? quantity * Number(it.unitPrice ?? it.price ?? 0)),
      notes: it.notes || null,
    };
  });
}

/** Orden cobrada del servidor (búsqueda histórica) → renglón de la lista. */
export function paidOrderToAccount(o: any): OpenAccount {
  const items = mapOrderItems(o.items);
  return {
    id: String(o.id),
    orderNumber: o.orderNumber || String(o.id).slice(-6).toUpperCase(),
    customerName: o.ticketName || o.customerName || o.user?.name || "Público general",
    rawType: orderTypeOf(o.orderType).id,
    tableName: o.table?.name || (o.tableNumber != null ? String(o.tableNumber) : null),
    phone: o.customerPhone || o.user?.phone || null,
    numberOfGuests: o.numberOfGuests ?? null,
    itemsCount: items.length,
    items: items.length ? items : undefined,
    total: Number(o.total ?? 0),
    status: "PAID",
    createdAt: o.paidAt || o.createdAt || undefined,
    driver: o.deliveryDriverName || null,
    takenBy: o.createdByName || null,
    paymentMethod: o.paymentMethod || null,
  };
}
