"use client";
import React, { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Armchair, MapPin, Phone, Trash2, User } from "lucide-react";
import TicketLine from "@/components/pos/TicketLine";
import PaymentModal, { transferAccountFrom, type PaymentCharge, type PaymentResult } from "@/components/pos/PaymentModal";
import { paymentSettings } from "@/lib/payment-settings";
import TablePickerModal, { type TableLite } from "@/components/pos/TablePickerModal";
import GuestCountModal from "@/components/pos/GuestCountModal";
import ManagerOverrideModal from "@/components/ManagerOverrideModal";
import OrderTypeToggle from "@/components/pos/OrderTypeToggle";
import BodyPortal from "@/components/ui/BodyPortal";
import { buildOrderItemsPayload, comboPartsFromCartItem, comboPartsFromOrderItem, quantityModifierSummary } from "@/lib/modifiers";
import { useAuthStore } from "@/store/authStore";
import { useTicketStore, type CartItem } from "@/store/ticketStore";
import { useActiveOrderStore } from "@/store/activeOrderStore";
import { chargeBlockedLabel, itemsLocked as orderItemsLocked } from "@/lib/webOrders";
import { useTpvConfig } from "@/hooks/useTpvConfig";
import { useKitchenConfig, usePrinters, useFullTicketConfig, useReceiptIdentity, buildReceiptIdentityFields } from "@/hooks/usePrinters";
import { useDualScreen } from "@/hooks/useDualScreen";
import type { CartSnapshot } from "@/lib/dual-screen/channel";
import { hapticMedium, hapticSuccess, hapticError } from "@/lib/haptics";
import { confirmDialog, requestControlText } from "@/lib/dialogs";
import { money } from "@/lib/format";
import { TouchButton } from "@/components/ui/TouchButton";
import api from "@/lib/api";
import { apiOrQueue } from "@/lib/offline";
import { getLocalOrders, loadOrder } from "@/lib/order-repository";
import { localItemsFromCart } from "@/lib/local-order-model";
import { toast } from "sonner";
import {
  printKitchenTickets,
  printCustomerReceipt,
  receiptItemPricing,
  printSplitReceipts, printEqualSplitReceipts, openDrawerForCash,
  comboKitchenDetail,
  type TicketItem,
} from "@/lib/printer-tcp";

interface Props {
  onOpenShift?: () => void;
  isShiftOpen?: boolean;
  /** Fase 6: cuando un mesero usa la tablet principal en modo préstamo,
   *  el CTA primario cambia de "Cobrar Ticket" a "Enviar a cocina" y se
   *  oculta el flujo de PaymentModal. */
  isLoanMode?: boolean;
}

// IVA estándar MX (16%). Se muestra desglosado del subtotal (precio
// con IVA incluido) para que el cajero/contabilidad vea el componente
// fiscal. No altera el cálculo del total que se cobra.
const IVA_RATE = 0.16;

// Un item es "configurable" (re-editable) si el producto tiene variantes,
// grupos de modificadores o complementos disponibles. Solo en ese caso
// mostramos el lápiz para reabrir el configurador; los productos planos ya
// se ajustan con el stepper y la nota.
const isConfigurableItem = (item: CartItem): boolean =>
  (!!item.hasVariants && (item.variants?.some((v) => v.isAvailable !== false) ?? false)) ||
  (item.modifierGroups?.some((g) => (g.modifiers?.length ?? 0) > 0) ?? false) ||
  (item.complements?.some((c) => c.isAvailable !== false) ?? false);

export default function SidebarTicket({ onOpenShift, isShiftOpen = true, isLoanMode = false }: Props) {
  const router = useRouter();
  const [showPayment, setShowPayment] = useState(false);
  const [showTables, setShowTables] = useState(false);
  const [processing, setProcessing] = useState(false);

  // Permiso para aplicar descuento sin PIN. WAITER/CASHIER no tienen
  // `apply_discount` por default; admin/manager sí. Si el rol actual no
  // tiene el permiso, el modal pide autorización vía ManagerOverride.
  const employee = useAuthStore((s) => s.employee);
  const canApplyDiscount =
    !!employee?.permissions?.includes("apply_discount");

  const { activeOrderId, activeOrderNumber, setActiveOrder, clear: clearActiveOrder } = useActiveOrderStore();
  // Se incrementa cuando una ronda se guarda desde fuera (ej. "Imprimir cuenta"
  // en el layout): recargamos el historial para reflejar los nuevos productos.
  const roundsRevision = useActiveOrderStore((s) => s.roundsRevision);
  // Pedido del marketplace: solo lectura (sin cantidades ni quitar) y, con motivo, sin cobro en caja.
  const itemsLocked = useActiveOrderStore((s) => s.itemsLocked);
  const chargeBlocked = useActiveOrderStore((s) => s.chargeBlocked);

  const [previousItems, setPreviousItems] = useState<any[]>([]);
  // Envío de la orden cargada (DELIVERY). El backend lo suma al total; la
  // pantalla también debe sumarlo para no mentir sobre lo que se cobra. Se
  // sincroniza junto a previousItems (misma fuente: la orden del backend).
  const [orderDeliveryFee, setOrderDeliveryFee] = useState(0);
  const [orderPromoDiscount, setOrderPromoDiscount] = useState(0);
  // Nombre/etiqueta de la cuenta ("Renombrar" → Order.ticketName). Se hidrata
  // del pedido activo y se muestra en el header para que el rename sea visible
  // en la pantalla de trabajo (no solo en Tickets abiertos).
  const [activeTicketName, setActiveTicketName] = useState<string | null>(null);
  const [loadedHistoryId, setLoadedHistoryId] = useState<string | null>(null);
  const historyReady = !activeOrderId || loadedHistoryId === activeOrderId;
  // DINE_IN: editar nº de comensales DESDE el ticket. Antes el conteo se pedía
  // sí o sí en un modal al elegir mesa (1 tap extra por mesa); ahora la mesa
  // entra directo con 1 comensal y aquí se sube solo si se va a dividir por
  // asiento. Reusa el mismo GuestCountModal del flujo Comer Aquí.
  const [editingGuests, setEditingGuests] = useState(false);

  // Registro de clientes — al teclear el teléfono en DELIVERY buscamos el
  // directorio y autocompletamos nombre/dirección. customerHint muestra el
  // badge "cliente frecuente". lastLookupPhone evita re-buscar el mismo número
  // (el prefill dispara un re-render que volvería a entrar al efecto).
  const [customerHint, setCustomerHint] = useState<{ ordersCount: number } | null>(null);
  const lastLookupPhone = React.useRef<string>("");

  // Cargar historial de la orden si estamos en modo "extender". Diferido
  // a microtask (ver impresoras): el setState ya no corre sincrónicamente
  // en el effect (set-state-in-effect).
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      if (!activeOrderId) {
        setPreviousItems([]);
        setOrderDeliveryFee(0);
        setOrderPromoDiscount(0);
        setActiveTicketName(null);
        setLoadedHistoryId(null);
        return;
      }
      (async () => {
        try {
          setLoadedHistoryId(null);
          setPreviousItems([]);
          const data = await loadOrder(activeOrderId);
          if (!Array.isArray(data.items)) throw new Error('No hay detalle local de esta cuenta');
          // Combinamos todos los items de todas las rondas como historial
          if (!cancelled) {
            setPreviousItems(data.items || []);
            setOrderDeliveryFee(Number(data.deliveryFee || 0));
            setOrderPromoDiscount(Number(data.promoDiscount || 0));
            setActiveTicketName(data.ticketName || null);
            setLoadedHistoryId(activeOrderId);
            // La orden cargada confirma el bloqueo del marketplace (cubre recargas y otras entradas).
            useActiveOrderStore.getState().setOrderLock({ itemsLocked: orderItemsLocked(data), chargeBlocked: chargeBlockedLabel(data) });
          }
        } catch (err) {
          console.error("Error al cargar historial de orden:", err);
          if (!cancelled) toast.error('No se pudo recuperar la cuenta completa. No se puede cobrar un total incompleto.');
        }
      })();
    });
    return () => { cancelled = true; };
  }, [activeOrderId, roundsRevision]);

  // ── Edición de líneas de rondas anteriores (ya guardadas en la orden) ──────
  // El backend permite cambiar nota/cantidad y borrar una línea mientras la
  // orden NO esté pagada ni cerrada (PUT/DELETE /api/orders/items/:id, ver
  // orders.routes.js). Tras cada cambio recargamos `previousItems`: el
  // subtotal/total, el IVA y la pantalla de cliente se recalculan solos porque
  // todos derivan de ese estado. NOTA: agregar extras/modificadores a una línea
  // ya enviada NO está soportado por el backend; para eso se añade como línea
  // nueva en la "Nueva ronda".
  const reloadPreviousItems = React.useCallback(async () => {
    if (!activeOrderId) return;
    try {
      const data = await loadOrder(activeOrderId);
      setPreviousItems(data.items || []);
      setOrderDeliveryFee(Number(data.deliveryFee || 0));
      setOrderPromoDiscount(Number(data.promoDiscount || 0));
    } catch (err) {
      console.error("Error al recargar la orden:", err);
    }
  }, [activeOrderId]);

  // Autorización de supervisor para anular productos ya enviados a cocina
  // (cancel_items). `overrideItemRef` guarda la línea pendiente mientras el
  // ManagerOverrideModal pide el PIN; NO se limpia en onClose para que onSuccess
  // (que corre justo después del onClose del modal) todavía la lea.
  const [overrideOpen, setOverrideOpen] = useState(false);
  const overrideItemRef = React.useRef<any | null>(null);

  // Ejecuta el DELETE de una línea ya enviada + post-acciones (ticket de
  // anulación, recarga, toast). Si el backend lo rechaza por falta de permiso
  // (cancel_items), abre el modal de PIN de supervisor para autorizar en el
  // momento y reintenta con el override token (mismo patrón que el descuento).
  const performRemovePreviousItem = async (item: any) => {
    const label = item.menuItem?.name || item.name || "este producto";
    try {
      await api.delete(`/api/orders/items/${item.id}`);
    } catch (err: any) {
      const code = err?.response?.data?.code;
      if (code === "PERMISSION_REQUIRED") {
        // Sin permiso para anular enviado → pedir autorización de un gerente.
        overrideItemRef.current = item;
        setOverrideOpen(true);
        return;
      }
      hapticError();
      toast.error(err?.response?.data?.error || "No se pudo quitar el producto");
      return;
    }
    // UI primero: recargamos el historial para que la línea desaparezca al
    // instante y el cajero tenga feedback inmediato.
    await reloadPreviousItems();
    hapticSuccess();
    toast.success(`"${label}" anulado`);
    // Ticket de anulación a cocina en SEGUNDO PLANO (fire-and-forget): NO debe
    // bloquear el borrado. Con la impresora apagada/inalcanzable printVoidTicket
    // tarda hasta ~19s (timeout 6s × 3 reintentos, serializado por IP); cuando
    // corría con `await` antes del reload, en la APK la pantalla quedaba
    // "trabada" todo ese tiempo. printVoidTicket ya avisa por su cuenta si falla.
    void printVoidTicket(item);
  };

  const removePreviousItem = async (item: any) => {
    const label = item.menuItem?.name || item.name || "este producto";
    const ok = await confirmDialog({
      title: `¿Anular ${label}?`,
      message: "Se quita de la cuenta y cocina recibe un ticket de anulación.",
      confirmLabel: "Anular",
      danger: true,
    });
    if (ok) await performRemovePreviousItem(item);
  };

  // Quitar UN solo extra de un producto ya en la cuenta (aún no servido/cobrado).
  // No anula el producto: el backend resta el cobro del extra y recalcula totales.
  const removePreviousItemModifier = async (item: any, modRowId: string) => {
    const mod = (item.modifiers || []).find((m: any) => m.id === modRowId);
    const modLabel = mod?.modifier?.name || mod?.name || "extra";
    const label = item.menuItem?.name || item.name || "producto";
    if (await confirmDialog({ title: `¿Quitar ${modLabel}?`, message: `Se quita de ${label} y se descuenta de la cuenta.`, confirmLabel: "Quitar", danger: true })) {
      await performRemovePreviousItemModifier(item, modRowId, modLabel);
    }
  };

  // Ejecuta el DELETE del extra tras confirmar. Recarga el historial (rápido) y
  // recalcula totales; el backend ya descontó el cobro del extra.
  const performRemovePreviousItemModifier = async (item: any, modRowId: string, modLabel: string) => {
    try {
      await api.delete(`/api/orders/items/${item.id}/modifiers/${modRowId}`);
    } catch (err: any) {
      hapticError();
      toast.error(err?.response?.data?.error || "No se pudo quitar el extra");
      return;
    }
    await reloadPreviousItems();
    hapticSuccess();
    toast.success(`"${modLabel}" quitado`);
  };

  const changePreviousItemQty = async (item: any, delta: number) => {
    const nextQty = (item.quantity || 1) + delta;
    if (nextQty < 1) { await removePreviousItem(item); return; }
    try {
      await api.put(`/api/orders/items/${item.id}`, { quantity: nextQty });
      await reloadPreviousItems();
      hapticMedium();
    } catch (err: any) {
      hapticError();
      toast.error(err?.response?.data?.error || "No se pudo actualizar la cantidad");
    }
  };

  const updatePreviousItemNotes = async (item: any, notes: string) => {
    try {
      await api.put(`/api/orders/items/${item.id}`, { notes });
      await reloadPreviousItems();
      hapticSuccess();
    } catch (err: any) {
      hapticError();
      toast.error(err?.response?.data?.error || "No se pudo actualizar la nota");
    }
  };

  // Sugerencias de propina vienen de la config remota (tpvConfig.extra) si
  // están presentes; caso contrario default [10,15,20] por consistencia
  // con el printer service y el schema de Restaurant.
  const tpvConfig = useTpvConfig();

  const {
    getActiveTicket,
    changeItemQty,
    clearActiveItems,
    removeItem,
    updateTicket,
    setItemNotes,
    setEditingIndex,
  } = useTicketStore();

  const ticket = getActiveTicket();
  const hasItems = ticket.items.length > 0;
  // En tablet chica caben tres renglones: al agregar, la lista baja al nuevo.
  const listRef = React.useRef<HTMLDivElement>(null);
  const lineCountRef = React.useRef(ticket.items.length);
  React.useEffect(() => {
    if (ticket.items.length > lineCountRef.current) listRef.current?.scrollTo?.({ top: listRef.current.scrollHeight });
    lineCountRef.current = ticket.items.length;
  }, [ticket.items.length]);

  // Búsqueda del cliente por teléfono (debounce 400ms). Best-effort: si falla
  // la red no rompe el flujo de cobro. Sólo autocompleta campos vacíos para no
  // pisar lo que el cajero ya escribió.
  useEffect(() => {
    // Resets diferidos a microtask (ver impresoras): setCustomerHint síncrono
    // dentro del effect dispara set-state-in-effect en el lint.
    let cancelled = false;
    const clearHint = () => {
      queueMicrotask(() => { if (!cancelled) setCustomerHint(null); });
    };

    // DINE_IN no captura teléfono → no hay nada que buscar.
    if (ticket.type === "DINE_IN") {
      clearHint();
      lastLookupPhone.current = "";
      return () => { cancelled = true; };
    }
    const digits = (ticket.phone || "").replace(/\D/g, "");
    const key = digits.length > 10 ? digits.slice(-10) : digits;
    if (key.length < 7) {
      clearHint();
      lastLookupPhone.current = "";
      return () => { cancelled = true; };
    }
    if (key === lastLookupPhone.current) return () => { cancelled = true; };

    const handle = setTimeout(async () => {
      try {
        const { data } = await api.get("/api/customers/by-phone", { params: { phone: key } });
        lastLookupPhone.current = key;
        if (data?.found && data.customer) {
          const c = data.customer;
          setCustomerHint({ ordersCount: c.ordersCount ?? 0 });
          const cur = useTicketStore.getState().getActiveTicket();
          const patch: { name?: string; address?: string } = {};
          if (!cur.name?.trim() && c.name) patch.name = c.name;
          if (!cur.address?.trim() && c.address) patch.address = c.address;
          if (Object.keys(patch).length) useTicketStore.getState().updateTicket(patch);
        } else {
          setCustomerHint(null);
        }
      } catch {
        /* búsqueda best-effort: ignorar errores de red */
      }
    }, 400);
    return () => { cancelled = true; clearTimeout(handle); };
  }, [ticket.phone, ticket.type, ticket.id]);

  // Badge "cliente frecuente" reutilizado en TAKEOUT y DELIVERY.
  const customerHintBadge = customerHint && customerHint.ordersCount > 0 ? (
    <p className="px-1 text-[13px] text-success">
      Cliente frecuente · {customerHint.ordersCount} {customerHint.ordersCount === 1 ? "pedido" : "pedidos"}
    </p>
  ) : null;

  const historySubtotal = useMemo(() =>
    // Preferimos el subtotal real del backend (correcto para líneas por peso,
    // donde price es por kg y quantity=1); fallback a price×quantity legacy.
    previousItems.reduce((acc, item) => acc + (item.subtotal != null ? Number(item.subtotal) : item.price * item.quantity), 0),
  [previousItems]);

  const currentSubtotal = ticket.items.reduce((acc, item) => acc + item.subtotal, 0);
  const subtotal = currentSubtotal + historySubtotal;
  // El envío (DELIVERY) se suma al total igual que en el backend/recibo, para
  // que la pantalla refleje EXACTAMENTE lo que se cobra. Solo aplica si hay
  // orden cargada con items (si no, no hay envío que mostrar).
  const deliveryFee = previousItems.length > 0 ? orderDeliveryFee : 0;
  const total = subtotal - ticket.discount - (activeOrderId ? orderPromoDiscount : 0) + deliveryFee;
  // Desglose fiscal MX: los precios llevan IVA incluido y la base es lo que
  // realmente se cobra (con descuento y envío), igual que en el recibo.
  const ivaAmount = total - total / (1 + IVA_RATE);

  // ── Doble pantalla (pantalla de cliente) ──────────────────────────────
  // Empuja el carrito en vivo al segundo monitor. No-op si está apagado.
  const dualScreen = useDualScreen();
  const justCompletedRef = React.useRef(false);

  const cartSnapshot = useMemo<CartSnapshot>(() => {
    const lines = [
      // Rondas previas (modo extender orden)
      ...previousItems.map((it, idx) => ({
        id: `prev-${it.id ?? idx}`,
        name: it.name as string,
        qty: it.quantity as number,
        unitPrice: it.price as number,
        total: it.subtotal != null ? Number(it.subtotal) : (it.price as number) * (it.quantity as number),
        note: (it.notes as string) || undefined,
      })),
      // Ronda actual
      ...ticket.items.map((it, idx) => ({
        id: `cur-${it.menuItemId}-${idx}`,
        name: it.variantName ? `${it.name} (${it.variantName})` : it.name,
        qty: it.quantity,
        unitPrice: it.quantity > 0 ? it.subtotal / it.quantity : it.price,
        total: it.subtotal,
        note: it.notes || undefined,
      })),
    ];
    return {
      lines,
      subtotal,
      discount: ticket.discount,
      discountLabel: ticket.discount > 0 ? "Descuento" : undefined,
      total,
      currency: "MXN",
    };
  }, [previousItems, ticket.items, ticket.discount, subtotal, total]);

  useEffect(() => {
    if (!dualScreen.enabled) return;
    // Tras un cobro, ignorar el primer "carrito vacío" para que la pantalla
    // de gracias no desaparezca de inmediato (se mantiene hasta la próxima venta).
    if (cartSnapshot.lines.length === 0 && justCompletedRef.current) {
      justCompletedRef.current = false;
      return;
    }
    dualScreen.pushCart(cartSnapshot);
  }, [cartSnapshot, dualScreen]);

  // Config de comanda — header/footer/toggles cargados desde admin.
  // Se pasa al builder en cada printKitchenTickets; si aún no terminó
  // de cargar, el builder usa los defaults históricos.
  const { kitchenConfig } = useKitchenConfig();
  // Config del recibo CASHIER (identidad del negocio + tipografía). Antes el
  // checkout imprimía el recibo SIN estos datos (negocio en blanco); ahora se
  // pasan igual que en reimpresión/split.
  const { config: receiptConfig } = useFullTicketConfig();
  const { businessName, businessFooter, terminalName } = useReceiptIdentity();

  const { printers } = usePrinters();

  // Convierte CartItem[] del store al shape genérico de printer-tcp.
  // Conserva seatNumber para el split por comensal en la impresión y
  // resuelve printerGroupIds — override item-level si existe, default
  // heredado de la categoría si no. El dispatcher usa este array para
  // enrutar la comanda a las impresoras correctas.
  const buildTicketItems = (): TicketItem[] =>
    ticket.items.map((it) => {
      const raw = it as unknown as {
        printerGroups?: Array<{ printerGroup?: { id: string } }>;
        category?: { printerGroups?: Array<{ printerGroup?: { id: string } }> };
      };
      const itemOverride = (raw.printerGroups ?? [])
        .map((m) => m.printerGroup?.id)
        .filter((id): id is string => Boolean(id));
      const categoryDefault = (raw.category?.printerGroups ?? [])
        .map((m) => m.printerGroup?.id)
        .filter((id): id is string => Boolean(id));
      const printerGroupIds = itemOverride.length > 0 ? itemOverride : categoryDefault;
      return {
        name: it.name,
        quantity: it.quantity,
        weightKg: it.weightKg ?? null,
        unit: it.unit ?? null,
        price: it.price,
        notes: it.notes,
        seatNumber: it.seatNumber ?? null,
        printerGroupIds,
        kitchenDetail: comboKitchenDetail(it),
        // Partes del combo (si lo es) para que la comanda las rutee cada una a
        // su estación. [] en productos normales → se imprime como una línea.
        comboParts: comboPartsFromCartItem(it),
        modifiers: quantityModifierSummary(it).map((m) => ({ name: m.name, priceAdd: m.priceAdd })),
      };
    });

  // Payload de items para POST /tpv y /:id/items. Usa el builder compartido
  // (mismo shape que el guardado automático al imprimir cuenta). La variante
  // single-select (item.variantId) y las variantes/complementos prefijados en
  // los modificadores se separan dentro del helper. El precio nunca se manda:
  // el backend lo re-lee del catálogo.
  const buildItemsPayload = () => buildOrderItemsPayload(ticket.items);
  const localOrderOptions = () => ({ localOrder: {
    items: localItemsFromCart(ticket.items),
    expectedTotal: total,
    table: ticket.tableId ? { id: ticket.tableId, name: ticket.tableName || ticket.table } : null,
  } });

  // Imprime el ticket de cocina de ANULACIÓN para un producto que se quita de
  // una orden ya enviada — avisa a cocina que ese platillo ya no va. Best-effort:
  // si falla la impresión solo se avisa. Resuelve la estación igual que el envío
  // normal (override del item → default de la categoría → fallback KITCHEN/BAR).
  const printVoidTicket = async (item: any) => {
    const itemOverride = (item.menuItem?.printerGroups ?? [])
      .map((m: any) => m.printerGroup?.id)
      .filter((id: unknown): id is string => Boolean(id));
    const categoryDefault = (item.menuItem?.category?.printerGroups ?? [])
      .map((m: any) => m.printerGroup?.id)
      .filter((id: unknown): id is string => Boolean(id));
    const voidItem: TicketItem = {
      name: item.menuItem?.name || item.name || "Producto",
      quantity: item.quantity ?? 1,
      price: item.price ?? 0,
      notes: item.notes || null,
      seatNumber: item.seatNumber ?? null,
      printerGroupIds: itemOverride.length > 0 ? itemOverride : categoryDefault,
      // Si el item anulado es un combo, la anulación también se explota por
      // estación: cada área recibe el aviso de cancelar SU parte.
      comboParts: comboPartsFromOrderItem(item),
      modifiers: (item.modifiers || []).map((m: any) => ({
        name: m.name || m.modifier?.name || "",
        priceAdd: Number(m.modifier?.priceAdd ?? m.priceAdd ?? 0),
      })),
    };
    try {
      await printKitchenTickets(printers, {
        orderNumber: activeOrderNumber ?? (activeOrderId ? String(activeOrderId).slice(-6) : null),
        orderType: ticket.type ?? null,
        tableNumber: ticket.tableName || ticket.table || null,
        customerName: ticket.name ?? null,
        items: [voidItem],
        isCancel: true,
        config: kitchenConfig ?? undefined,
      });
    } catch {
      toast.warning("Artículo anulado, pero no se pudo imprimir el ticket de anulación");
    }
  };

  // Persiste en el backend los datos del cliente editados sobre una orden ya
  // existente (nombre/teléfono/dirección). El POST /:id/items solo manda los
  // productos, así que sin esto las ediciones se quedaban en el store local y
  // se perdían al recargar el ticket. customerName/Phone se mandan siempre
  // (hacen round-trip de lo cargado en DINE_IN); la dirección solo en DELIVERY.
  const persistOrderDetails = (orderId: string) => {
    const payload: Record<string, string | null> = {
      customerName: ticket.name?.trim() ? ticket.name.trim() : null,
      customerPhone: ticket.phone?.trim() ? ticket.phone.trim() : null,
    };
    if (ticket.type === "DELIVERY") {
      payload.deliveryAddress = ticket.address?.trim() ? ticket.address.trim() : null;
    }
    return apiOrQueue("order", "PUT", `/api/orders/${orderId}/details`, payload);
  };

  const handleSendToKitchen = async () => {
    // Guarda de re-entrada: sin esto un doble-tap dispara dos POST de la misma
    // ronda → items duplicados en la cuenta. El botón usa `disabled={processing}`
    // pero este handler nunca prendía la bandera, así que el disabled no servía.
    if (processing) return;
    setProcessing(true);
    try {
    if (ticket.items.length === 0) {
      if (activeOrderId) {
        // Cuenta existente sin productos nuevos: no hay ronda que agregar,
        // pero el cajero pudo haber editado los datos del cliente. Los
        // persistimos antes de cerrar para que "Guardar" sí los guarde.
        const detailsRes = await persistOrderDetails(activeOrderId);
        if (!detailsRes.ok) {
          toast.error("No se pudieron guardar los datos: " + (detailsRes.error || ""));
          hapticError();
          return;
        }
        toast.success(
          detailsRes.queued
            ? "Datos en cola · se guardarán al volver la red"
            : "Datos del ticket guardados",
        );
        clearActiveItems();
        clearActiveOrder();
        setPreviousItems([]); setOrderDeliveryFee(0);
        updateTicket({
          tableId: "",
          tableName: "",
          table: "",
          numberOfGuests: null,
          activeSeat: null,
          name: "",
          address: "",
          phone: "",
          discount: 0,
        });
        router.replace("/pos/order-type");
        return;
      }
      toast.error("El ticket está vacío");
      hapticError();
      return;
    }
    hapticMedium();

    try {
      const itemsPayload = buildItemsPayload();

      let order;
      let queued = false;
      if (activeOrderId) {
        // Mesa ya tiene orden abierta — agregar ronda.
        const res = await apiOrQueue("order", "POST", `/api/orders/${activeOrderId}/items`, { items: itemsPayload }, localOrderOptions());
        if (!res.ok) throw new Error(res.error || "fallo desconocido");
        queued = res.queued;
        order = res.data;
        // Sincronizar historial local
        if (!queued) { setPreviousItems(order?.items || []); setOrderDeliveryFee(Number(order?.deliveryFee || 0)); }
        // Persistir también cualquier edición de los datos del cliente sobre
        // la orden ya existente (el POST de items no los incluye). Best-effort:
        // los productos ya quedaron guardados, así que un fallo aquí solo se
        // avisa sin abortar la ronda.
        const detailsRes = await persistOrderDetails(activeOrderId);
        if (!detailsRes.ok) {
          toast.warning("Ronda guardada, pero no se pudieron actualizar los datos del cliente");
        }
      } else {
        // Orden nueva. Si la mesa resulta tener YA una cuenta abierta que el
        // operador no veía, el backend responde 409 (en vez de encimar en
        // silencio): preguntamos si agregar a esa cuenta o cancelar.
        const orderData = {
          orderType: ticket.type,
          items: itemsPayload,
          tableId: ticket.tableId || null,
          numberOfGuests: ticket.numberOfGuests ?? null,
          customerName: ticket.name || "Publico General",
          customerPhone: ticket.phone || null,
          subtotal: currentSubtotal,
          discount: ticket.discount,
          discountReason: ticket.discountReason,
          total: currentSubtotal - ticket.discount,
        };
        let res = await apiOrQueue("order", "POST", "/api/orders/tpv", orderData, localOrderOptions());

        if (
          !res.ok &&
          res.status === 409 &&
          res.conflict?.code === "TABLE_HAS_OPEN_TAB"
        ) {
          // La mesa ya tiene una cuenta abierta. NO encimamos: confirmamos.
          const ex = res.conflict.existingOrder || {};
          const mesa = ticket.tableName || ticket.table || "";
          const proceed = await confirmDialog({
            title: `${mesa || "La mesa"} ya tiene una cuenta abierta`,
            message: `Es la #${ex.orderNumber ?? ""}${ex.total != null ? ` por ${money(ex.total)}` : ""}. ¿Agregas estos productos a esa cuenta?`,
            confirmLabel: "Agregar",
          });
          if (!proceed) {
            toast.info("Operación cancelada — la cuenta existente no se tocó");
            return;
          }
          // Confirmado: agregar la ronda a la cuenta existente.
          res = await apiOrQueue(
            "order",
            "POST",
            `/api/orders/${ex.id}/items`,
            { items: itemsPayload },
            localOrderOptions(),
          );
          if (!res.ok) throw new Error(res.error || "fallo desconocido");
          queued = res.queued;
          order = res.data;
          setActiveOrder(ex.id, ticket.tableId, ex.orderNumber ?? null);
          if (!queued) { setPreviousItems(order?.items || []); setOrderDeliveryFee(Number(order?.deliveryFee || 0)); }
        } else {
          if (!res.ok) throw new Error(res.error || "fallo desconocido");
          queued = res.queued;
          order = res.data;
          // Guardar el id para que la siguiente ronda ya conozca la orden.
          if (order?.id && ticket.tableId) {
            setActiveOrder(order.id, ticket.tableId, order.orderNumber ?? null);
          }
          if (!queued) { setPreviousItems(order?.items || []); setOrderDeliveryFee(Number(order?.deliveryFee || 0)); }
        }
      }

      toast.success(queued ? "Pedido en cola · se enviara al volver la red" : "Pedido enviado a cocina");
      const printItems = buildTicketItems();
      const ticketContext = {
        orderNumber: order?.orderNumber || (queued ? "OFFLINE" : null),
        orderType:   ticket.type ?? null,
        tableNumber: ticket.tableName || ticket.table || null,
        customerName: ticket.name ?? null,
      };

      // VELOCIDAD: la comanda de cocina NO debe bloquear el "Guardar". El pedido
      // ya quedó persistido en el backend (POST de arriba); imprimir es un efecto
      // secundario por LAN que puede tardar segundos —y hasta ~18s si una
      // impresora está apagada/inalcanzable (timeout 6s × reintentos en
      // printer-tcp)—. Antes se hacía `await` aquí, así que la pantalla se quedaba
      // "guardando" hasta que la impresora respondiera. Lo disparamos en segundo
      // plano: navegamos de inmediato y los toasts de éxito/fallo llegan cuando
      // termine. El snapshot (printItems/ticketContext) ya se capturó arriba, así
      // que limpiar el ticket y navegar no afecta lo que se imprime, y la promesa
      // sobrevive al desmontaje del componente (printKitchenTickets es de módulo).
      void (async () => {
        try {
          const printResult = await printKitchenTickets(printers, {
            ...ticketContext,
            items: printItems,
            config: kitchenConfig ?? undefined,
          });
          if (printResult.failed.length > 0) {
            toast.warning(
              `Pedido guardado, pero la comanda no se imprimió: ${
                printResult.failed[0]?.error || "No hay una impresora disponible"
              }`,
            );
          } else {
            toast.success(
              `Comanda impresa en ${printResult.ok} impresora${printResult.ok === 1 ? "" : "s"}`,
            );
          }
        } catch (printError) {
          const message =
            printError instanceof Error ? printError.message : "Error de impresion";
          toast.warning(`Pedido guardado, pero la comanda no se imprimió: ${message}`);
        }
      })();

      clearActiveItems();
      clearActiveOrder();
      setPreviousItems([]); setOrderDeliveryFee(0);
      updateTicket({
        tableId: "",
        tableName: "",
        table: "",
        numberOfGuests: null,
        activeSeat: null,
        name: "",
        address: "",
        phone: "",
        discount: 0,
      });

      // Tras guardar, volver a la pantalla de tipo de pedido para arrancar la
      // siguiente venta en limpio (en vez de quedarse en el ticket abierto).
      router.replace("/pos/order-type");
    } catch (error: any) {
      toast.error("Error al enviar pedido: " + (error.response?.data?.error || error.message));
    }
    } finally {
      setProcessing(false);
    }
  };

  // Recibo del último cobro, para la pantalla de cambio.
  const printPaidReceiptRef = React.useRef<
    (() => Promise<{ ok: number; failed: Array<{ name: string; error: string }> }>) | null
  >(null);
  const handlePrintPaidReceipt = async () => {
    const res = await printPaidReceiptRef.current?.();
    if (!res || (res.ok > 0 && res.failed.length === 0)) return;
    const reason = res.failed[0]?.error || "no hay impresora de caja activa";
    toast.error("No se pudo imprimir el ticket: " + reason);
    throw new Error(reason);
  };

  // Deja el ticket en blanco para la siguiente venta.
  const resetTicket = () => {
    clearActiveItems();
    clearActiveOrder();
    setPreviousItems([]); setOrderDeliveryFee(0);
    updateTicket({ name: "", address: "", phone: "", discount: 0 });
  };

  // null = el cobro no se registró (ya se avisó por qué).
  const handleProcessPayment = async ({
    method, tip, driverId, printReceipt, account, payments, split, overrideToken,
  }: PaymentCharge): Promise<PaymentResult | null> => {
    if (!historyReady || (ticket.items.length === 0 && previousItems.length === 0)) return null;
    if (processing) return null; // evita doble cobro / ronda duplicada por doble-tap
    setProcessing(true);
    try {
      // Cobro "a cuenta de empleado": la orden se crea SIN pagar y se cierra con
      // POST /:id/charge-to-employee (aplica el descuento de empleado y genera el
      // cargo de su raya). Requiere conexión y un empleado seleccionado.
      let discountReason = ticket.discountReason;
      if (ticket.discount > 0 && (!discountReason || discountReason.trim().length < 5)) {
        const reason = await requestControlText("Motivo del descuento de este ticket:");
        if (!reason) return null;
        discountReason = reason;
        updateTicket({ discountReason: reason });
      }
      const isEmployeeAccount = method === "EMPLOYEE_ACCOUNT";
      if (isEmployeeAccount) {
        if (!account?.employeeId) { toast.error("Selecciona un empleado"); return null; }
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          toast.error("El cobro a cuenta de empleado requiere conexión");
          return null;
        }
      }
      // Autorizado con PIN: el permiso viaja en cada paso de ESTE cobro y ninguno
      // puede quedarse en cola (el permiso caduca).
      const authorized = { overrideToken };
      if (overrideToken !== undefined && typeof navigator !== "undefined" && !navigator.onLine) {
        toast.error("La cortesía autorizada con PIN requiere conexión");
        return null;
      }
      const tipAmount = tip?.amount ?? 0;
      // Datos del cliente plegados en el propio cobro: antes iban en un
      // PUT /details aparte ANTES del pago (un salto de red extra en el camino
      // crítico, peor en cuentas grandes). Ahora viajan en el body de
      // PUT /payment y el backend los persiste en la misma actualización que
      // cierra la orden. (El cargo a cuenta de empleado no cierra por /payment:
      // ahí los datos se guardan aparte, ver más abajo.)
      const detailsPayload: Record<string, string | null> = {
        customerName: ticket.name?.trim() ? ticket.name.trim() : null,
        customerPhone: ticket.phone?.trim() ? ticket.phone.trim() : null,
        ...(ticket.type === "DELIVERY"
          ? { deliveryAddress: ticket.address?.trim() ? ticket.address.trim() : null, ...(driverId ? { deliveryDriverId: driverId } : {}) }
          : {}),
      };
      // Cobro mixto: cuando llegan renglones por método, el cobro manda
      // `{ payments, tip }` y la orden queda MIXED; el servidor re-valida el
      // cuadre. Sin renglones, sigue el método único de siempre.
      const isMixed = method === "MIXED" && Array.isArray(payments) && payments.length > 0;
      const tipPayload = isMixed || tipAmount > 0 ? { tip: tipAmount } : {};
      const payBody: Record<string, unknown> = {
        ...(isMixed ? { payments } : { paymentMethod: method }),
        ...tipPayload,
        ...detailsPayload,
      };
      const itemsPayload = buildItemsPayload();
      const printItems = buildTicketItems();

      let order: any = null;
      let queued = false;
      if (activeOrderId) {
        // Los datos del cliente ya NO se persisten con un PUT /details aparte
        // antes del cobro: viajan en el body de PUT /payment (detailsPayload).
        // Y se eliminó la recarga completa (GET /:id) que se hacía solo para
        // armar el recibo — escalaba con el tamaño de la cuenta. Los totales
        // del recibo salen de la respuesta de /payment (ya traen promos) y los
        // items, del estado local (previousItems + printItems).

        // 1. Ronda nueva (si hay) — debe aplicarse antes del descuento/pago.
        if (itemsPayload.length > 0) {
          const addRes = await apiOrQueue<any>(
            "order",
            "POST",
            `/api/orders/${activeOrderId}/items`,
            { items: itemsPayload },
            { ...localOrderOptions(), ...authorized },
          );
          if (!addRes.ok) {
            toast.error("Error al enviar ronda: " + (addRes.error || ""));
            return null;
          }
          queued = queued || addRes.queued;
          order = addRes.data;
        }

        // 2. Descuento — solo si hay uno (ahorra un round-trip en el caso común
        // de cobro sin descuento). Va después de los items.
        if (ticket.discount > 0) {
          const discountRes = await apiOrQueue<any>(
            "order",
            "PUT",
            `/api/orders/${activeOrderId}/discount`,
            { type: "fixed", value: ticket.discount, reason: discountReason },
            authorized,
          );
          if (!discountRes.ok) {
            toast.error("No se pudo guardar el descuento: " + (discountRes.error || ""));
            return null;
          }
          queued = queued || discountRes.queued;
          if (discountRes.data) order = { ...order, ...discountRes.data };
        }
      } else {
        // 2. Si no hay activeOrderId, creamos la orden completa normalmente
        const orderData = {
          orderType: ticket.type,
          ...(ticket.type === "DELIVERY" && driverId ? { deliveryDriverId: driverId } : {}),
          items: itemsPayload,
          tableId: ticket.tableId || null,
          numberOfGuests: ticket.numberOfGuests ?? null,
          customerName: ticket.name || "Publico General",
          customerPhone: ticket.phone || null,
          deliveryAddress: ticket.type === "DELIVERY" ? (ticket.address || null) : null,
          subtotal,
          discount: ticket.discount,
          discountReason,
          total: total + tipAmount,
          // A cuenta de empleado: crear SIN pagar (el charge-to-employee la cierra
          // aplicando el descuento). Marcarla PAID aquí la dejaría con el método
          // pero sin el cargo ni el descuento.
          paymentMethod: isEmployeeAccount ? "PENDING" : method,
          status: isEmployeeAccount ? "CONFIRMED" : "DELIVERED",
          // Cobro mixto al crear-y-pagar: el backend valida el cuadre y crea un
          // payment_transactions por método dentro de la misma transacción.
          ...(isMixed ? { payments } : {}),
          ...tipPayload,
        };
        const createRes = await apiOrQueue<any>("order", "POST", "/api/orders/tpv", orderData, { ...localOrderOptions(), ...authorized });

        if (
          !createRes.ok &&
          createRes.status === 409 &&
          createRes.conflict?.code === "TABLE_HAS_OPEN_TAB"
        ) {
          // La mesa ya tenía una cuenta abierta que el operador no veía (status
          // de mesa desfasado / lookup offline). NO la encimamos en silencio ni
          // creamos una 2ª orden: confirmamos y, si acepta, agregamos estos
          // productos a ESA cuenta y cobramos el total junto.
          const ex = createRes.conflict.existingOrder || {};
          const mesa = ticket.tableName || ticket.table || "";
          const proceed = await confirmDialog({
            title: `${mesa || "La mesa"} ya tiene una cuenta abierta`,
            message: `Es la #${ex.orderNumber ?? ""}${ex.total != null ? ` por ${money(ex.total)}` : ""}. ¿Agregas estos productos y la cobras completa?`,
            confirmLabel: "Agregar y cobrar",
          });
          if (!proceed) {
            toast.info("Cobro cancelado — la cuenta existente no se tocó");
            return null;
          }
          const addRes = await apiOrQueue<any>(
            "order",
            "POST",
            `/api/orders/${ex.id}/items`,
            { items: itemsPayload },
            { ...localOrderOptions(), ...authorized },
          );
          if (!addRes.ok) {
            toast.error("Error al agregar a la cuenta: " + (addRes.error || ""));
            return null;
          }
          if (ticket.discount > 0) {
            const discRes = await apiOrQueue<any>(
              "order",
              "PUT",
              `/api/orders/${ex.id}/discount`,
              { type: "fixed", value: ticket.discount, reason: discountReason },
              authorized,
            );
            if (!discRes.ok) {
              toast.error("No se pudo guardar el descuento: " + (discRes.error || ""));
              return null;
            }
          }
          queued = queued || addRes.queued;
          // payableOrderId se resuelve a ex.id vía order?.id → el PUT /payment
          // de abajo cobra la cuenta completa.
          order = addRes.data || { id: ex.id, orderNumber: ex.orderNumber };
          setActiveOrder(ex.id, ticket.tableId, ex.orderNumber ?? null);
        } else {
          if (!createRes.ok) {
            toast.error("Error al crear orden: " + (createRes.error || ""));
            return null;
          }
          queued = queued || createRes.queued;
          order = createRes.data;
        }
      }

      const payableOrderId = activeOrderId || order?.id;

      if (isEmployeeAccount) {
        // El cobro a cuenta cierra por /charge-to-employee, no por /payment, así
        // que los datos del cliente editados sobre una cuenta ya abierta no
        // viajan en el cobro: se persisten aquí aparte (best-effort).
        if (activeOrderId) await persistOrderDetails(activeOrderId).catch(() => {});
        // El cargo a cuenta no se encola: necesita la orden ya creada en el
        // servidor para aplicar el descuento y generar el EmployeeCharge.
        if (!payableOrderId || queued) {
          toast.error("No se pudo cargar a cuenta (sin conexión o sin orden)");
          return null;
        }
        try {
          const { data } = await api.post(`/api/orders/${payableOrderId}/charge-to-employee`, {
            employeeId: account!.employeeId,
            discountPct: account!.discountPct,
          });
          if (data?.order) order = { ...order, ...data.order };
        } catch (e: any) {
          toast.error("No se pudo cargar a cuenta: " + (e?.response?.data?.error || e?.message || "fallo"));
          return null;
        }
      } else {
        // El create de orden nueva ya marca PAID cuando manda status=DELIVERED +
        // paymentMethod (paidOnCreate). En ese caso el PUT /payment es redundante
        // → lo saltamos. El backend también libera la mesa en paidOnCreate.
        const alreadyPaidOnCreate =
          !activeOrderId && order?.paymentStatus === "PAID";
        if (payableOrderId && !alreadyPaidOnCreate) {
          const payRes = await apiOrQueue<any>(
            "payment",
            "PUT",
            `/api/orders/${payableOrderId}/payment`,
            payBody,
            authorized,
          );
          if (!payRes.ok) {
            toast.error("Error al cobrar: " + (payRes.error || ""));
            return null;
          }
          queued = queued || payRes.queued;
          if (payRes.data) order = { ...order, ...payRes.data };
        }
      }

      // BUG-24: asignar repartidor inmediatamente después del cobro DELIVERY.
      if (ticket.type === "DELIVERY" && driverId && order?.id && !queued) {
        try {
          await api.put("/api/delivery/assign", { orderId: order.id, driverId });
        } catch (assignErr: any) {
          toast.warning(
            "Cobro OK, pero falló asignar repartidor: " +
            (assignErr?.response?.data?.error || assignErr?.message || "Error desconocido"),
          );
        }
      }

      hapticSuccess();

      // Doble pantalla: mostrar agradecimiento en la pantalla de cliente. Usa el
      // total del servidor cuando exista (ya incluye promos 3x2 que el TPV no
      // calcula local), + propina; offline cae al total local.
      justCompletedRef.current = true;
      const srvTotalForScreen = Number(order?.total);
      const displayTotal =
        (!queued && Number.isFinite(srvTotalForScreen) ? srvTotalForScreen : total) + tipAmount;
      dualScreen.completeSale({ total: displayTotal });

      // Capturar contexto y armar el recibo ANTES de limpiar el ticket activo
      // (el botón "Imprimir ticket" del toast los usa después del reset).
      const ticketContext = {
        orderNumber: order?.orderNumber ?? activeOrderNumber ?? null,
        orderType:   ticket.type ?? null,
        tableNumber: ticket.tableName || ticket.table || null,
        // ticketName (el "Renombrar" de la cuenta) tiene prioridad sobre el
        // nombre del cliente, igual que en el listado de tickets abiertos.
        customerName: order?.ticketName || ticket.name || null,
        customerPhone: ticket.phone ?? null,
      };
      // Totales del RECIBO: cuando hay respuesta del servidor (no encolado), el
      // total/subtotal/descuentos son la VERDAD del servidor — que ya aplicó las
      // promos por cantidad (3x2 etc.) que el TPV no calcula localmente. Sin
      // esto, el recibo imprimiría el total sin promo aunque la orden se haya
      // registrado con ella (ticket dice $300, sistema cobró $200). Offline /
      // encolado cae al cálculo local (la promo se reflejará al reimprimir desde
      // el ticket guardado una vez sincronizado). El tip lo suma el TPV: el
      // total del servidor no lo incluye.
      const srvSubtotal = Number(order?.subtotal);
      const srvTotal = Number(order?.total);
      const srvDiscount = Number(order?.discount);
      const srvPromo = Number(order?.promoDiscount);
      // El envío también lo trae el servidor en el total; se desglosa aparte en
      // el recibo. Misma fuente que el total para que la aritmética cuadre.
      const srvDelivery = Number(order?.deliveryFee);
      const useServerTotals = !queued && order != null && Number.isFinite(srvTotal);
      const totals = {
        subtotal: useServerTotals && Number.isFinite(srvSubtotal) ? srvSubtotal : subtotal,
        discount: useServerTotals && Number.isFinite(srvDiscount) ? srvDiscount : ticket.discount,
        promoDiscount: useServerTotals && Number.isFinite(srvPromo) ? srvPromo : orderPromoDiscount,
        // El envío ya está dentro del total (server o local). Se pasa aparte
        // para que el recibo lo DESGLOSE como renglón "Envío:" y ajuste la base
        // de IVA — no se re-suma. Misma fuente que el total elegido.
        deliveryFee: useServerTotals && Number.isFinite(srvDelivery) ? srvDelivery : deliveryFee,
        total: (useServerTotals ? srvTotal : total) + tipAmount,
        paymentMethod: method,
        // Cobro mixto: el recibo imprime el desglose por método bajo "Pago".
        paymentBreakdown: isMixed ? payments : undefined,
        tip: tipAmount,
        paid: true, // el recibo se imprime al cobrar → orden pagada
      };
      const guests = ticket.numberOfGuests ?? 0;
      const isDineInSplit = ticket.type === "DINE_IN" && guests >= 2;
      const receiptItems = order?.items
        ? orderItemsToTicketItems(order.items)
        : [...orderItemsToTicketItems(previousItems), ...printItems];
      const receiptIdentity = buildReceiptIdentityFields(
        receiptConfig,
        { businessName, businessFooter },
        null,
        ticketContext.orderNumber ? String(ticketContext.orderNumber) : null,
      );
      const receiptExtras = {
        numberOfGuests: ticket.numberOfGuests ?? null,
        cashierName: employee?.name || null,
        terminalName: terminalName || null,
      };

      // El recibo de cuenta solo se imprime si el cajero activó el toggle
      // "Imprimir ticket" en la pantalla de cobro (default apagado). La comanda
      // de cocina no depende de esto (va sola más abajo si hay items nuevos).
      const receipt = { ...receiptIdentity, ...ticketContext, ...totals, ...receiptExtras, items: receiptItems };
      // Se guarda para poder imprimirlo desde la pantalla de cambio, cuando el
      // ticket ya se limpió.
      printPaidReceiptRef.current = () => {
        if (split?.kind === "EQUAL") return printEqualSplitReceipts(printers, receipt, split.amounts.length, split);
        if (split) return printSplitReceipts(printers, receipt, split.amounts.length, split);
        return isDineInSplit
          ? printSplitReceipts(printers, receipt, guests)
          : printCustomerReceipt(printers, receipt);
      };
      if (printReceipt) void handlePrintPaidReceipt().catch(() => {});

      if (!isEmployeeAccount) openDrawerForCash(printers, method, payments);

      if (queued) toast.success("Cobro en cola · se registrará al volver la red");
      // En efectivo ya lo dice la pantalla de cambio.
      else if (method !== "CASH") toast.success("Cobro procesado");

      // Limpieza post-pago — reset completo para que la próxima venta
      // arranque en limpio (items, orden activa, rondas, cliente y descuento).
      resetTicket();

      // Comanda de cocina (solo si había items nuevos) — sigue automática.
      if (printItems.length > 0) {
        printKitchenTickets(printers, { ...ticketContext, items: printItems, config: kitchenConfig ?? undefined })
          .catch(() => { /* silencio */ });
      }
      return { total: totals.total };
    } catch (error: any) {
      toast.error("Error al cobrar: " + (error.response?.data?.error || error.message));
      return null;
    } finally {
      setProcessing(false);
    }
  };

  // Helper para convertir items de la orden del backend al formato de ticket
  const orderItemsToTicketItems = (items: any[]): TicketItem[] => {
    return items.map(it => ({
      name: it.menuItem?.name || it.name,
      ...receiptItemPricing(it),
      notes: it.notes,
      seatNumber: it.seatNumber ?? null,
      kitchenDetail: comboKitchenDetail(it.menuItem),
      comboParts: comboPartsFromOrderItem(it),
      modifiers: (it.modifiers || []).map((m: any) => ({ name: m.name || m.modifier?.name, priceAdd: m.priceAdd || m.modifier?.priceAdd })),
    }));
  };

  const handleOpenPayment = () => {
    if (!historyReady) { toast.error('Espera a recuperar la cuenta completa'); return; }
    if (ticket.items.length === 0 && previousItems.length === 0) {
      toast.error("El ticket está vacío");
      return;
    }
    setShowPayment(true);
  };

  // Limpiar ticket = empezar de cero. Además de los items, suelta la orden
  // activa (activeOrderId) y las rondas anteriores cargadas; si no, el
  // subtotal "fantasma" y la orden del backend seguían pegados y la próxima
  // venta se metía a la misma orden.
  const handleClearTicket = async () => {
    // Vaciar el ticket es destructivo (borra la comanda en construcción).
    // Si hay algo cargado, pedir confirmación para evitar perderlo por un
    // tap accidental en el basurero.
    const hasSomething = ticket.items.length > 0 || previousItems.length > 0;
    if (hasSomething && !(await confirmDialog({
      title: "¿Vaciar el ticket?",
      message: activeOrderId
        ? "Se descartan los productos nuevos. La cuenta guardada no cambia."
        : "Se quitan todos los productos.",
      confirmLabel: "Vaciar",
      danger: true,
    }))) return;
    clearActiveItems();
    clearActiveOrder();
    setPreviousItems([]); setOrderDeliveryFee(0);
    updateTicket({ name: "", phone: "", address: "", discount: 0 });
    hapticMedium();
  };

  // Cobrable cuando hay items en la ronda nueva (ticket.items) O en el
  // historial cargado de una orden abierta (previousItems). Antes el botón
  // "Cobrar" solo miraba ticket.items, así que al cargar un ticket abierto
  // (ronda nueva vacía) quedaba deshabilitado y el tap no abría nada — aunque
  // handleOpenPayment sí permitía cobrar previousItems. Ahora ambos coinciden.
  const cartHasItems = ticket.items.length > 0 || previousItems.length > 0;

  return (
    <aside
      className="relative z-20 flex h-full min-h-0 w-full flex-col overflow-hidden bg-surf-0 text-tx-pri"
    >
      <div className="flex shrink-0 flex-col gap-2 border-b border-bd p-3">
        <OrderTypeToggle
          active={ticket.type}
          // Marketplace: el tipo (domicilio/recoger) lo eligió el cliente; solo se muestra el suyo.
          onChange={(type) => { if (!itemsLocked) updateTicket({ type }); }}
          allowedTypes={itemsLocked ? [ticket.type] : tpvConfig.allowedOrderTypes}
        />
        {activeOrderId && (
          <h2 className="truncate px-1 text-[15px] font-semibold">
            Cuenta {activeOrderNumber ? `#${String(activeOrderNumber).replace(/^#/, "")}` : "abierta"}{activeTicketName && ` · ${activeTicketName}`}
          </h2>
        )}

        <div className="flex gap-2">
          {ticket.type === "DINE_IN" ? (
            <button
              type="button"
              onClick={() => setEditingGuests(true)}
              className="flex h-[48px] min-w-0 flex-1 items-center gap-2 rounded-md border border-bd-strong bg-surf-2 px-3 text-left active:bg-surf-hover"
              aria-label="Cambiar número de personas"
            >
              <Armchair size={18} className="shrink-0 text-tx-sec" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-[16px] font-semibold">{ticket.tableName || ticket.table || "Sin mesa"}</span>
              <span className="shrink-0 text-[14px] text-tx-sec">
                {(ticket.numberOfGuests ?? 0) > 1 ? `${ticket.numberOfGuests} personas` : "1 persona"}
              </span>
            </button>
          ) : (
            <TicketField icon={User} label="Nombre del cliente" placeholder="Cliente" value={ticket.name} onChange={(name) => updateTicket({ name })} />
          )}
          {ticket.type !== "DINE_IN" && (
            <TicketField
              icon={Phone} label="Teléfono del cliente" placeholder="Teléfono" inputMode="tel" value={ticket.phone}
              required={ticket.type === "DELIVERY"} onChange={(phone) => updateTicket({ phone })}
            />
          )}
          <TouchButton onClick={() => void handleClearTicket()} aria-label="Vaciar ticket" disabled={!cartHasItems && !activeOrderId} className="flex w-[48px] shrink-0 items-center justify-center">
            <Trash2 size={18} aria-hidden />
          </TouchButton>
        </div>
        {ticket.type === "DELIVERY" && (
          <TicketField icon={MapPin} label="Dirección de entrega" placeholder="Dirección de entrega" required value={ticket.address} onChange={(address) => updateTicket({ address })} />
        )}
        {ticket.type !== "DINE_IN" && customerHintBadge}
      </div>

      {/* LISTA DE ITEMS — área scrollable que ocupa lo que sobre entre
          header y bloque de totales/acciones (siempre fijo abajo). */}
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3">
        {itemsLocked && (
          <p role="note" className="my-2 rounded-md border border-bd-strong bg-surf-2 px-3 py-2 text-[14px]">
            Pedido del marketplace: solo lectura. Sus productos los fijó la compra del cliente.
          </p>
        )}
        {/* Historial de rondas anteriores si existe activeOrderId */}
        {previousItems.length > 0 && (
          <div>
            <h3 className="pt-3 text-[14px] font-semibold text-tx-sec">Ya enviado a cocina</h3>
            {/* Rondas anteriores: editables (nota, cantidad, quitar) mientras la
                orden no esté pagada/cerrada. El backend valida ese estado y el
                rol; si rechaza, mostramos el motivo en un toast. Al quitar una
                línea ya enviada se imprime un ticket de anulación en cocina. */}
            <div className="space-y-0">
              {previousItems.map((item, idx) => (
                <TicketLine
                  key={`prev-${item.id}-${idx}`}
                  id={item.id}
                  name={item.menuItem?.name || item.name}
                  quantity={item.quantity}
                  weightKg={item.weightKg != null ? Number(item.weightKg) : null}
                  unit={item.menuItem?.unit ?? item.unit}
                  price={item.price}
                  notes={item.notes}
                  modifiers={item.modifiers?.map((m: any) => ({
                    id: m.id,
                    name: m.name || m.modifier?.name,
                    priceAdd: m.modifier?.priceAdd || m.priceAdd
                  }))}
                  readOnly={itemsLocked}
                  onIncrease={itemsLocked ? undefined : () => changePreviousItemQty(item, 1)}
                  onDecrease={itemsLocked ? undefined : () => changePreviousItemQty(item, -1)}
                  onUpdateNotes={(n) => updatePreviousItemNotes(item, n)}
                  onRemove={itemsLocked ? undefined : () => removePreviousItem(item)}
                  onRemoveModifier={itemsLocked ? undefined : (modRowId) => removePreviousItemModifier(item, modRowId)}
                />
              ))}
            </div>
            {ticket.items.length > 0 && (
              <h3 className="border-t border-bd-strong pt-3 text-[14px] font-semibold">Por enviar</h3>
            )}
          </div>
        )}

        {ticket.items.length === 0 && previousItems.length === 0 ? (
          <p className="flex h-full items-center justify-center text-center text-[15px] text-tx-sec">
            Toca un producto para agregarlo
          </p>
        ) : (
          ticket.items.map((item, idx) => (
            <TicketLine
              key={`${item.id}-${idx}`}
              name={item.name}
              quantity={item.quantity}
              weightKg={item.weightKg ?? null}
              unit={item.unit}
              price={item.price}
              notes={item.notes}
              modifiers={quantityModifierSummary(item).map(m => ({ name: m.name, priceAdd: m.priceAdd }))}
              onIncrease={() => changeItemQty(idx, 1)}
              onDecrease={() => changeItemQty(idx, -1)}
              onUpdateNotes={(n) => setItemNotes(idx, n)}
              onRemove={() => removeItem(idx)}
              onEdit={isConfigurableItem(item) ? () => setEditingIndex(idx) : undefined}
            />
          ))
        )}
      </div>

      <div className="flex shrink-0 flex-col gap-2 border-t border-bd-strong bg-surf-1 p-3">
        <dl className="px-1 text-[14px] text-tx-sec">
          {[
            { label: "Descuento", amount: -ticket.discount },
            { label: "Promoción", amount: activeOrderId ? -orderPromoDiscount : 0 },
            { label: "Envío", amount: deliveryFee },
          ].filter((row) => row.amount !== 0).map((row) => (
            <div key={row.label} className="flex justify-between">
              <dt>{row.label}</dt><dd className="tabular-nums">{money(row.amount)}</dd>
            </div>
          ))}
          <div className="flex items-baseline justify-between gap-2">
            <dt><span className="text-[16px] font-semibold text-tx-pri">Total</span> · IVA {money(ivaAmount)}</dt>
            <dd className="font-display text-[28px] font-bold leading-none text-tx-pri">{money(total)}</dd>
          </div>
        </dl>

        <div className="flex gap-2">
          {/* El botón dice lo que hace: con productos nuevos, guardar también
              manda la comanda; sin ellos solo guarda los datos y sale. */}
          {hasItems ? (
            <TouchButton size="lg" tone={isLoanMode ? "primary" : "neutral"} onClick={handleSendToKitchen} disabled={processing} className="flex-1 leading-tight">
              {processing && isLoanMode ? "Enviando…" : "Enviar a cocina"}
            </TouchButton>
          ) : activeOrderId ? (
            <TouchButton size="lg" onClick={handleSendToKitchen} disabled={processing} className="flex-1 leading-tight">Guardar y salir</TouchButton>
          ) : (
            <TouchButton size="lg" onClick={() => router.push("/pos/order-type")} className="flex-1 leading-tight">Cuentas abiertas</TouchButton>
          )}

          {chargeBlocked && isShiftOpen ? (
            // Marketplace por aceptar o ya pagado en línea: no se cobra en caja.
            <span role="note" className="flex h-[60px] flex-[1.6] items-center justify-center text-center text-[15px] font-semibold text-tx-sec">{chargeBlocked}</span>
          ) : isLoanMode ? null : isShiftOpen ? (
            <TouchButton size="lg" tone="primary" onClick={handleOpenPayment} disabled={processing || !cartHasItems || !historyReady} className="flex-[1.6] !text-[18px] !font-bold">
              {processing ? "Cargando…" : "Cobrar"}
            </TouchButton>
          ) : (
            <TouchButton size="lg" tone="danger" onClick={onOpenShift} className="flex-[1.6]">Abrir turno para cobrar</TouchButton>
          )}
        </div>

        {/* Modales del ticket → portal a <body>. Este <aside> es z-20 y crea su
            propio stacking context: montados aquí, sus z-[100..170] solo
            competían dentro del panel y quedaban DEBAJO de capas globales
            (OfflineIndicator z-[60] tapaba la X del cobro; FAB móvil z-50). */}
        <BodyPortal>
        <PaymentModal
          isOpen={showPayment && !isLoanMode}
          orderId={activeOrderId}
          onClose={() => setShowPayment(false)}
          // También llega aquí un pago confirmado por Mercado Pago, que no pasa por
          // onConfirm: sin limpiar, la cuenta ya pagada seguía cargada.
          onFinish={() => { resetTicket(); setShowPayment(false); }}
          orderNumber={activeOrderNumber}
          tableName={ticket.tableName || ticket.table || undefined}
          orderType={ticket.type}
          total={total}
          discount={ticket.discount}
          requiresDiscountOverride={!canApplyDiscount}
          onApplyDiscount={(type, value, reason) => {
            const amount = type === "percent" ? subtotal * (value / 100) : value;
            updateTicket({ discount: amount, discountType: type, discountReason: reason });
            toast.success(
              amount > 0
                ? `Descuento aplicado: ${money(amount)}${
                    type === "percent" ? ` (${value}%)` : ""
                  }`
                : "Descuento eliminado",
            );
          }}
          settings={paymentSettings(tpvConfig.extra)}
          items={[
            ...previousItems.map((i) => ({
              name: i.menuItem?.name || i.name,
              quantity: i.quantity,
              subtotal: i.subtotal != null ? Number(i.subtotal) : i.price * i.quantity,
              seatNumber: i.seatNumber ?? null,
            })),
            ...ticket.items.map((i) => ({
              name: i.name,
              quantity: i.quantity,
              subtotal: i.subtotal,
              seatNumber: i.seatNumber ?? null,
            })),
          ]}
          onConfirm={async (charge) => {
            const result = await handleProcessPayment(charge);
            if (!result) throw new Error("cobro no registrado");
            return result;
          }}
          onPrintReceipt={handlePrintPaidReceipt}
          employeeAccountEnabled={tpvConfig.employeeAccountEnabled}
          transferAccount={transferAccountFrom(receiptConfig)}
        />

        <TablePickerModal
          isOpen={showTables}
          onClose={() => setShowTables(false)}
          onPick={async (t: TableLite) => {
            updateTicket({ tableId: t.id, tableName: t.name, table: t.name });
            setShowTables(false);
            const localAccount = getLocalOrders().find(o => o.tableId === t.id);
            if (localAccount) {
              setActiveOrder(localAccount.id, t.id, localAccount.orderNumber ?? null);
              updateTicket({ discount: Number(localAccount.discount ?? 0) });
              return;
            }

            if (t.status === "OCCUPIED") {
              // Buscar la orden abierta de esta mesa para agregar rondas.
              try {
                const { data: orders } = await api.get<{ id: string; orderNumber: string; status: string }[]>(
                  `/api/orders/table/${t.id}/open`
                );
                const openOrder = Array.isArray(orders) ? orders[0] : null;
                if (openOrder?.id) {
                  setActiveOrder(openOrder.id, t.id, openOrder.orderNumber ?? null);
                  toast.success(`Mesa ${t.name} — añadiendo ronda al Ticket ${openOrder.orderNumber ?? openOrder.id.slice(-4)}`);
                  return;
                }
              } catch {
                // Si falla el lookup, el backend igual lo maneja.
              }
              toast.success(`Mesa ${t.name} asignada (orden en curso)`);
            } else {
              clearActiveOrder();
              toast.success(`Mesa ${t.name} asignada`);
            }
          }}
        />

        {/* Editar comensales desde el ticket (DINE_IN). El flujo Comer Aquí ya
            no pide el conteo en un modal al elegir mesa: la mesa entra con 1
            comensal y aquí se sube cuando se va a dividir la cuenta por asiento.
            Reusa el mismo modal del flujo original. */}
        <GuestCountModal
          isOpen={editingGuests}
          tableCapacity={ticket.numberOfGuests || null}
          tableName={ticket.tableName || ticket.table || null}
          onClose={() => setEditingGuests(false)}
          onConfirm={(guests) => {
            updateTicket({ numberOfGuests: guests, activeSeat: 1 });
            setEditingGuests(false);
          }}
        />

        {/* Autorización de supervisor para anular un producto ya enviado a
            cocina cuando el cajero/mesero no tiene `cancel_items`. Al validar el
            PIN se emite un override token y se reintenta el DELETE. */}
        <ManagerOverrideModal
          isOpen={overrideOpen}
          onClose={() => setOverrideOpen(false)}
          permission="cancel_items"
          onSuccess={async () => {
            const item = overrideItemRef.current;
            overrideItemRef.current = null;
            setOverrideOpen(false);
            if (item) await performRemovePreviousItem(item);
          }}
        />
        </BodyPortal>

      </div>
    </aside>
  );
}

/** Dato del cliente en el encabezado del ticket. */
function TicketField({ icon: Icon, label, placeholder, value, onChange, required, inputMode }: {
  icon: React.ElementType;
  label: string;
  placeholder: string;
  value?: string;
  onChange: (value: string) => void;
  /** Domicilio: avisa mientras falte. */
  required?: boolean;
  inputMode?: "tel";
}) {
  const missing = required && !value?.trim();
  return (
    <label className={`flex h-[48px] min-w-0 flex-1 shrink-0 items-center gap-2 rounded-md border bg-surf-2 px-3 focus-within:border-[var(--brand)] ${missing ? "border-[var(--warning)]" : "border-bd-strong"}`}>
      <Icon size={18} className="shrink-0 text-tx-sec" aria-hidden />
      <input
        aria-label={label}
        aria-required={required}
        placeholder={placeholder}
        inputMode={inputMode}
        value={value || ""}
        onChange={(e) => onChange(e.target.value)}
        className="h-full w-full min-w-0 bg-transparent text-[16px] text-tx-pri outline-none placeholder:text-tx-sec"
      />
    </label>
  );
}
