"use client";
import React, { useEffect, useMemo, useState } from "react";
import {
  X,
  Receipt,
  Search,
  Bike,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  Circle,
  ListChecks,
  Merge,
  Loader2,
  Clock,
  Calendar,
  ChefHat,
  Zap,
  Pencil,
  Wallet,
  History,
  Banknote,
  CreditCard,
  ArrowLeftRight,
  Undo2,
  User,
} from "lucide-react";
import OrderPackagingPanel from "./OrderPackagingPanel";
import { hapticMedium } from "@/lib/haptics";
import { PAY_FILTERS, matchesPayFilter } from "@/lib/paid-order-filters";
import api from "@/lib/api";

export interface DrawerOrderItem {
  id?: string;
  name: string;
  quantity: number;
  price: number;
  subtotal: number;
  notes?: string | null;
}

export interface DrawerOrder {
  id: string;
  orderNumber: string;
  customerName: string;
  type: string; // MESA / LLEVAR / DOMICILIO
  status: string;
  total: number;
  time: string;
  /** ISO de creación (o de cobro en modo "Cobradas") para mostrar hora +
   *  fecha exactas en el tile. */
  createdAt?: string;
  /** En modo "Cobradas", fecha original del pedido cuando difiere de paidAt. */
  orderedAt?: string;
  itemsCount: number;
  items?: DrawerOrderItem[];
  driver?: string;
  needsDriver?: boolean;
  /** Nombre del empleado (cajero/mesero) que tomó el pedido. Undefined en
   *  pedidos ONLINE o previos a la atribución. */
  takenBy?: string;
  /** Solo modo "Cobradas": método de pago crudo para el chip del tile. */
  paymentMethod?: string | null;
  /** Marketplace: motivo por el que no se cobra en caja ("Por aceptar", "Pagado en línea"…). */
  chargeBlocked?: string | null;
  /** Marketplace: sus productos no se editan; "Editar" pasa a "Ver". */
  itemsLocked?: boolean;
}

export interface DriverOption {
  id: string;
  name: string;
  isAvailable?: boolean;
}

interface OrdersDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  orders: DrawerOrder[];
  /** Tap sobre el cuerpo del tile → modal de detalle (solo lectura). */
  onShowDetail: (order: DrawerOrder) => void;
  /** Botón primario "Cobrar" → flujo de pago. */
  onConfirmPayment: (order: DrawerOrder) => void;
  /** Botón secundario "Reimprimir" → ticket cuenta a impresora CASHIER. */
  onReprintOrder: (order: DrawerOrder) => void;
  /** Fase 6: oculta el botón Cobrar cuando el usuario es WAITER en
   *  modo préstamo. Conserva ver detalle y reimprimir. */
  hideMoney?: boolean;
  /** Habilita la selección múltiple para consolidar cuentas abiertas. */
  canMergeOrders?: boolean;
  /** El primer ticket es el destino; el resto se cierra tras mover sus items. */
  onMergeOrders?: (
    targetOrder: DrawerOrder,
    sourceOrders: DrawerOrder[],
  ) => Promise<void>;
  /** Habilita asignar repartidor a los tickets seleccionados. */
  canAssignDriver?: boolean;
  /** Repartidores activos para el selector de asignación. */
  drivers?: DriverOption[];
  /** Asigna el repartidor elegido a TODOS los tickets seleccionados. */
  onAssignDriver?: (
    orders: DrawerOrder[],
    driverId: string,
  ) => Promise<void>;
  /** Habilita enviar (reimprimir) la comanda a cocina de los tickets
   *  seleccionados, sin abrirlos. */
  canSendToKitchen?: boolean;
  /** Envia a cocina la comanda de TODOS los seleccionados. */
  onSendToKitchen?: (orders: DrawerOrder[]) => Promise<void>;
  /** Pestaña activa: "open" = tickets abiertos (default), "paid" = cobrados del
   *  último mes (solo lectura: ver detalle + reimprimir recibo). */
  mode?: "open" | "paid";
  /** Cambia de pestaña Abiertas/Cobradas. Si no se pasa, no se muestra el toggle. */
  onModeChange?: (mode: "open" | "paid") => void;
  /** Spinner en la lista mientras se refresca "Cobradas" y no hay cache aún. */
  paidLoading?: boolean;
  /** Solo modo "Cobradas": habilita corregir el método de pago de un ticket ya
   *  cobrado (caso típico: se cobró por transferencia pero entró en efectivo, o
   *  al revés). Requiere permiso reopen_table / rol privilegiado. */
  canCorrectPaymentMethod?: boolean;
  /** Aplica el nuevo método al pedido ya cobrado. El caller llama al backend
   *  (PUT /orders/:id/correct-payment-method) y refresca el cache de cobrados. */
  onCorrectPaymentMethod?: (order: DrawerOrder, method: string, reason: string) => Promise<void>;
  /** Solo modo "Cobradas": habilita REEMBOLSAR un ticket ya cobrado (total o
   *  parcial) cuando hubo un error de cobro. Mismo permiso que corregir el
   *  método (reopen_table / rol privilegiado). */
  canRefund?: boolean;
  /** Procesa el reembolso. El caller llama al backend
   *  (POST /orders/:id/refund) con el monto (opcional = total) y el motivo, y
   *  refresca el cache de cobrados. */
  onRefund?: (
    order: DrawerOrder,
    payload: { amount?: number; reason: string },
  ) => Promise<void>;
}

// Métodos a los que se puede corregir un cobro desde la pestaña "Cobradas".
// Coincide con CORRECTABLE_PAYMENT_METHODS del backend (sin OTHER en la UI).
const CORRECTION_METHODS: {
  key: string;
  label: string;
  icon: React.ComponentType<{ size?: number; className?: string; strokeWidth?: number }>;
}[] = [
  { key: "CASH", label: "Efectivo", icon: Banknote },
  { key: "TRANSFER", label: "Transfer.", icon: ArrowLeftRight },
  { key: "CARD", label: "Tarjeta", icon: CreditCard },
];

// Etiqueta legible del método de pago para el chip del tile en modo "Cobradas".
const PAY_METHOD_LABEL: Record<string, string> = {
  CASH: "Efectivo",
  CASH_ON_DELIVERY: "Efectivo",
  CARD: "Tarjeta",
  CARD_PRESENT: "Tarjeta",
  TRANSFER: "Transfer.",
  SPEI: "Transfer.",
  ONLINE: "En línea",
  MIXED: "Mixto",
};
const payMethodLabel = (m?: string | null): string =>
  m ? PAY_METHOD_LABEL[m] || m : "Pagado";

const ORDER_TYPE_LABEL: Record<string, string> = {
  DINE_IN: "MESA",
  TAKEOUT: "LLEVAR",
  DELIVERY: "DOMICILIO",
};

const FILTERS = ["Todos", "Mesa", "Llevar", "Domicilio"] as const;
type FilterKey = (typeof FILTERS)[number];

// Orden del listado. `time` es string de display (no timestamp), así que
// no ordenamos por tiempo; orden por monto y nombre son confiables.
const SORTS = [
  { key: "default", label: "Recientes" },
  { key: "amount", label: "Monto" },
  { key: "name", label: "Nombre" },
] as const;
type SortKey = (typeof SORTS)[number]["key"];

type DatePresetKey = "31d" | "today" | "7d" | "thisMonth" | "lastMonth" | "custom";

const DATE_PRESETS: { key: DatePresetKey; label: string }[] = [
  { key: "31d", label: "Últ. 31 días" },
  { key: "today", label: "Hoy" },
  { key: "7d", label: "7 días" },
  { key: "thisMonth", label: "Este mes" },
  { key: "lastMonth", label: "Mes pasado" },
  { key: "custom", label: "Fechas…" },
];

function toYmdCdmx(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Mexico_City",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const y = parts.find((p) => p.type === "year")?.value || "2026";
  const m = parts.find((p) => p.type === "month")?.value || "01";
  const d = parts.find((p) => p.type === "day")?.value || "01";
  return `${y}-${m}-${d}`;
}

function computePresetRange(preset: DatePresetKey): { from: string; to: string } {
  const now = new Date();
  const todayStr = toYmdCdmx(now);
  if (preset === "today") {
    return { from: todayStr, to: todayStr };
  }
  if (preset === "7d") {
    const start = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
    return { from: toYmdCdmx(start), to: todayStr };
  }
  if (preset === "thisMonth") {
    const [y, m] = todayStr.split("-");
    return { from: `${y}-${m}-01`, to: todayStr };
  }
  if (preset === "lastMonth") {
    const [yStr, mStr] = todayStr.split("-");
    let y = Number(yStr);
    let m = Number(mStr) - 1;
    if (m < 1) {
      m = 12;
      y -= 1;
    }
    const mm = String(m).padStart(2, "0");
    const lastDay = new Date(y, m, 0).getDate();
    return {
      from: `${y}-${mm}-01`,
      to: `${y}-${mm}-${String(lastDay).padStart(2, "0")}`,
    };
  }
  return { from: "", to: "" };
}

const matchesFilter = (order: DrawerOrder, filter: FilterKey): boolean => {
  if (filter === "Todos") return true;
  const t = (order.type || "").toUpperCase();
  if (filter === "Mesa") return t === "MESA" || t === "DINE_IN";
  if (filter === "Llevar") return t === "LLEVAR" || t === "TAKEOUT";
  if (filter === "Domicilio") return t === "DOMICILIO" || t === "DELIVERY";
  return true;
};

// Tonos de borde y dot por estado, alineados a la paleta diseño operativo.
const STATUS_TONE: Record<string, { dot: string; ring: string; chip: string }> = {
  PAID:         { dot: "bg-[#88D66C]", ring: "border-[#88D66C]/30", chip: "text-[#88D66C]" },
  READY:        { dot: "bg-[#88D66C]", ring: "border-[#88D66C]/40", chip: "text-[#88D66C]" },
  PREPARING:    { dot: "bg-[#E0A22A]", ring: "border-[#E0A22A]/40", chip: "text-[#E0A22A]" },
  CONFIRMED:    { dot: "bg-[#E0A22A]", ring: "border-[#E0A22A]/40", chip: "text-[#E0A22A]" },
  PENDING:      { dot: "bg-white/50",  ring: "border-white/15",     chip: "text-white/60" },
  OPEN:         { dot: "bg-white/50",  ring: "border-white/15",     chip: "text-white/60" },
  ON_THE_WAY:   { dot: "bg-blue-400", ring: "border-blue-400/40", chip: "text-blue-300" },
};

const DEFAULT_TONE = { dot: "bg-white/50", ring: "border-white/15", chip: "text-white/60" };
const toneFor = (status: string) => STATUS_TONE[status] ?? DEFAULT_TONE;

// Hora + fecha exactas del ticket (es-MX). Devuelve guion si no hay ISO.
const formatDateTime = (iso?: string): string => {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString("es-MX", {
    timeZone: "America/Mexico_City",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
};

function mapRawOrderToDrawer(o: any): DrawerOrder {
  const rawItems: any[] = Array.isArray(o.items) ? o.items : [];
  const mappedItems: DrawerOrderItem[] = rawItems.map((it: any) => {
    const qty = Number(it.quantity ?? 1);
    const price = Number(it.unitPrice ?? it.price ?? 0);
    const subtotal = Number(it.subtotal ?? qty * price);
    return {
      id: it.id ? String(it.id) : undefined,
      name: it.name || it.menuItem?.name || "Producto",
      quantity: qty,
      price,
      subtotal,
      notes: it.notes || null,
    };
  });
  return {
    id: String(o.id),
    orderNumber: o.orderNumber || `#${String(o.id).slice(-6).toUpperCase()}`,
    customerName:
      o.ticketName || o.customerName || o.user?.name || "Público general",
    type: ORDER_TYPE_LABEL[o.orderType || ""] || o.orderType || "ORDEN",
    status: o.paymentStatus === "PAID" ? "PAID" : (o.status || "PAID"),
    total: Number(o.total ?? 0),
    time: "",
    createdAt: o.paidAt || o.createdAt || undefined,
    orderedAt: o.createdAt || undefined,
    itemsCount: mappedItems.length || Number(o._count?.items ?? 0),
    items: mappedItems.length > 0 ? mappedItems : undefined,
    driver: o.deliveryDriverName || undefined,
    takenBy: o.createdByName || undefined,
    paymentMethod: o.paymentMethod || null,
  };
}

const OrdersDrawer: React.FC<OrdersDrawerProps> = ({
  isOpen,
  onClose,
  orders,
  onShowDetail,
  onConfirmPayment,
  onReprintOrder,
  hideMoney = false,
  canMergeOrders = false,
  onMergeOrders,
  canAssignDriver = false,
  drivers = [],
  onAssignDriver,
  canSendToKitchen = false,
  onSendToKitchen,
  mode = "open",
  onModeChange,
  paidLoading = false,
  canCorrectPaymentMethod = false,
  onCorrectPaymentMethod,
  canRefund = false,
  onRefund,
}) => {
  const paidMode = mode === "paid";
  const [packagingOrder, setPackagingOrder] = useState<DrawerOrder | null>(null);
  const [activeFilter, setActiveFilter] = useState<FilterKey>("Todos");
  const [payFilter, setPayFilter] = useState<string>("Todos");
  const [sortKey, setSortKey] = useState<SortKey>("default");
  const [search, setSearch] = useState("");
  const [datePreset, setDatePreset] = useState<DatePresetKey>("31d");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [remotePaidOrders, setRemotePaidOrders] = useState<DrawerOrder[] | null>(null);
  const [remoteSearching, setRemoteSearching] = useState(false);
  const [expandedDetailId, setExpandedDetailId] = useState<string | null>(null);
  const [detailItemsById, setDetailItemsById] = useState<Record<string, DrawerOrderItem[]>>({});
  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null);

  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showMergeConfirm, setShowMergeConfirm] = useState(false);
  const [isMerging, setIsMerging] = useState(false);
  const [showDriverPicker, setShowDriverPicker] = useState(false);
  const [assigningDriverId, setAssigningDriverId] = useState<string | null>(null);
  const [sendingKitchen, setSendingKitchen] = useState(false);
  // Modo "Cobradas": id del ticket cuyo selector de corrección de método está
  // abierto, y el id que está guardando contra el backend (spinner).
  const [correctingId, setCorrectingId] = useState<string | null>(null);
  const [correctingSaveId, setCorrectingSaveId] = useState<string | null>(null);
  const [correctionReason, setCorrectionReason] = useState("");
  const [correctingMethod, setCorrectingMethod] = useState<string | null>(null);
  const correctionInFlight = React.useRef(false);
  // Modo "Cobradas": id del ticket con el panel de reembolso abierto, el monto y
  // el motivo capturados, y el id que está procesando contra el backend.
  const [refundingId, setRefundingId] = useState<string | null>(null);
  const [refundAmount, setRefundAmount] = useState<string>("");
  const [refundReason, setRefundReason] = useState<string>("");
  const [refundSaveId, setRefundSaveId] = useState<string | null>(null);

  // Refs para el "dejar presionado" (long-press) que entra a seleccion.
  const longPressTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFired = React.useRef(false);

  // La seleccion multiple sirve para juntar cuentas, asignar repartidor
  // o enviar a cocina. En "Cobradas" (solo lectura) no aplica.
  const canSelect =
    !paidMode && (canMergeOrders || canAssignDriver || canSendToKitchen);

  // Al elegir un preset de fecha en "Cobradas", actualiza dateFrom y dateTo.
  const handleSelectDatePreset = (preset: DatePresetKey) => {
    setDatePreset(preset);
    if (preset === "31d") {
      setDateFrom("");
      setDateTo("");
      return;
    }
    if (preset === "custom") {
      if (!dateFrom && !dateTo) {
        const range = computePresetRange("thisMonth");
        setDateFrom(range.from);
        setDateTo(range.to);
      }
      return;
    }
    const range = computePresetRange(preset);
    setDateFrom(range.from);
    setDateTo(range.to);
  };

  // Búsqueda histórica server-side cuando el usuario escribe un término o
  // selecciona un rango de fechas en la pestaña "Cobradas". Permite encontrar
  // tickets más allá del tope de las 500 órdenes del cache local.
  const hasServerQuery =
    paidMode && (search.trim().length >= 2 || Boolean(dateFrom) || Boolean(dateTo));

  useEffect(() => {
    let cancelled = false;
    // Todos los setState diferidos a microtask: hacerlos síncronos dentro del
    // effect dispara el lint react-hooks (set-state-in-effect / cascading
    // renders). Mismo patrón que el resto del TPV; el guard `cancelled` evita
    // escribir tras desmontar o re-ejecutar.
    if (!isOpen || !hasServerQuery) {
      queueMicrotask(() => {
        if (cancelled) return;
        setRemotePaidOrders(null);
        setRemoteSearching(false);
      });
      return () => { cancelled = true; };
    }
    queueMicrotask(() => {
      if (!cancelled) setRemoteSearching(true);
    });
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams();
        params.set("scope", "paid");
        params.set("includeItems", "1");
        if (search.trim()) params.set("q", search.trim());
        if (dateFrom) params.set("from", dateFrom);
        if (dateTo) params.set("to", dateTo);
        const { data } = await api.get(`/api/orders/admin?${params.toString()}`);
        if (cancelled) return;
        if (Array.isArray(data)) {
          setRemotePaidOrders(data.map(mapRawOrderToDrawer));
        } else {
          setRemotePaidOrders(null);
        }
      } catch {
        // Fallback silencioso a la lista local en modo offline o tests unitarios.
        if (!cancelled) setRemotePaidOrders(null);
      } finally {
        if (!cancelled) setRemoteSearching(false);
      }
    }, 260);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, hasServerQuery, search, dateFrom, dateTo]);

  // Carga bajo demanda de los platillos de un ticket cobrado al expandir "Detalle".
  const togglePaidDetail = async (order: DrawerOrder) => {
    if (expandedDetailId === order.id) {
      setExpandedDetailId(null);
      return;
    }
    setExpandedDetailId(order.id);
    if (order.items && order.items.length > 0) return;
    if (detailItemsById[order.id]) return;
    setLoadingDetailId(order.id);
    try {
      const { data } = await api.get(`/api/orders/${order.id}`);
      const rawItems: any[] = Array.isArray(data?.items) ? data.items : [];
      const mapped: DrawerOrderItem[] = rawItems.map((it: any) => {
        const qty = Number(it.quantity ?? 1);
        const price = Number(it.unitPrice ?? it.price ?? 0);
        const subtotal = Number(it.subtotal ?? qty * price);
        return {
          id: it.id ? String(it.id) : undefined,
          name: it.name || it.menuItem?.name || "Producto",
          quantity: qty,
          price,
          subtotal,
          notes: it.notes || null,
        };
      });
      setDetailItemsById((prev) => ({ ...prev, [order.id]: mapped }));
    } catch {
      // Sin conexión no bloquea la vista.
    } finally {
      setLoadingDetailId((cur) => (cur === order.id ? null : cur));
    }
  };

  const baseOrders = useMemo(() => {
    if (paidMode && remotePaidOrders !== null) {
      return remotePaidOrders;
    }
    return orders;
  }, [paidMode, remotePaidOrders, orders]);

  const visibleOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    const fromBound =
      paidMode && dateFrom ? new Date(`${dateFrom}T00:00:00.000-06:00`).getTime() : null;
    const toBound =
      paidMode && dateTo ? new Date(`${dateTo}T23:59:59.999-06:00`).getTime() : null;

    const filtered = baseOrders
      .filter((o) => matchesFilter(o, activeFilter))
      // El filtro por método de pago solo aplica en "Cobradas".
      .filter((o) => (paidMode ? matchesPayFilter(o, payFilter) : true))
      .filter((o) => {
        if (!fromBound && !toBound) return true;
        if (!o.createdAt) return true;
        const ts = new Date(o.createdAt).getTime();
        if (Number.isNaN(ts)) return true;
        if (fromBound && ts < fromBound) return false;
        if (toBound && ts > toBound) return false;
        return true;
      })
      .filter((o) => {
        if (!q) return true;
        const matchesHeader =
          o.customerName?.toLowerCase().includes(q) ||
          o.orderNumber?.toLowerCase().includes(q);
        if (matchesHeader) return true;
        if (o.items && o.items.some((it) => it.name.toLowerCase().includes(q))) {
          return true;
        }
        return false;
      });
    if (sortKey === "amount") {
      filtered.sort((a, b) => b.total - a.total);
    } else if (sortKey === "name") {
      filtered.sort((a, b) =>
        (a.customerName || "").localeCompare(b.customerName || "", "es", {
          sensitivity: "base",
        }),
      );
    }
    return filtered;
  }, [baseOrders, activeFilter, payFilter, paidMode, search, sortKey, dateFrom, dateTo]);

  // Total monetario de lo que está visible (útil al filtrar cobrados por método
  // o tipo: "cuánto entró por transferencia en mesas", etc.).
  const visibleTotal = useMemo(
    () => visibleOrders.reduce((sum, o) => sum + o.total, 0),
    [visibleOrders],
  );

  const driverlessCount = useMemo(
    () => orders.filter((o) => o.needsDriver).length,
    [orders]
  );

  const selectedOrders = useMemo(
    () =>
      selectedIds
        .map((id) => orders.find((order) => order.id === id))
        .filter((order): order is DrawerOrder => Boolean(order)),
    [orders, selectedIds],
  );

  const selectedTotal = useMemo(
    () => selectedOrders.reduce((sum, order) => sum + order.total, 0),
    [selectedOrders],
  );
  const targetOrder = selectedOrders[0];

  const resetSelection = () => {
    setSelectionMode(false);
    setSelectedIds([]);
    setShowMergeConfirm(false);
    setShowDriverPicker(false);
    setAssigningDriverId(null);
  };

  const handleClose = () => {
    resetSelection();
    onClose();
  };

  const toggleSelectionMode = () => {
    if (selectionMode) {
      resetSelection();
      return;
    }
    setSelectionMode(true);
  };

  const toggleOrder = (orderId: string) => {
    setSelectedIds((current) =>
      current.includes(orderId)
        ? current.filter((id) => id !== orderId)
        : [...current, orderId],
    );
  };

  const confirmMerge = async () => {
    const [destination, ...sources] = selectedOrders;
    if (!onMergeOrders || !destination || sources.length === 0) return;
    setIsMerging(true);
    try {
      await onMergeOrders(destination, sources);
      resetSelection();
    } catch {
      // El caller muestra el error y refresca las órdenes disponibles.
    } finally {
      setIsMerging(false);
    }
  };

  const handleAssignDriver = async (driverId: string) => {
    if (!onAssignDriver || selectedOrders.length === 0) return;
    setAssigningDriverId(driverId);
    try {
      await onAssignDriver(selectedOrders, driverId);
      resetSelection();
    } catch {
      // El caller muestra el error y refresca las órdenes disponibles.
      setAssigningDriverId(null);
    }
  };

  const handleSendKitchen = async () => {
    if (!onSendToKitchen || selectedOrders.length === 0) return;
    setSendingKitchen(true);
    try {
      await onSendToKitchen(selectedOrders);
      resetSelection();
    } catch {
      // El caller muestra el error.
    } finally {
      setSendingKitchen(false);
    }
  };

  // Long-press (dejar presionado) para entrar a seleccion: mantener ~450ms
  // activa el modo seleccion y marca ese ticket. El onClick posterior se
  // ignora (longPressFired) para no abrir el detalle.
  const startLongPress = (orderId: string) => {
    longPressFired.current = false;
    if (!canSelect || selectionMode) return;
    longPressTimer.current = setTimeout(() => {
      longPressFired.current = true;
      hapticMedium();
      setSelectionMode(true);
      setSelectedIds([orderId]);
    }, 450);
  };
  const cancelLongPress = () => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[120] flex justify-end"
      style={{ fontFamily: "'Outfit', system-ui, sans-serif" }}
    >
      {/* OVERLAY */}
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-in fade-in duration-300"
        onClick={handleClose}
      />

      {/* DRAWER */}
      <aside className="relative w-full max-w-[560px] h-full shadow-2xl flex flex-col animate-in slide-in-from-right duration-300 ease-out overflow-hidden bg-[var(--bg)] text-white border-l border-white/10">
        {/* Glows */}
        <div
          className="absolute pointer-events-none"
          style={{
            width: 700,
            height: 700,
            top: -150,
            right: -250,
            background:
              "radial-gradient(circle, var(--brand-glow) 0%, transparent 70%)",
          }}
        />
        <div
          className="absolute pointer-events-none"
          style={{
            width: 700,
            height: 700,
            bottom: -150,
            left: -250,
            background:
              "radial-gradient(circle, rgba(136,214,108,0.10) 0%, transparent 70%)",
          }}
        />

        {/* HEADER */}
        <div className="relative z-10 p-5 border-b border-white/5 flex items-center gap-4 shrink-0 bg-white/5 backdrop-blur-md">
          <div className="w-12 h-12 rounded-2xl flex items-center justify-center bg-[var(--brand-soft)] text-[var(--brand)] border border-[var(--brand)] shrink-0">
            <Receipt size={22} />
          </div>
          <div className="flex-1 flex flex-col min-w-0">
            <span className="text-[10px] font-semibold tracking-[0.25em] text-white/40 uppercase">
              {paidMode
                ? "Tickets cobrados"
                : selectionMode
                  ? "Seleccionar cuentas"
                  : "Tickets abiertos"}
            </span>
            <span className="text-[16px] font-semibold text-white truncate leading-none">
              {paidMode
                ? `${visibleOrders.length} cobrado${visibleOrders.length === 1 ? "" : "s"} · $${visibleTotal.toFixed(2)}`
                : selectionMode
                  ? `${selectedOrders.length} seleccionada${selectedOrders.length === 1 ? "" : "s"}`
                  : `${orders.length} en curso${
                      driverlessCount > 0 ? ` · ${driverlessCount} sin repartidor` : ""
                    }`}
            </span>
          </div>
          {canSelect && (
            <button
              type="button"
              onClick={toggleSelectionMode}
              aria-label={selectionMode ? "Cancelar selección" : "Seleccionar varios tickets"}
              title={selectionMode ? "Cancelar selección" : "Seleccionar varios tickets"}
              className={`w-12 h-12 min-h-[48px] rounded-2xl border flex items-center justify-center active:scale-95 transition-all shrink-0 ${
                selectionMode
                  ? "bg-[var(--brand)] border-[var(--brand)] text-[var(--brand-fg)]"
                  : "bg-white/5 border-white/10 text-white/70"
              }`}
            >
              {selectionMode ? <X size={19} /> : <ListChecks size={19} />}
            </button>
          )}
          <button
            onClick={handleClose}
            aria-label="Cerrar"
            className="w-12 h-12 min-h-[48px] rounded-2xl bg-white/5 border border-white/10 flex items-center justify-center text-white/70 active:scale-95 transition-transform shrink-0"
          >
            <X size={18} />
          </button>
        </div>

        {/* FILTERS & SEARCH */}
        <div className="relative z-10 p-4 border-b border-white/5 space-y-2.5 shrink-0">
          {/* TOGGLE Abiertas / Cobradas */}
          {onModeChange && !selectionMode && (
            <div className="flex gap-2 p-1 rounded-2xl bg-white/5 border border-white/10">
              {([
                { key: "open" as const, label: "Abiertas" },
                { key: "paid" as const, label: "Cobradas" },
              ]).map((m) => {
                const isActive = mode === m.key;
                return (
                  <button
                    key={m.key}
                    type="button"
                    onClick={() => onModeChange(m.key)}
                    className={`flex-1 h-11 min-h-[44px] rounded-xl text-[11px] font-semibold uppercase tracking-[0.15em] active:scale-95 transition-all ${
                      isActive
                        ? m.key === "paid"
                          ? "bg-[#88D66C] text-[#0C0C0E] shadow-[0_5px_20px_rgba(136,214,108,0.3)]"
                          : "bg-[var(--brand)] text-[var(--brand-fg)] shadow-[0_5px_20px_var(--brand-glow)]"
                        : "text-white/55"
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex gap-2 overflow-x-auto scrollbar-hide pb-0.5">
            {FILTERS.map((f) => {
              const isActive = activeFilter === f;
              return (
                <button
                  key={f}
                  onClick={() => setActiveFilter(f)}
                  className={`shrink-0 h-10 min-h-[40px] px-5 rounded-2xl text-[11px] font-semibold uppercase tracking-[0.15em] whitespace-nowrap active:scale-95 transition-all border ${
                    isActive
                      ? "bg-[var(--brand)] text-[var(--brand-fg)] border-[var(--brand)] shadow-[0_5px_20px_var(--brand-glow)]"
                      : "bg-white/5 text-white/60 border-white/10"
                  }`}
                >
                  {f}
                </button>
              );
            })}
          </div>

          {/* FILTRO POR MÉTODO DE PAGO — solo en "Cobradas". */}
          {paidMode && (
            <div className="flex items-center gap-2">
              <span className="text-[9px] font-semibold uppercase tracking-[0.14em] text-white/30 shrink-0">
                Pago
              </span>
              <div className="flex gap-2 overflow-x-auto scrollbar-hide">
                {PAY_FILTERS.map((p) => {
                  const isActive = payFilter === p.key;
                  return (
                    <button
                      key={p.key}
                      type="button"
                      onClick={() => setPayFilter(p.key)}
                      className={`shrink-0 h-8 px-3.5 rounded-xl text-[10px] font-semibold uppercase tracking-[0.12em] whitespace-nowrap active:scale-95 transition-all border ${
                        isActive
                          ? "bg-[#88D66C]/20 text-[#88D66C] border-[#88D66C]/40"
                          : "bg-white/5 text-white/45 border-white/10"
                      }`}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* FILTRO POR FECHA DE COBRO — solo en "Cobradas" */}
          {paidMode && (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-[9px] font-semibold uppercase tracking-[0.14em] text-white/30 shrink-0 inline-flex items-center gap-1">
                  <Calendar size={11} /> Fecha
                </span>
                <div className="flex gap-1.5 overflow-x-auto scrollbar-hide">
                  {DATE_PRESETS.map((preset) => {
                    const isActive = datePreset === preset.key;
                    return (
                      <button
                        key={preset.key}
                        type="button"
                        onClick={() => handleSelectDatePreset(preset.key)}
                        className={`shrink-0 h-8 px-3 rounded-xl text-[10px] font-semibold uppercase tracking-[0.1em] whitespace-nowrap active:scale-95 transition-all border ${
                          isActive
                            ? "bg-white/15 text-white border-white/30"
                            : "bg-white/5 text-white/45 border-white/10"
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {(datePreset === "custom" || dateFrom || dateTo) && (
                <div className="flex items-center gap-2 bg-white/[0.03] border border-white/10 rounded-xl p-2">
                  <div className="flex-1 flex items-center gap-1.5">
                    <span className="text-[9px] font-semibold uppercase tracking-[0.12em] text-white/40">
                      Del
                    </span>
                    <input
                      type="date"
                      aria-label="Fecha desde"
                      value={dateFrom}
                      onChange={(e) => {
                        setDatePreset("custom");
                        setDateFrom(e.target.value);
                      }}
                      className="w-full h-8 rounded-lg bg-black/40 border border-white/10 px-2 text-[11px] text-white focus:outline-none focus:border-[#88D66C]"
                    />
                  </div>
                  <div className="flex-1 flex items-center gap-1.5">
                    <span className="text-[9px] font-semibold uppercase tracking-[0.12em] text-white/40">
                      Al
                    </span>
                    <input
                      type="date"
                      aria-label="Fecha hasta"
                      value={dateTo}
                      onChange={(e) => {
                        setDatePreset("custom");
                        setDateTo(e.target.value);
                      }}
                      className="w-full h-8 rounded-lg bg-black/40 border border-white/10 px-2 text-[11px] text-white focus:outline-none focus:border-[#88D66C]"
                    />
                  </div>
                  {(dateFrom || dateTo) && (
                    <button
                      type="button"
                      onClick={() => handleSelectDatePreset("31d")}
                      title="Limpiar fechas"
                      className="h-8 px-2.5 rounded-lg bg-white/5 border border-white/10 text-[10px] font-semibold text-white/60 active:scale-95"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="relative">
            <Search
              className="absolute left-4 top-1/2 -translate-y-1/2 text-white/40"
              size={16}
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                paidMode
                  ? "Buscar cliente (ej. Perusi, Richard), #ticket o platillo..."
                  : "Buscar por cliente o #orden..."
              }
              className="w-full h-11 min-h-[44px] bg-white/5 border border-white/10 rounded-2xl pl-11 pr-9 text-[13px] text-white focus:outline-none focus:border-[var(--brand)] transition-colors placeholder:text-white/30"
            />
            {remoteSearching ? (
              <Loader2
                size={15}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[#88D66C] animate-spin"
              />
            ) : search ? (
              <button
                type="button"
                aria-label="Limpiar búsqueda"
                onClick={() => setSearch("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-white/40 hover:text-white"
              >
                <X size={15} />
              </button>
            ) : null}
          </div>

          {/* ORDENAR */}
          <div className="flex items-center gap-2">
            <span className="text-[9px] font-semibold uppercase tracking-[0.14em] text-white/30 shrink-0">
              Ordenar
            </span>
            <div className="flex gap-2 overflow-x-auto scrollbar-hide">
              {SORTS.map((s) => {
                const isActive = sortKey === s.key;
                return (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => setSortKey(s.key)}
                    className={`shrink-0 h-8 px-3.5 rounded-xl text-[10px] font-semibold uppercase tracking-[0.12em] whitespace-nowrap active:scale-95 transition-all border ${
                      isActive
                        ? "bg-white/15 text-white border-white/25"
                        : "bg-white/5 text-white/45 border-white/10"
                    }`}
                  >
                    {s.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* TILE GRID */}
        <div className="relative z-10 flex-1 overflow-y-auto scrollbar-hide p-3">
          {paidMode && (paidLoading || remoteSearching) && visibleOrders.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center opacity-50 gap-4 py-16">
              <Loader2 size={40} className="text-white/40 animate-spin" />
              <p className="text-[12px] font-bold tracking-widest uppercase text-white/40">
                Buscando tickets cobrados…
              </p>
            </div>
          ) : visibleOrders.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center opacity-40 gap-4 py-16">
              {paidMode ? (
                <History size={48} className="text-white/30" />
              ) : (
                <Receipt size={48} className="text-white/30" />
              )}
              <p className="text-[12px] font-bold tracking-widest uppercase text-white/40">
                {paidMode
                  ? baseOrders.length === 0 && !search && !dateFrom && !dateTo
                    ? "Sin tickets cobrados este mes"
                    : "Sin coincidencias"
                  : orders.length === 0
                    ? "No hay tickets activos"
                    : "Sin coincidencias"}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2">
              {visibleOrders.map((order) => {
                const tone = toneFor(order.status);
                const selectedIndex = selectedIds.indexOf(order.id);
                const isSelected = selectedIndex >= 0;
                const isDetailOpen = expandedDetailId === order.id;
                const resolvedItems = order.items || detailItemsById[order.id];
                return (
                  <div
                    key={order.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      if (longPressFired.current) {
                        longPressFired.current = false;
                        return;
                      }
                      // El cuerpo del tile ya NO abre el ticket: las 3 acciones
                      // (Editar/Imprimir/Cobrar) son botones explícitos. Solo en
                      // modo selección el tap alterna el ticket seleccionado.
                      if (selectionMode) toggleOrder(order.id);
                    }}
                    onPointerDown={() => startLongPress(order.id)}
                    onPointerUp={cancelLongPress}
                    onPointerLeave={cancelLongPress}
                    onPointerCancel={cancelLongPress}
                    aria-pressed={selectionMode ? isSelected : undefined}
                    aria-label={
                      selectionMode
                        ? `${isSelected ? "Quitar" : "Seleccionar"} ticket de ${order.customerName}`
                        : `Ticket de ${order.customerName} por $${order.total.toFixed(2)}`
                    }
                    className={`relative px-3.5 py-2.5 rounded-xl border bg-white/5 backdrop-blur-md text-left flex flex-col gap-2 active:scale-[0.99] transition-all overflow-hidden ${
                      isSelected
                        ? "border-[var(--brand)] bg-[var(--brand-soft)] shadow-[inset_0_0_0_1px_var(--brand-glow)]"
                        : tone.ring
                    }`}
                  >
                    <div className="flex items-center gap-3 w-full">
                      {selectionMode ? (
                        isSelected ? (
                          <CheckCircle2
                            size={21}
                            className="shrink-0 text-[var(--brand)]"
                            strokeWidth={2.5}
                          />
                        ) : (
                          <Circle size={21} className="shrink-0 text-white/30" />
                        )
                      ) : (
                        <span
                          className={`shrink-0 w-2.5 h-2.5 rounded-full ${tone.dot}`}
                          aria-label={order.status}
                        />
                      )}

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <h3 className="text-[15px] font-semibold text-white truncate leading-tight">
                            {order.customerName}
                          </h3>
                          {isSelected && canMergeOrders && (
                            <span className="shrink-0 text-[8px] font-semibold uppercase tracking-[0.12em] text-[var(--brand)]">
                              {selectedIndex === 0 ? "Cuenta final" : "Se juntará"}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 mt-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/45">
                          <span className="text-[var(--brand)]">{order.type}</span>
                          <span className="text-white/20">·</span>
                          <span className="tabular-nums">#{order.orderNumber}</span>
                          {order.driver && (
                            <>
                              <span className="text-white/20">·</span>
                              <span className="inline-flex items-center gap-1 text-blue-300 truncate">
                                <Bike size={10} className="shrink-0" />
                                <span className="truncate normal-case">{order.driver}</span>
                              </span>
                            </>
                          )}
                          {order.takenBy && (
                            <>
                              <span className="text-white/20">·</span>
                              <span className="inline-flex items-center gap-1 text-white/55 truncate">
                                <User size={10} className="shrink-0" />
                                <span className="truncate normal-case">{order.takenBy}</span>
                              </span>
                            </>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 mt-1 text-[10px] font-bold tracking-[0.05em] text-white/35">
                          <Clock size={11} className="shrink-0 text-white/30" />
                          <span className="tabular-nums normal-case">
                            {formatDateTime(order.createdAt)}
                          </span>
                          {paidMode ? (
                            <>
                              <span className="text-white/20">·</span>
                              <span className="inline-flex items-center gap-1 text-[#88D66C] normal-case">
                                <Wallet size={11} className="shrink-0" />
                                {payMethodLabel(order.paymentMethod)}
                              </span>
                              {order.itemsCount > 0 && (
                                <>
                                  <span className="text-white/20">·</span>
                                  <span className="tabular-nums normal-case">
                                    {order.itemsCount} art.
                                  </span>
                                </>
                              )}
                            </>
                          ) : (
                            order.itemsCount > 0 && (
                              <>
                                <span className="text-white/20">·</span>
                                <span className="tabular-nums normal-case">
                                  {order.itemsCount} art.
                                </span>
                              </>
                            )
                          )}
                        </div>
                      </div>

                      <span className="shrink-0 tabular-nums text-lg font-black tracking-tight text-white">
                        ${order.total.toFixed(2)}
                      </span>
                    </div>

                    {/* Modo "Cobradas": ver detalle de platillos, reimprimir recibo,
                        corregir método de pago o reembolsar. */}
                    {paidMode ? (
                      <div className="flex flex-col gap-2 w-full">
                        <div className="flex items-stretch gap-1.5 w-full">
                          <button
                            type="button"
                            aria-label={`Ver consumo de ${order.customerName}`}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              hapticMedium();
                              void togglePaidDetail(order);
                            }}
                            className={`h-9 px-3 rounded-lg border text-[10px] font-semibold uppercase tracking-[0.08em] flex items-center justify-center gap-1 active:scale-95 transition-transform ${
                              isDetailOpen
                                ? "bg-white/15 border-white/30 text-white"
                                : "bg-white/5 border-white/10 text-white/70"
                            }`}
                          >
                            {isDetailOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                            Detalle
                          </button>

                          {!["CANCELLED", "DELIVERED"].includes(order.status) && (
                            <button
                              type="button"
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                setPackagingOrder(order);
                              }}
                              className="min-h-[36px] rounded-lg px-2.5 bg-white/5 border border-white/10 text-white text-[10px] font-semibold"
                            >
                              Empaques
                            </button>
                          )}

                          <button
                            type="button"
                            aria-label={`Reimprimir recibo de ${order.customerName}`}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              hapticMedium();
                              onReprintOrder(order);
                            }}
                            className="flex-1 h-9 rounded-lg bg-[#88D66C]/12 border border-[#88D66C]/30 text-[#88D66C] text-[10px] font-semibold uppercase tracking-[0.08em] flex items-center justify-center gap-1.5 active:scale-95 transition-transform"
                          >
                            <Receipt size={14} strokeWidth={2.5} /> Reimprimir
                          </button>

                          {canCorrectPaymentMethod && onCorrectPaymentMethod && (
                            <button
                              type="button"
                              aria-label={`Corregir método de pago de ${order.customerName}`}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                hapticMedium();
                                if (correctionInFlight.current) return;
                                setCorrectionReason("");
                                setCorrectingId((cur) =>
                                  cur === order.id ? null : order.id,
                                );
                              }}
                              className={`flex-1 h-9 rounded-lg border text-[10px] font-semibold uppercase tracking-[0.08em] flex items-center justify-center gap-1 active:scale-95 transition-transform ${
                                correctingId === order.id
                                  ? "bg-[var(--brand)] border-[var(--brand)] text-[var(--brand-fg)]"
                                  : "bg-white/5 border-white/10 text-white/75"
                              }`}
                            >
                              <Wallet size={14} strokeWidth={2.5} /> Método
                            </button>
                          )}

                          {canRefund && onRefund && (
                            <button
                              type="button"
                              aria-label={`Reembolsar ticket de ${order.customerName}`}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                hapticMedium();
                                setCorrectingId(null);
                                setRefundingId((cur) => {
                                  if (cur === order.id) return null;
                                  setRefundAmount(String(order.total ?? ""));
                                  setRefundReason("");
                                  return order.id;
                                });
                              }}
                              className={`flex-1 h-9 rounded-lg border text-[10px] font-semibold uppercase tracking-[0.08em] flex items-center justify-center gap-1 active:scale-95 transition-transform ${
                                refundingId === order.id
                                  ? "bg-red-500 border-red-500 text-white"
                                  : "bg-red-500/10 border-red-500/30 text-red-300"
                              }`}
                            >
                              <Undo2 size={14} strokeWidth={2.5} /> Reembolsar
                            </button>
                          )}
                        </div>

                        {/* Panel expandible con el desglose de productos del ticket cobrado */}
                        {isDetailOpen && (
                          <div className="rounded-lg border border-white/10 bg-black/30 p-2.5 space-y-1.5">
                            {order.orderedAt && order.orderedAt !== order.createdAt && (
                              <div className="flex items-center justify-between text-[10px] text-white/45 pb-1 border-b border-white/10">
                                <span>Pedido creado: {formatDateTime(order.orderedAt)}</span>
                                <span>Cobrado: {formatDateTime(order.createdAt)}</span>
                              </div>
                            )}
                            {loadingDetailId === order.id ? (
                              <div className="flex items-center justify-center gap-2 py-3 text-white/50 text-xs">
                                <Loader2 size={14} className="animate-spin" />
                                Cargando consumo…
                              </div>
                            ) : !resolvedItems || resolvedItems.length === 0 ? (
                              <p className="text-[11px] text-white/45 py-1">
                                Sin desglose de productos disponible.
                              </p>
                            ) : (
                              <ul className="space-y-1">
                                {resolvedItems.map((it, idx) => (
                                  <li
                                    key={it.id || `${order.id}-it-${idx}`}
                                    className="flex items-start justify-between gap-2 text-xs text-white/85"
                                  >
                                    <div className="min-w-0">
                                      <span className="font-bold text-[#88D66C] tabular-nums">
                                        {it.quantity}x
                                      </span>{" "}
                                      <span>{it.name}</span>
                                      {it.notes && (
                                        <span className="block text-[10px] text-white/45 italic">
                                          {it.notes}
                                        </span>
                                      )}
                                    </div>
                                    <span className="shrink-0 font-mono text-white/75 tabular-nums">
                                      ${Number(it.subtotal ?? it.price * it.quantity).toFixed(2)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}

                        {/* Panel inline de reembolso (monto total/parcial + motivo). */}
                        {canRefund && onRefund && refundingId === order.id && (
                          <div className="rounded-lg border border-red-500/25 bg-red-500/5 p-2.5 flex flex-col gap-2">
                            <p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-red-300/80 px-0.5">
                              Reembolsar · ${Number(order.total ?? 0).toFixed(2)}
                            </p>
                            <div className="flex items-stretch gap-2">
                              <div className="flex-1">
                                <label className="text-[9px] font-semibold uppercase tracking-[0.12em] text-white/40 px-0.5">
                                  Monto
                                </label>
                                <input
                                  type="number"
                                  inputMode="decimal"
                                  min={0}
                                  step="0.01"
                                  value={refundAmount}
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) => setRefundAmount(e.target.value)}
                                  className="w-full h-9 rounded-lg bg-black/30 border border-white/10 px-2 text-white text-sm font-mono focus:outline-none focus:border-red-400/60"
                                />
                              </div>
                              <button
                                type="button"
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setRefundAmount(String(order.total ?? ""));
                                }}
                                className="self-end h-9 px-3 rounded-lg bg-white/5 border border-white/10 text-white/70 text-[10px] font-semibold uppercase tracking-[0.1em] active:scale-95 transition-transform"
                              >
                                Total
                              </button>
                            </div>
                            <div>
                              <label className="text-[9px] font-semibold uppercase tracking-[0.12em] text-white/40 px-0.5">
                                Motivo
                              </label>
                              <input
                                type="text"
                                value={refundReason}
                                placeholder="p. ej. cobré de más"
                                maxLength={500}
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => setRefundReason(e.target.value)}
                                className="w-full h-9 rounded-lg bg-black/30 border border-white/10 px-2 text-white text-sm focus:outline-none focus:border-red-400/60"
                              />
                            </div>
                            <div className="flex items-stretch gap-2">
                              <button
                                type="button"
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setRefundingId(null);
                                }}
                                className="flex-1 h-9 rounded-lg bg-white/5 border border-white/10 text-white/70 text-[11px] font-semibold uppercase tracking-[0.1em] active:scale-95 transition-transform"
                              >
                                Cancelar
                              </button>
                              {(() => {
                                const amt = Number(refundAmount);
                                const reasonOk = refundReason.trim().length > 0;
                                const amountOk =
                                  Number.isFinite(amt) &&
                                  amt > 0 &&
                                  amt <= Number(order.total ?? 0) + 0.005;
                                const busy = refundSaveId === order.id;
                                return (
                                  <button
                                    type="button"
                                    disabled={busy || !reasonOk || !amountOk}
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={async (e) => {
                                      e.stopPropagation();
                                      hapticMedium();
                                      setRefundSaveId(order.id);
                                      try {
                                        const isFull =
                                          Math.abs(amt - Number(order.total ?? 0)) < 0.005;
                                        await onRefund(order, {
                                          amount: isFull ? undefined : amt,
                                          reason: refundReason.trim(),
                                        });
                                        setRefundingId(null);
                                      } catch {
                                        // El caller muestra el error (toast).
                                      } finally {
                                        setRefundSaveId(null);
                                      }
                                    }}
                                    className="flex-[1.4] h-9 rounded-lg bg-red-500 border border-red-500 text-white text-[11px] font-semibold uppercase tracking-[0.1em] flex items-center justify-center gap-1.5 active:scale-95 transition-transform disabled:opacity-40"
                                  >
                                    {busy ? (
                                      <Loader2 size={14} className="animate-spin" />
                                    ) : (
                                      <Undo2 size={14} strokeWidth={2.5} />
                                    )}
                                    Reembolsar
                                  </button>
                                );
                              })()}
                            </div>
                          </div>
                        )}

                        {/* Selector inline del nuevo método (excluye el actual). */}
                        {canCorrectPaymentMethod &&
                          onCorrectPaymentMethod &&
                          correctingId === order.id && (
                            <div className="rounded-lg border border-white/10 bg-white/5 p-2">
                              <p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-white/40 mb-1.5 px-0.5">
                                Cambiar método a…
                              </p>
                              <textarea
                                aria-label="Motivo de la corrección"
                                placeholder="Motivo del cambio (mínimo 5 caracteres)"
                                value={correctionReason}
                                maxLength={500}
                                rows={2}
                                disabled={correctingSaveId !== null}
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => setCorrectionReason(e.target.value)}
                                className="mb-2 w-full rounded-lg border border-white/20 bg-black/20 p-2 text-sm text-white placeholder:text-white/50"
                              />
                              <p className="mb-2 text-[11px] text-white/60">Escribe el motivo y elige el método correcto. No se realizará un nuevo cobro.</p>
                              <div className="flex items-stretch gap-2">
                                {CORRECTION_METHODS.filter(
                                  (m) =>
                                    m.key !==
                                    (order.paymentMethod || "").toUpperCase(),
                                ).map((m) => {
                                  const Icon = m.icon;
                                  const busy = correctingSaveId === order.id;
                                  return (
                                    <button
                                      key={m.key}
                                      type="button"
                                      disabled={correctingSaveId !== null || correctionReason.trim().length < 5}
                                      onPointerDown={(e) => e.stopPropagation()}
                                      onClick={async (e) => {
                                        e.stopPropagation();
                                        hapticMedium();
                                        if (correctionInFlight.current || correctionReason.trim().length < 5) return;
                                          correctionInFlight.current = true;
                                          setCorrectingMethod(m.key);
                                          setCorrectingSaveId(order.id);
                                        try {
                                          await onCorrectPaymentMethod(order, m.key, correctionReason.trim());
                                            setCorrectionReason("");
                                          setCorrectingId(null);
                                        } catch {
                                          // El caller muestra el error (toast).
                                        } finally {
                                          correctionInFlight.current = false;
                                            setCorrectingMethod(null);
                                            setCorrectingSaveId(null);
                                        }
                                      }}
                                      className="flex-1 h-9 rounded-lg bg-white/5 border border-white/10 text-white text-[11px] font-semibold flex items-center justify-center gap-1.5 active:scale-95 transition-transform disabled:opacity-40"
                                    >
                                      {busy && correctingMethod === m.key ? (
                                        <Loader2 size={14} className="animate-spin" />
                                      ) : (
                                        <Icon size={14} strokeWidth={2.5} />
                                      )}
                                      {m.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                      </div>
                    ) : (
                    /* Acciones por ticket — Editar / Imprimir / Cobrar — sin
                        tener que abrir la cuenta en el editor (el caso más común
                        en caja). En modo selección se ocultan. */
                    !selectionMode && (
                      <div className="flex items-stretch gap-2 w-full">
                        {!["CANCELLED", "DELIVERED"].includes(order.status) && (
                          <button type="button" onPointerDown={e => e.stopPropagation()}
                            onClick={e => { e.stopPropagation(); setPackagingOrder(order); }}
                            className="min-h-[48px] rounded-xl px-3 bg-white/5 border border-white/10 text-white text-[10px] font-semibold">
                            Empaques
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={`${order.itemsLocked ? "Ver" : "Editar"} ticket de ${order.customerName}`}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            hapticMedium();
                            onShowDetail(order);
                          }}
                          className="flex-1 h-9 rounded-lg bg-white/5 border border-white/10 text-white/75 text-[11px] font-semibold uppercase tracking-[0.1em] flex items-center justify-center gap-1.5 active:scale-95 active:text-white transition-transform"
                        >
                          <Pencil size={15} strokeWidth={2.5} /> {order.itemsLocked ? "Ver" : "Editar"}
                        </button>
                        <button
                          type="button"
                          aria-label={`Imprimir cuenta de ${order.customerName}`}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            hapticMedium();
                            onReprintOrder(order);
                          }}
                          className="flex-1 h-9 rounded-lg bg-white/5 border border-white/10 text-white/75 text-[11px] font-semibold uppercase tracking-[0.1em] flex items-center justify-center gap-1.5 active:scale-95 active:text-white transition-transform"
                        >
                          <Receipt size={15} strokeWidth={2.5} /> Imprimir
                        </button>
                        {!hideMoney && (order.chargeBlocked ? (
                          // Marketplace por aceptar o ya pagado en línea: no se cobra en caja.
                          <span
                            role="note"
                            className="flex-[1.3] h-9 rounded-lg border border-white/10 text-white/50 text-[11px] font-semibold uppercase tracking-[0.1em] flex items-center justify-center gap-1.5"
                          >
                            {order.chargeBlocked}
                          </span>
                        ) : (
                          <button
                            type="button"
                            aria-label={`Cobrar ticket de ${order.customerName}`}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              hapticMedium();
                              onConfirmPayment(order);
                            }}
                            className="flex-[1.3] h-9 rounded-lg bg-[#88d66c] text-[#0C0C0E] text-[11px] font-black uppercase tracking-[0.1em] flex items-center justify-center gap-1.5 active:scale-95 transition-transform"
                          >
                            <Zap size={15} strokeWidth={2.8} /> Cobrar
                          </button>
                        ))}
                      </div>
                    )
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* FOOTER */}
        <div className="relative z-10 p-4 border-t border-white/5 bg-[var(--bg)] shrink-0">
          {selectionMode ? (
            <div className="flex flex-col gap-3">
              <div className="flex items-baseline justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-[0.15em] text-white/40">
                  Total combinado
                </span>
                <span className="text-xl font-black tabular-nums text-white">
                  ${selectedTotal.toFixed(2)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {canSendToKitchen && (
                  <button
                    type="button"
                    disabled={selectedOrders.length < 1 || sendingKitchen}
                    onClick={handleSendKitchen}
                    aria-label="Enviar a cocina"
                    className="flex-1 min-h-[52px] h-[52px] rounded-2xl bg-[#88D66C]/15 border border-[#88D66C]/40 text-[#88D66C] text-[11px] font-semibold uppercase tracking-[0.1em] flex items-center justify-center gap-2 active:scale-95 transition-transform disabled:opacity-30 disabled:active:scale-100"
                  >
                    {sendingKitchen ? (
                      <Loader2 size={17} className="animate-spin" />
                    ) : (
                      <ChefHat size={17} strokeWidth={2.5} />
                    )}
                    Cocina
                  </button>
                )}
                {canAssignDriver && (
                  <button
                    type="button"
                    disabled={selectedOrders.length < 1}
                    onClick={() => setShowDriverPicker(true)}
                    aria-label="Enviar a repartidor"
                    className="flex-1 min-h-[52px] h-[52px] rounded-2xl bg-blue-400/15 border border-blue-400/40 text-blue-200 text-[11px] font-semibold uppercase tracking-[0.1em] flex items-center justify-center gap-2 active:scale-95 transition-transform disabled:opacity-30 disabled:active:scale-100"
                  >
                    <Bike size={17} strokeWidth={2.5} />
                    Repartidor
                  </button>
                )}
                {canMergeOrders && (
                  <button
                    type="button"
                    disabled={selectedOrders.length < 2}
                    onClick={() => setShowMergeConfirm(true)}
                    className="flex-1 min-h-[52px] h-[52px] rounded-2xl bg-[var(--brand)] text-[var(--brand-fg)] text-[11px] font-black uppercase tracking-[0.1em] flex items-center justify-center gap-2 active:scale-95 transition-transform disabled:opacity-30 disabled:active:scale-100"
                  >
                    <Merge size={17} strokeWidth={2.5} />
                    Juntar {selectedOrders.length || ""}
                  </button>
                )}
              </div>
            </div>
          ) : paidMode ? (
            <div className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-[0.15em] text-white/40">
                  {visibleOrders.length} ticket{visibleOrders.length === 1 ? "" : "s"}
                  {payFilter !== "Todos" ||
                  activeFilter !== "Todos" ||
                  search ||
                  dateFrom ||
                  dateTo
                    ? " · filtrado"
                    : ""}
                </span>
                <span className="text-xl font-black tabular-nums text-[#88D66C]">
                  ${visibleTotal.toFixed(2)}
                </span>
              </div>
              <p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-white/25">
                {remotePaidOrders !== null
                  ? "Búsqueda histórica en servidor"
                  : "Cobrados del último mes · guardado local"}
              </p>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onModeChange?.("paid")}
              className="w-full min-h-[48px] h-12 rounded-2xl bg-white/5 border border-white/10 text-white/80 text-[11px] font-semibold uppercase tracking-[0.15em] flex items-center justify-center gap-2 active:scale-95 transition-transform"
            >
              Ver historial completo
              <ChevronRight size={16} />
            </button>
          )}
        </div>
      </aside>

      {packagingOrder && (
        <OrderPackagingPanel
          key={packagingOrder.id}
          orderId={packagingOrder.id}
          orderNumber={packagingOrder.orderNumber}
          onClose={() => setPackagingOrder(null)}
        />
      )}

      {showMergeConfirm && targetOrder && selectedOrders.length >= 2 && (
        <div className="absolute inset-0 z-[10] flex items-center justify-center p-5">
          <div
            className="absolute inset-0 bg-black/75 backdrop-blur-md"
            onClick={() => !isMerging && setShowMergeConfirm(false)}
          />
          <div className="relative w-full max-w-md rounded-3xl border border-white/10 bg-[var(--surface-1)] p-5 shadow-2xl">
            <div className="w-12 h-12 rounded-2xl bg-[var(--brand-soft)] border border-[var(--brand)] text-[var(--brand)] flex items-center justify-center mb-4">
              <Merge size={21} />
            </div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-white/40">
              Confirmar unión
            </p>
            <h3 className="mt-1 text-xl font-black text-white">
              Juntar {selectedOrders.length} tickets
            </h3>
            <p className="mt-2 text-[13px] font-semibold leading-relaxed text-white/55">
              La cuenta final será #{targetOrder.orderNumber} de{" "}
              <span className="text-white">{targetOrder.customerName}</span>.
              Los otros {selectedOrders.length - 1} tickets se cerrarán después
              de mover sus productos.
            </p>
            <div className="mt-4 flex items-center justify-between rounded-2xl border border-white/10 bg-white/5 px-4 py-3">
              <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-white/45">
                Nuevo total
              </span>
              <span className="text-xl font-black tabular-nums text-white">
                ${selectedTotal.toFixed(2)}
              </span>
            </div>
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                disabled={isMerging}
                onClick={() => setShowMergeConfirm(false)}
                className="h-12 flex-1 rounded-2xl border border-white/10 bg-white/5 text-[11px] font-semibold uppercase tracking-[0.12em] text-white/65 disabled:opacity-40"
              >
                Volver
              </button>
              <button
                type="button"
                disabled={isMerging}
                onClick={confirmMerge}
                className="h-12 flex-[1.5] rounded-2xl bg-[var(--brand)] text-[11px] font-black uppercase tracking-[0.12em] text-[var(--brand-fg)] flex items-center justify-center gap-2 active:scale-95 transition-transform disabled:opacity-60"
              >
                {isMerging ? (
                  <>
                    <Loader2 size={16} className="animate-spin" />
                    Juntando
                  </>
                ) : (
                  <>
                    <Merge size={16} />
                    Confirmar
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {showDriverPicker && selectedOrders.length >= 1 && (
        <div className="absolute inset-0 z-[10] flex items-center justify-center p-5">
          <div
            className="absolute inset-0 bg-black/75 backdrop-blur-md"
            onClick={() => !assigningDriverId && setShowDriverPicker(false)}
          />
          <div className="relative w-full max-w-md rounded-3xl border border-white/10 bg-[var(--surface-1)] p-5 shadow-2xl">
            <div className="w-12 h-12 rounded-2xl bg-blue-400/15 border border-blue-400/30 text-blue-300 flex items-center justify-center mb-4">
              <Bike size={21} />
            </div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-white/40">
              Enviar a repartidor
            </p>
            <h3 className="mt-1 text-xl font-black text-white">
              {selectedOrders.length} ticket{selectedOrders.length === 1 ? "" : "s"} seleccionado
              {selectedOrders.length === 1 ? "" : "s"}
            </h3>
            <p className="mt-2 text-[13px] font-semibold leading-relaxed text-white/55">
              El repartidor que elijas recibirá{" "}
              {selectedOrders.length === 1 ? "este pedido" : "estos pedidos"} y pasarán a{" "}
              <span className="text-white">En camino</span>.
            </p>

            <div className="mt-4 grid grid-cols-2 gap-2 max-h-[42vh] overflow-y-auto scrollbar-hide">
              {drivers.length === 0 ? (
                <p className="col-span-2 text-center text-[12px] font-bold text-[var(--warning)] py-6">
                  No hay repartidores activos.
                </p>
              ) : (
                drivers.map((d) => {
                  const busy = assigningDriverId === d.id;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      disabled={Boolean(assigningDriverId)}
                      onClick={() => handleAssignDriver(d.id)}
                      className="min-h-[56px] px-3 py-2 rounded-2xl border bg-white/[0.03] border-white/10 text-left flex items-center gap-2 active:scale-95 transition-transform disabled:opacity-40 disabled:active:scale-100"
                    >
                      {busy ? (
                        <Loader2 size={16} className="shrink-0 animate-spin text-blue-300" />
                      ) : (
                        <Bike size={15} className="shrink-0 text-blue-300" />
                      )}
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold text-white truncate">
                          {d.name}
                        </span>
                        {d.isAvailable === false && (
                          <span className="block text-[9px] font-bold text-[var(--warning)] uppercase tracking-widest">
                            Ocupado
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            <button
              type="button"
              disabled={Boolean(assigningDriverId)}
              onClick={() => setShowDriverPicker(false)}
              className="mt-4 h-12 w-full rounded-2xl border border-white/10 bg-white/5 text-[11px] font-semibold uppercase tracking-[0.12em] text-white/65 disabled:opacity-40"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default OrdersDrawer;
