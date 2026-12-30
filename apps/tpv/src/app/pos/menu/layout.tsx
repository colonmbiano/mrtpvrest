"use client";
import { money } from "@/lib/format";
import React, { useState, useEffect, useCallback, useRef } from "react";
import { Home, Search, X } from "lucide-react";
import ReprintKitchenModal from "@/components/pos/ReprintKitchenModal";
import SplitOrderModal, { type SplitSelection } from "@/components/pos/SplitOrderModal";
import PaymentModal, { transferAccountFrom, type PaymentCharge, type PaymentResult } from "@/components/pos/PaymentModal";
import { paymentSettings } from "@/lib/payment-settings";
import { orderTotalWithTip } from "@/lib/order-tip";
import { useTPVAuth } from "@/hooks/useTPVAuth";
import { useTpvConfig } from "@/hooks/useTpvConfig";
import { usePrinters, useReceiptIdentity, useKitchenConfig, useFullTicketConfig, buildReceiptIdentityFields } from "@/hooks/usePrinters";
import { subscribeToEvents, useClientValue, useHydrated } from "@/hooks/useClientValue";
import {
  DEFAULT_SIDEBAR_PRESET,
  SIDEBAR_WIDTH_CHANGED_EVENT,
  readSidebarPreset,
  sidebarPresetToPx,
} from "@/lib/appearance";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { useTicketStore } from "@/store/ticketStore";
import { useActiveOrderStore } from "@/store/activeOrderStore";
import { buildOrderItemsPayload, comboPartsFromOrderItem } from "@/lib/modifiers";
import { textDialog } from "@/lib/dialogs";
import api from "@/lib/api";
import { loadOpenOrders, loadOrder } from "@/lib/order-repository";
import { localItemsFromCart } from "@/lib/local-order-model";
import { apiOrQueue, syncOfflineQueue } from "@/lib/offline";
import useOfflineStore from "@/store/useOfflineStore";
import {
  printCustomerReceipt,
  receiptItemPricing,
  receiptItemLineTotal,
  printSplitReceipts,
  printEqualSplitReceipts,
  openDrawerForCash,
  printKitchenTickets,
  canPrintKitchenHere,
  openCashDrawer,
  comboKitchenDetail,
  type TicketItem,
  type ReceiptInput,
} from "@/lib/printer-tcp";

import SidebarTicket from "@/components/pos/SidebarTicket";
import TopActionsDropdown from "@/components/pos/TopActionsDropdown";
import { CATALOG_REFRESH_EVENT, itemsLabel } from "@/lib/catalog-helpers";
import { TouchButton } from "@/components/ui/TouchButton";
import CatalogSettingsSheet from "@/components/modals/CatalogSettingsSheet";
import VoiceOrderDictation from "@/components/pos/VoiceOrderDictation";
import { useUIStore } from "@/store/useUIStore";
import ShiftModal from "@/components/admin/ShiftModal";
import { useNotifications } from "@/hooks/useNotifications";
import { useKeepAwake } from "@/hooks/useKeepAwake";
import MergeTableModal from "@/components/pos/MergeTableModal";
import MoveTableModal from "@/components/pos/MoveTableModal";
import ChangeOrderTypeModal from "@/components/pos/ChangeOrderTypeModal";
import { ONLINE_SOURCES, kitchenPrintReady } from "@/lib/webOrders";

const ACTIVE_STATUSES = new Set([
  "PENDING",
  "CONFIRMED",
  "PREPARING",
  "READY",
  "OPEN",
  // ON_THE_WAY = pedido asignado a repartidor y en camino. Es el valor real
  // del enum OrderStatus (antes se listaba "OUT_FOR_DELIVERY", un nombre
  // fantasma que nunca coincidía, por lo que el pedido asignado desaparecía
  // de "Tickets abiertos"). Sigue abierto hasta DELIVERED/CANCELLED.
  "ON_THE_WAY",
  // Pedido del marketplace que espera que el comercio lo acepte.
  "PENDING_MERCHANT",
]);

// Orígenes que cuentan como "pedido web" (tienda en línea, WhatsApp y
// marketplace): lib/webOrders. WHATSAPP entra para que los pedidos del bridge
// (packages/wa-orders) aparezcan en el panel "Pedidos Web" y el cajero los
// confirme antes de cocina; el marketplace, para que el comercio los acepte.

export default function CashierLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const mounted = useHydrated();
  const [showCatalogSettings, setShowCatalogSettings] = useState(false);
  const [mobileView, setMobileView] = useState<"menu" | "ticket">("menu");

  // Sistema de notificaciones en tiempo real vía Socket.io. Le pasamos un
  // callback (vía ref, ver abajo) para auto-imprimir la comanda de los pedidos
  // web al entrar: el backend cloud no alcanza las impresoras LAN, así que la
  // caja es quien imprime.
  const autoPrintWebOrderRef = useRef<((order: any) => void) | null>(null);
  // Lock in-flight para que flushPendingRound no POSTee la misma ronda 2x.
  const flushingRoundRef = useRef(false);
  // Refresca la lista al llegar un pedido de mesa por confirmar (sin esperar
  // al poll de 30 s); se conecta a fetchOpenOrders más abajo.
  const refreshOpenOrdersRef = useRef<(() => void) | null>(null);
  useNotifications({
    onOrderNew: (order) => autoPrintWebOrderRef.current?.(order),
    onTablePending: () => refreshOpenOrdersRef.current?.(),
    onWebRound: (round) => autoPrintWebOrderRef.current?.(round),
  });

  // Mantener la pantalla encendida mientras esté abierto el shell de
  // cajero (Capacitor only — no-op en web). Si el cajero está esperando
  // al cliente, evita que la tablet apague la pantalla cada minuto.
  useKeepAwake(true);

  const activeTicket = useTicketStore((s) => s.getActiveTicket());
  const editingIndex = useTicketStore((s) => s.editingIndex);

  // Al re-editar un item del carrito en móvil, el configurador vive en el
  // área del catálogo: forzamos la vista "menu" para que sea visible.
  // Diferido a microtask (como el resto de effects del layout) para no
  // disparar set-state sincrónico dentro del effect.
  useEffect(() => {
    if (editingIndex == null) return;
    queueMicrotask(() => setMobileView("menu"));
  }, [editingIndex]);
  const activeOrderId = useActiveOrderStore((s) => s.activeOrderId);
  // Intención agendada desde la pantalla de inicio (Imprimir/Cobrar): el layout
  // la consume una vez al montar con la cuenta ya activa (ver effect abajo).
  const pendingAction = useActiveOrderStore((s) => s.pendingAction);
  const pendingActionFiredRef = useRef(false);
  const searchQuery = useUIStore((s) => s.searchQuery);
  const setSearchQuery = useUIStore((s) => s.setSearchQuery);
  const itemCount = activeTicket.items.reduce((acc, i) => acc + i.quantity, 0);
  const sidebarWidth = useClientValue(
    () => sidebarPresetToPx(readSidebarPreset()),
    sidebarPresetToPx(DEFAULT_SIDEBAR_PRESET),
    subscribeToEvents(SIDEBAR_WIDTH_CHANGED_EVENT, "storage"),
  );

  const [openOrders, setOpenOrders] = useState<any[]>([]);
  const [payOrder, setPayOrder] = useState<any | null>(null);
  // Overlay "Preparando cobro…" que cubre el catálogo/ticket entre el tap en
  // "Cobrar" y la apertura del PaymentModal. Arranca ENCENDIDO si entramos desde
  // la pantalla de inicio con la intención "pay", para que el cajero nunca vea
  // el ticket editable antes del cobro — pasa directo de "Cobrar" al modal de
  // pago. Se apaga en cuanto el modal abre (o por seguridad a los segundos).
  const [chargingIntent, setChargingIntent] = useState(
    () => useActiveOrderStore.getState().pendingAction === "pay",
  );
  // Se entró desde inicio solo para cobrar esta cuenta.
  const openedToChargeRef = useRef(false);
  const [reprintKitchenOrder, setReprintKitchenOrder] = useState<any | null>(null);
  const [changeTypeOrder, setChangeTypeOrder] = useState<any | null>(null);
  const [moveOrder, setMoveOrder] = useState<any | null>(null);
  const [splitOrder, setSplitOrder] = useState<any | null>(null);
  const [shiftOpen, setShiftOpen] = useState<boolean | null>(null);
  const [showShift, setShowShift] = useState(false);

  const {
    isLocked,
    restaurantName,
    currentEmployee,
    logout,
  } = useTPVAuth();

  // FASE 4: cache de impresoras LAN + datos del recibo. Se carga una vez
  // al montar el layout y se refresca con el evento `printers-changed`.
  const { printers } = usePrinters();
  const { businessName, businessFooter, terminalName } = useReceiptIdentity();
  const { config: ticketConfig } = useFullTicketConfig();
  const { kitchenConfig } = useKitchenConfig();
  const tpvConfig = useTpvConfig();
  const showVoiceOrderDictation =
    tpvConfig.extra?.voiceOrderDictationEnabled === true;

  const fetchOpenOrders = useCallback(async () => {
    try {
      // scope=active → el backend ya filtra a pedidos abiertos (payload chico).
      // Mantenemos el filtro cliente como red de seguridad.
      const list = await loadOpenOrders(setOpenOrders);
      setOpenOrders(list.filter((o: any) => ACTIVE_STATUSES.has(o.status)));
    } catch (err) {
      console.error("Error cargando órdenes abiertas:", err);
    }
  }, []);
  useEffect(() => {
    refreshOpenOrdersRef.current = fetchOpenOrders;
  }, [fetchOpenOrders]);

  useEffect(() => {
    if (!mounted || isLocked) return;
    let cancelled = false;
    // Carga inicial diferida (ver impresoras): evita set-state-in-effect.
    queueMicrotask(() => { if (!cancelled) fetchOpenOrders(); });
    const id = setInterval(fetchOpenOrders, 30000);
    return () => { cancelled = true; clearInterval(id); };
  }, [mounted, isLocked, fetchOpenOrders]);

  const fetchShift = useCallback(async () => {
    // Pintar inmediatamente el último estado confirmado mientras comprobamos
    // el servidor. Evita que un cold start/caída convierta `null` en "cerrado".
    if (typeof window !== "undefined") {
      const cached = localStorage.getItem("tpv-shift-open");
      if (cached !== null) {
        setShiftOpen((current) => current ?? (cached === "true"));
      }
    }
    try {
      const { data } = await api.get("/api/shifts/active");
      const isOpen = Boolean(data?.isOpen ?? data?.id);
      if (typeof window !== "undefined") {
        localStorage.setItem("tpv-shift-open", isOpen ? "true" : "false");
      }
      setShiftOpen(isOpen);
    } catch {
      // Fallar el GET no cierra el turno. Conservamos el valor en memoria o,
      // en primer arranque, el último valor confirmado en este dispositivo.
      if (typeof window !== "undefined") {
        const cached = localStorage.getItem("tpv-shift-open");
        if (cached !== null) setShiftOpen(cached === "true");
      }
    }
  }, []);

  useEffect(() => {
    if (!mounted || isLocked) return;
    let cancelled = false;
    // Carga inicial diferida (ver impresoras): evita set-state-in-effect.
    queueMicrotask(() => { if (!cancelled) fetchShift(); });
    const id = setInterval(fetchShift, 60000);
    return () => { cancelled = true; clearInterval(id); };
  }, [mounted, isLocked, fetchShift]);

  const handleConfirmPayment = async (charge: PaymentCharge): Promise<PaymentResult> => {
    if (!payOrder) throw new Error("sin cuenta");
    const { method, tip, driverId, account, payments, split, overrideToken } = charge;

    // Cobro "a cuenta de empleado": no entra a caja; el backend aplica el
    // descuento de empleado y genera el cargo que se descuenta de la raya.
    // Requiere conexión (resolución server-side del descuento + módulo nómina).
    if (account) {
      try {
        await api.post(`/api/orders/${payOrder.id}/charge-to-employee`, account);
        toast.success("Cargado a la cuenta del empleado");
        return {};
      } catch (e: any) {
        toast.error(
          "No se pudo cargar a cuenta: " +
            (e?.response?.data?.error || e?.message || "fallo"),
        );
        throw e; // el cobro sigue abierto para reintentar
      }
    }

    const tipAmount = tip?.amount ?? 0;
    const res = await apiOrQueue<any>(
      "payment",
      "PUT",
      `/api/orders/${payOrder.id}/payment`,
      {
        ...(payments ? { payments } : { paymentMethod: method }),
        ...(payments || tipAmount > 0 ? { tip: tipAmount } : {}),
        ...(driverId ? { deliveryDriverId: driverId } : {}),
      },
      { overrideToken },
    );
    if (!res.ok) {
      toast.error("Error al cobrar: " + (res.error || ""));
      throw new Error(res.error || "cobro falló");
    }
    if (res.queued) toast.success("Cobro en cola · se registrará al volver la red");
    // En efectivo ya lo dice la pantalla de cambio.
    else if (method !== "CASH") toast.success("Cobro procesado");
    openDrawerForCash(printers, method, payments);

    // El recibo sale DESPUÉS de registrar el cobro (antes, al dividir, se
    // imprimía primero y un fallo dejaba tickets pagados de una cuenta abierta).
    const paidOrder = { ...payOrder, tip: tipAmount };
    printPaidReceiptRef.current = () =>
      handleReprintOrder(paidOrder, { paid: true, paymentMethod: method, payments, split });
    if (charge.printReceipt) void printPaidReceiptRef.current();
    return {};
  };

  // Recibo del último cobro, para la pantalla de cambio.
  const printPaidReceiptRef = useRef<(() => Promise<void>) | null>(null);

  // Suelta la cuenta del contexto activo y vuelve a inicio.
  const releaseAccount = () => {
    setPayOrder(null);
    useActiveOrderStore.getState().clear();
    useTicketStore.getState().clearActiveItems();
    useTicketStore.getState().updateTicket({
      tableId: "", tableName: "", table: "", numberOfGuests: null, activeSeat: null,
      name: "", address: "", phone: "", discount: 0,
    });
    router.replace("/pos/order-type");
  };

  const finishPayment = () => {
    releaseAccount();
    fetchOpenOrders();
  };

  // Salir sin cobrar regresa a donde se tocó "Cobrar": si fue en inicio, a inicio
  // (antes dejaba al cajero en el catálogo con esa cuenta cargada).
  const cancelPayment = () => {
    if (openedToChargeRef.current) releaseAccount();
    else setPayOrder(null);
  };

  // Carga la orden completa (con items, descuentos, etc.) para usar en
  // detalle o cobro. Si la red falla, devolvemos lo que ya teníamos del
  // listado para que el usuario al menos vea el header.
  const fetchFullOrder = async (o: any) => {
    try {
      return await loadOrder(o.id);
    } catch {
      return o;
    }
  };

  const handleOpenPayment = async (o: any) => {
    // El cobro necesita los datos completos (modificadores y printerGroups
    // para enrutar la comanda a cocina), así que esperamos el detalle —
    // sin apertura optimista, porque es una acción de dinero. Cerramos el
    // drawer al mismo tiempo que abrimos el modal: el drawer es z-[120] y el
    // PaymentModal z-[100], si quedara abierto taparía el cobro.
    // Mientras se baja el detalle mostramos el overlay "Preparando cobro…"
    // para que entre el tap y el modal no se vea el catálogo/ticket editable.
    setChargingIntent(true);
    try {
      const full = await fetchFullOrder(o);
      if (!Array.isArray(full.items) || !full.items.length || !Number.isFinite(Number(full.total))) {
        toast.error('No se pudo recuperar la cuenta completa para cobrar');
        return;
      }
      if (full.paymentStatus === 'PAID') { toast.error('Esta cuenta ya fue cobrada'); return; }
      setPayOrder(full);
    } finally {
      setChargingIntent(false);
    }
  };

  // FASE 6 · MODO PRÉSTAMO DE CAJA
  // Cuando un mesero usa la tablet principal, ocultamos las funciones de
  // dinero (Cobrar, abrir cajón implícito por payment flow). El mesero
  // SÍ puede tomar pedidos, ver tickets abiertos y reimprimir comandas
  // — solo el cobro queda gateado al rol de cajero.
  const isLoanMode = currentEmployee?.role === "WAITER";

  // Wrapper que respeta el modo préstamo. Si un WAITER intenta abrir
  // payment (ej. tap accidental antes de que la UI se actualice) lo
  // bloqueamos en el layer de handler para defensa en profundidad.
  // Declarado aquí (antes de handleChargeActiveOrder y del effect que dispara
  // la intención de la pantalla de inicio) para no quedar como forward-ref.
  const handleOpenPaymentGuarded = async (o: any) => {
    if (isLoanMode) {
      setChargingIntent(false);
      toast.error("Cobro no permitido en modo préstamo de caja");
      return;
    }
    await handleOpenPayment(o);
  };

  // Mapea items raw del backend al shape de printer-tcp. Resuelve
  // printerGroupIds (override item-level → fallback categoría) para que
  // las comandas de cocina se enruten igual que en el flow de cobro.
  const orderItemsToTicketItems = (rawItems: any[]): TicketItem[] => {
    return (rawItems || []).map((it: any) => {
      const itemOverride = (it.menuItem?.printerGroups ?? [])
        .map((m: any) => m.printerGroup?.id)
        .filter((id: unknown): id is string => Boolean(id));
      const categoryDefault = (it.menuItem?.category?.printerGroups ?? [])
        .map((m: any) => m.printerGroup?.id)
        .filter((id: unknown): id is string => Boolean(id));
      const printerGroupIds =
        itemOverride.length > 0 ? itemOverride : categoryDefault;
      return {
        name: it.name || it.menuItem?.name || "Producto",
        ...receiptItemPricing(it),
        notes: it.notes || null,
        seatNumber: typeof it.seatNumber === "number" ? it.seatNumber : null,
        kitchenDetail: comboKitchenDetail(it.menuItem),
        comboParts: comboPartsFromOrderItem(it),
        modifiers: (it.modifiers || []).map((m: any) => ({
          name: m.name || m.modifier?.name || "",
          priceAdd: Number(m.priceAdd ?? m.price ?? 0),
        })),
        printerGroupIds,
      };
    });
  };

  // AUTO-IMPRESIÓN DE PEDIDOS WEB (online / WhatsApp / tienda)
  // El cajero "no veía" los pedidos web porque solo llegaba una notificación en
  // pantalla. Aquí, al entrar un order:new de una fuente web, imprimimos la
  // comanda en cocina automáticamente (el backend cloud no alcanza las
  // impresoras LAN, por eso lo hace la tablet). Los pedidos TPV ya imprimen al
  // crearse, así que se filtran por source. Dedupe por id para no reimprimir en
  // reconexión o por el doble order:new (creación + pago) de la tienda.
  const printedWebOrders = useRef<Set<string>>(new Set());
  useEffect(() => {
    autoPrintWebOrderRef.current = async (order: any) => {
      const id: string | undefined = order?.id || order?.orderId;
      if (!id) return;
      // Ronda por QR sumada a una cuenta (order:web-round): se imprime SOLO esa
      // ronda, con su propio reclamo y dedupe (la comanda de la cuenta ya salió
      // al abrirse). La cuenta puede ser del TPV, así que su source no cuenta.
      const roundId: string | undefined = order?.roundId || undefined;
      const key = roundId ? `${id}:${roundId}` : id;
      const src = String(order?.source || "").toUpperCase();
      // Si viene source y NO es web (p.ej. TPV/WAITER), no imprimir: esos ya
      // imprimieron localmente al crearse. Si no viene source (payload mínimo
      // de la tienda), lo confirmamos con el detalle más abajo.
      if (src && !ONLINE_SOURCES.has(src)) return;
      if (printedWebOrders.current.has(key)) return;
      printedWebOrders.current.add(key);
      // true solo si ESTA tablet ganó el reclamo: si luego falla la impresión
      // hay que liberarlo para que el reintento (o la otra caja) la mande.
      let claimedHere = false;
      const releaseClaim = () => {
        if (!claimedHere) return;
        claimedHere = false;
        api.post(`/api/orders/${id}/release-kitchen-print`, roundId ? { roundId } : undefined).catch(() => {});
      };
      try {
        // Siempre pedimos el detalle: el payload del socket no trae los
        // printerGroups/categorías que necesita el ruteo a cocina.
        const full = await fetchFullOrder({ id });
        const fullSrc = String(full?.source || "").toUpperCase();
        // Mesa por QR sin confirmar: no va a cocina todavía. Al aceptarla llega
        // otro order:new y ahí sí se imprime (por eso se quita del dedupe).
        if ((!roundId && fullSrc && !ONLINE_SOURCES.has(fullSrc)) || full?.awaitingTableConfirmation === true) {
          printedWebOrders.current.delete(key);
          return;
        }
        // Marketplace: la comanda sale al aceptarlo, no al llegar. Sí se refresca la lista
        // para que el pedido aparezca de inmediato en "Pedidos web" por aceptar.
        if (!kitchenPrintReady(full)) {
          printedWebOrders.current.delete(key);
          fetchOpenOrders();
          return;
        }
        const items = orderItemsToTicketItems(
          (full.items || []).filter((it: any) => !roundId || it.roundId === roundId),
        );
        if (items.length === 0) {
          printedWebOrders.current.delete(key);
          return;
        }
        const folio = full.orderNumber ? `#${full.orderNumber}` : "";
        const what = roundId ? `Ronda QR de la cuenta ${folio}` : `Pedido web ${folio}`;
        // Sin impresora de cocina alcanzable desde esta tablet (p.ej. la de
        // cocina es Bluetooth vinculada a otra): NO reclamar, para que la
        // imprima la tablet que sí puede. Fuera del dedupe por si cambia.
        if (!(await canPrintKitchenHere(printers))) {
          printedWebOrders.current.delete(key);
          toast.info(`${what} recibido — lo imprime la tablet con la impresora de cocina`);
          return;
        }
        // IMPRIME-UNA-VEZ (server-side): si hay varias tablets con la caja
        // abierta, solo la primera que reclama imprime; las demás reciben
        // claimed:false y se saltan. Fail-open: si el reclamo falla por red,
        // imprime igual (mejor un posible doble que una comanda perdida).
        let mayPrint = true;
        try {
          const claim = await api.post(`/api/orders/${id}/claim-kitchen-print`, roundId ? { roundId } : undefined);
          mayPrint = claim?.data?.claimed !== false;
          claimedHere = claim?.data?.claimed === true;
        } catch {
          mayPrint = true;
        }
        if (!mayPrint) {
          toast.info(`${what} lo imprime otra caja`);
          return; // otra pantalla se encarga; el id queda marcado, no se reintenta aquí
        }
        const res = await printKitchenTickets(printers, {
          orderNumber: full.orderNumber || String(full.id).slice(-6).toUpperCase(),
          orderType: full.orderType || null,
          tableNumber: full.table?.name || full.tableNumber || null,
          // Ronda: el nombre de quien la pidió por QR, no el de la cuenta.
          customerName: (roundId && order?.customerName) || full.customerName || full.user?.name || null,
          items,
          // Banner PAGADO / PENDIENTE DE PAGO en la comanda web: el pago online
          // llega PAID; el contra-entrega/efectivo llega PENDING y hay que cobrar.
          // La ronda se cobra con la cuenta: sin banner, como las rondas del TPV.
          paid: roundId ? undefined : full.paymentStatus === "PAID" || full.cashCollected === true,
          paymentMethod: roundId ? null : full.paymentMethod || null,
          config: kitchenConfig ?? undefined,
        });
        if (res.ok > 0) {
          toast.success(`🖨️ ${what} impreso en cocina`);
        } else {
          // Permitir reintento (manual o por re-evento) si la impresora falló.
          printedWebOrders.current.delete(key);
          releaseClaim();
          toast.warning(`${what} recibido — no se pudo imprimir, revisa la impresora`);
        }
      } catch {
        printedWebOrders.current.delete(key);
        releaseClaim();
      }
    };
  }, [printers, kitchenConfig]);

  // FASE 4 · IMPRESIÓN DUAL — TICKET DE CUENTA (CASHIER)
  // El backend Railway no puede llegar a las impresoras LAN del local,
  // así que re-imprimir el ticket de cuenta tiene que disparar desde la
  // tablet. printCustomerReceipt() filtra por type='CASHIER' (o
  // stations:[CASHIER]) y manda solo a las impresoras de mostrador.
  const handleReprintOrder = async (
    o: any,
    opts?: Pick<PaymentCharge, "payments" | "split"> & { paid?: boolean; paymentMethod?: string },
  ) => {
    try {
      const full = o.items ? o : await fetchFullOrder(o);
      const items = orderItemsToTicketItems(full.items || []);
      const subtotalCalc = items.reduce(
        (acc, it) => acc + receiptItemLineTotal(it),
        0,
      );
      const fullOrderNum = full.orderNumber || String(full.id).slice(-6).toUpperCase();
      const receipt: ReceiptInput = {
        ...buildReceiptIdentityFields(ticketConfig, { businessName, businessFooter }, restaurantName, fullOrderNum),
        orderNumber: fullOrderNum,
        orderType: full.orderType || null,
        tableNumber: full.table?.name || full.tableNumber || null,
        // El nombre que el cajero le puso a la cuenta ("Renombrar" → ticketName)
        // tiene prioridad sobre el nombre del cliente, igual que en el listado
        // de tickets abiertos (drawerOrders). Sin esto la cuenta impresa nunca
        // reflejaba el rename.
        customerName: full.ticketName || full.customerName || full.user?.name || null,
        customerPhone: full.customerPhone || null,
        numberOfGuests: full.numberOfGuests ?? null,
        cashierName: currentEmployee?.name || null,
        terminalName: terminalName || null,
        items,
        subtotal: Number(full.subtotal ?? subtotalCalc),
        discount: Number(full.discount ?? 0),
        promoDiscount: Number(full.promoDiscount ?? 0),
        tax: Number(full.tax ?? 0),
        tip: Number(full.tip ?? 0),
        // Envío (DELIVERY): desglosado como renglón "Envío:" (ya viene en total).
        deliveryFee: Number(full.deliveryFee ?? 0),
        total: orderTotalWithTip({ ...full, subtotal: full.subtotal ?? subtotalCalc, total: full.total ?? subtotalCalc }),
        paymentMethod: opts?.paymentMethod ?? full.paymentMethod ?? null,
        paymentBreakdown: opts?.payments ?? null,
        // Reimpresión de la cuenta: "Pendiente de cobro" si aún no está pagada.
        // El caller puede forzar paid=true (recibo recién cobrado, cuyo snapshot
        // local aún no trae el estado PAID).
        paid: opts?.paid ?? full.paymentStatus === "PAID",
      };
      const split = opts?.split;
      const res = !split
        ? await printCustomerReceipt(printers, receipt)
        : split.kind === "EQUAL"
          ? await printEqualSplitReceipts(printers, receipt, split.amounts.length, split)
          : await printSplitReceipts(printers, receipt, split.amounts.length, split);

      if (res.ok > 0 && res.failed.length === 0) {
        toast.success(
          `Cuenta reimpresa en ${res.ok} impresora${res.ok > 1 ? "s" : ""}`
        );
      } else if (res.ok > 0) {
        toast.warning(
          `Cuenta: ${res.ok} ok / ${res.failed.length} fallaron`
        );
      } else {
        toast.error(
          "No se pudo imprimir: " +
            (res.failed[0]?.error || "sin impresoras CASHIER activas")
        );
      }
    } catch (err: any) {
      toast.error(
        "Error al reimprimir: " + (err?.message || "fallo desconocido")
      );
    }
  };

  // FASE 5 · REIMPRESIÓN INTELIGENTE — COMANDA COCINA
  // Abre un modal donde el usuario elige qué items reimprimir (todos por
  // default, parcial si deselecciona). El ticket impreso lleva un banner
  // "*** REIMPRESION ***" para que cocina no prepare dos veces. La
  // impresión real ocurre dentro del modal usando printKitchenTickets
  // con isReprint:true (y isPartial cuando el subset es menor al total).
  const handleReprintKitchen = async (o: any) => {
    const full = o.items ? o : await fetchFullOrder(o);
    if (!full?.items || full.items.length === 0) {
      toast.error("La orden no tiene items para mandar a cocina");
      return;
    }
    setReprintKitchenOrder(full);
  };

  const getActiveOrderForAction = async () => {
    if (!activeOrderId) {
      toast.warning("Abre un ticket para usar esta acción");
      return null;
    }

    const listedOrder =
      openOrders.find((order: any) => order.id === activeOrderId) || {
        id: activeOrderId,
      };
    return fetchFullOrder(listedOrder);
  };

  // Guarda en el backend los productos pendientes de la "nueva ronda" local
  // (los que el cajero agregó pero aún no envió) como una ronda sobre la cuenta
  // abierta. Devuelve true si no había nada pendiente o si se guardó bien; false
  // si falló (en cuyo caso NO se debe seguir con la impresión). Tras guardar,
  // limpia los items locales y bumpea roundsRevision para que el SidebarTicket
  // recargue su historial y no queden duplicados ni desincronización visual.
  const flushPendingRound = async (): Promise<boolean> => {
    if (!activeOrderId) return true;
    const pending = useTicketStore.getState().getActiveTicket().items;
    if (!pending || pending.length === 0) return true;

    // Guarda de re-entrada: leemos los items pendientes y solo los limpiamos
    // DESPUÉS del await. Sin lock, un doble-tap en "Imprimir cuenta" (o
    // imprimir + cobrar casi a la vez) lee la misma ronda dos veces y la
    // POSTea duplicada antes de que clearActiveItems corra.
    if (flushingRoundRef.current) return true;
    flushingRoundRef.current = true;
    try {
      const res = await apiOrQueue(
        "order",
        "POST",
        `/api/orders/${activeOrderId}/items`,
        { items: buildOrderItemsPayload(pending) },
        { localOrder: { items: localItemsFromCart(pending) } },
      );
      if (!res.ok) {
        toast.error("No se pudieron guardar los productos: " + (res.error || ""));
        return false;
      }

      useTicketStore.getState().clearActiveItems();
      useActiveOrderStore.getState().bumpRoundsRevision();
      toast.success(
        res.queued
          ? "Productos en cola · se guardarán al volver la red"
          : "Productos guardados en la cuenta",
      );
      return true;
    } finally {
      flushingRoundRef.current = false;
    }
  };

  const handleReprintActiveKitchen = async () => {
    const order = await getActiveOrderForAction();
    if (order) await handleReprintKitchen(order);
  };

  // "Imprimir cuenta" usa el total vigente. Los descuentos se editan
  // exclusivamente en el paso final de cobro. Antes de imprimir guardamos los
  // productos que el cajero haya agregado en la ronda local: así la cuenta
  // impresa los incluye y quedan persistidos (no se pierden al recargar).
  const handleReprintActiveReceipt = async () => {
    if (!activeOrderId) {
      toast.warning("Abre un ticket para usar esta acción");
      return;
    }
    if (!(await flushPendingRound())) return;
    const order = await getActiveOrderForAction();
    if (order) await handleReprintOrder(order);
  };

  const canApplyDiscount = !!currentEmployee?.permissions?.includes("apply_discount");

  // Persiste el descuento mientras el modal de pago sigue abierto.
  const handleApplyPaymentDiscount = async (
    type: "percent" | "fixed",
    value: number,
    reason: string,
  ) => {
    if (!payOrder) return;
    try {
      const result = await apiOrQueue('order', 'PUT', `/api/orders/${payOrder.id}/discount`, {
        type,
        value,
        reason,
      });
      if (!result.ok) throw new Error(result.error || 'No se pudo guardar el descuento');
      const data = result.data;
      setPayOrder((current: any) =>
        current?.id === payOrder.id ? { ...current, ...data } : current,
      );
      toast.success(
        Number(data?.discount ?? 0) > 0
          ? `Descuento aplicado: ${money(Number(data.discount))}`
          : "Descuento eliminado",
      );
    } catch (err: any) {
      toast.error(
        "No se pudo aplicar el descuento: " +
          (err?.response?.data?.error || err?.message || "error")
      );
      throw err;
    }
  };

  const handleRenameActiveOrder = async () => {
    const order = await getActiveOrderForAction();
    if (!order) return;
    const currentName = order.ticketName || "";
    const nextName = await textDialog({ title: "Nombre de la cuenta", initial: currentName, placeholder: "Por ejemplo: Terraza, familia López", maxLength: 60 });
    if (nextName === null || nextName === currentName) return;
    try {
      await api.patch(`/api/orders/${order.id}/name`, {
        ticketName: nextName.trim(),
      });
      await fetchOpenOrders();
      // Re-hidrata el panel del ticket activo (SidebarTicket observa
      // roundsRevision) para que el nombre nuevo salga también en el header,
      // no solo en el listado de Tickets abiertos.
      if (order.id === activeOrderId) {
        useActiveOrderStore.getState().bumpRoundsRevision();
      }
      toast.success(
        nextName.trim() ? `Ticket renombrado: ${nextName.trim()}` : "Nombre eliminado",
      );
    } catch (err: any) {
      toast.error(
        "No se pudo renombrar: " +
          (err?.response?.data?.error || err?.message || "fallo desconocido"),
      );
    }
  };

  const handleChangeActiveOrderType = async () => {
    const order = await getActiveOrderForAction();
    if (order) setChangeTypeOrder(order);
  };

  const handleMoveActiveOrder = async () => {
    if (!(await flushPendingRound())) return;
    const order = await getActiveOrderForAction();
    if (order) setMoveOrder(order);
  };

  const handleSplitActiveOrder = async () => {
    if (!(await flushPendingRound())) return;
    const order = await getActiveOrderForAction();
    if (!order) return;
    if (!Array.isArray(order.items) ||
        order.items.reduce((sum: number, item: { quantity?: number }) => sum + Number(item.quantity ?? 1), 0) < 2) {
      toast.warning("El ticket necesita al menos dos productos para dividirse");
      return;
    }
    setSplitOrder(order);
  };

  const handleDeleteActiveOrder = async () => {
    const order = await getActiveOrderForAction();
    if (!order) return;
    const label = order.orderNumber || String(order.id).slice(-6).toUpperCase();
    const reason = await textDialog({
      title: `Cancelar la cuenta #${label}`,
      description: "No se puede deshacer. Escribe el motivo; queda registrado con tu usuario.",
      placeholder: "Mínimo 5 letras",
      minLength: 5,
      submitLabel: "Cancelar cuenta",
    });
    if (!reason) return;
    try {
      await api.put(`/api/orders/${order.id}/status`, { status: "CANCELLED", reason });
      useActiveOrderStore.getState().clear();
      useTicketStore.getState().clearActiveItems();
      await fetchOpenOrders();
      toast.success("Cuenta cancelada");
      router.replace("/pos/order-type");
    } catch (err: any) {
      toast.error(
        "No se pudo cancelar: " +
          (err?.response?.data?.error || err?.message || "fallo desconocido"),
      );
    }
  };

  const handleChargeActiveOrder = async () => {
    // Una sola lectura de red: handleOpenPayment ya baja el detalle completo.
    // Antes pre-cargábamos con getActiveOrderForAction y handleOpenPayment lo
    // volvía a bajar (doble fetch en serie), por lo que el cobro desde la
    // pantalla de inicio se sentía en dos pasos ("abre el ticket y luego
    // cobra"). Pasamos solo el id y dejamos que handleOpenPayment lo resuelva.
    if (!activeOrderId) {
      setChargingIntent(false);
      toast.warning("Abre un ticket para usar esta acción");
      return;
    }
    await handleOpenPaymentGuarded({ id: activeOrderId });
  };

  // Acción agendada desde la pantalla de inicio (OrderTypeSelector): al entrar a
  // una cuenta con "Imprimir" o "Cobrar", el layout la ejecuta una sola vez en
  // cuanto la cuenta está activa. Para "print" esperamos a que las impresoras
  // LAN estén descubiertas (si no, no hay CASHIER a la cual mandar la cuenta).
  // Se consume de forma atómica + ref para no repetirse en cada render/poll.
  useEffect(() => {
    if (pendingActionFiredRef.current) return;
    if (!pendingAction || !activeOrderId) return;
    if (pendingAction === "print" && printers.length === 0) return;
    pendingActionFiredRef.current = true;
    const action = useActiveOrderStore.getState().consumePendingAction();
    // Diferido a microtask: estas acciones disparan setState (PaymentModal /
    // toasts) y no deben correr síncronas dentro del effect.
    queueMicrotask(() => {
      if (action === "pay") { openedToChargeRef.current = true; void handleChargeActiveOrder(); }
      else if (action === "print") void handleReprintActiveReceipt();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingAction, activeOrderId, printers.length]);

  // Seguridad del overlay "Preparando cobro…": normalmente lo apaga el finally
  // de handleOpenPayment al abrir el modal, y el render ya lo oculta cuando hay
  // payOrder. Este timeout es solo el respaldo: si el cobro nunca llega a abrir
  // (id ausente, hidratación rara del store) lo bajamos a los pocos segundos
  // para no dejar al cajero atrapado en un spinner. El setState va diferido
  // dentro del setTimeout (no síncrono en el effect).
  useEffect(() => {
    if (!chargingIntent || payOrder) return;
    const t = setTimeout(() => setChargingIntent(false), 7000);
    return () => clearTimeout(t);
  }, [chargingIntent, payOrder]);

  const handleConfirmActiveSplit = async (items: SplitSelection[]) => {
    if (!splitOrder) return;
    try {
      const result = await apiOrQueue<{ source: any; created: any }>(
        "order", "POST", `/api/orders/${splitOrder.id}/split`, { items },
      );
      if (!result.ok || !result.data) throw new Error(result.error || "No se pudo guardar la división");
      const { data } = result;
      setSplitOrder(null);
      useActiveOrderStore.getState().bumpRoundsRevision();
      await fetchOpenOrders();
      const newNumber =
        data?.created?.orderNumber ||
        String(data?.created?.id || "").slice(-6).toUpperCase();
      toast.success(result.queued
        ? `Ticket dividido en este dispositivo · nuevo #${newNumber} · pendiente de sincronizar`
        : `Ticket dividido · nuevo #${newNumber}`);
    } catch (err: any) {
      toast.error(
        "No se pudo dividir: " +
          (err?.response?.data?.error || err?.message || "fallo desconocido"),
      );
      throw err;
    }
  };

  // VALIDACIÓN DE ROL
  // FASE 6: WAITER puede acceder en modo "préstamo de caja" (cuando la
  // tablet está configurada como CAJA). El layout oculta funciones de
  // dinero vía isLoanMode. Para tablets MESERO el redirect a /meseros
  // se hace en useTPVAuth antes de llegar aquí.
  useEffect(() => {
    if (mounted && currentEmployee) {
      const allowedRoles = ["CASHIER", "OWNER", "ADMIN", "MANAGER", "WAITER"];
      if (!allowedRoles.includes(currentEmployee.role)) {
        console.warn(
          `[SECURITY] Acceso denegado a /pos/menu: rol ${currentEmployee.role} no autorizado`
        );
        router.replace("/");
      }
    }
  }, [mounted, currentEmployee, router]);

  // Abrir cajón monedero: dispara el pulso ESC/POS a la(s) impresora(s)
  // CASHIER (el cajón va físicamente conectado a la de mostrador).
  const handleOpenCashDrawer = useCallback(async () => {
    const t = toast.loading("Abriendo cajón…");
    try {
      const res = await openCashDrawer(printers);
      if (res.ok > 0) {
        toast.success("Cajón abierto", { id: t });
      } else {
        toast.error(res.failed[0]?.error || "No se pudo abrir el cajón", {
          id: t,
        });
      }
    } catch (err: any) {
      toast.error("Error al abrir cajón: " + (err?.message || "fallo"), {
        id: t,
      });
    }
  }, [printers]);

  // Sincronizar ahora: hace DOS cosas.
  //   1. Refresca el catálogo (re-baja menú/categorías ignorando el TTL) para
  //      que un producto recién dado de alta en /admin/menu se vea al instante
  //      sin esperar la ventana fresca de 5 min.
  //   2. Vacía la cola offline (también corre sola en intervalo) y reporta
  //      cuántas transacciones quedaban pendientes.
  const handleSyncNow = useCallback(async () => {
    // 1. Forzar refresh del catálogo en la página del menú (escucha el evento).
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(CATALOG_REFRESH_EVENT));
    }

    // 2. Vaciar la cola offline.
    const pending = useOfflineStore.getState().getUnsyncedTransactions().length;
    if (pending === 0) {
      toast.success("Catálogo actualizado ✓");
      return;
    }
    const t = toast.loading(
      `Sincronizando ${pending} pendiente${pending === 1 ? "" : "s"}…`,
    );
    try {
      await syncOfflineQueue();
      const left = useOfflineStore.getState().getUnsyncedTransactions().length;
      if (left === 0) {
        toast.success("Sincronización completa ✓", { id: t });
      } else {
        toast.warning(`Quedan ${left} sin sincronizar`, { id: t });
      }
    } catch (err: any) {
      toast.error("Error al sincronizar: " + (err?.message || "fallo"), {
        id: t,
      });
    }
  }, []);

  if (!mounted) return <div className="h-[100dvh] w-full bg-surf-0" />;

  return (
    <div className="flex h-[100dvh] w-full bg-surf-0 overflow-hidden font-sans text-tx-pri">
      {reprintKitchenOrder && (
        <ReprintKitchenModal
          isOpen={!!reprintKitchenOrder}
          onClose={() => setReprintKitchenOrder(null)}
          printers={printers}
          config={kitchenConfig}
          orderNumber={
            reprintKitchenOrder.orderNumber ||
            String(reprintKitchenOrder.id).slice(-6).toUpperCase()
          }
          orderType={reprintKitchenOrder.orderType || null}
          tableNumber={
            reprintKitchenOrder.table?.name ||
            reprintKitchenOrder.tableNumber ||
            null
          }
          customerName={
            reprintKitchenOrder.customerName ||
            reprintKitchenOrder.user?.name ||
            null
          }
          items={(reprintKitchenOrder.items || []).map((it: any) => {
            const itemOverride = (it.menuItem?.printerGroups ?? [])
              .map((m: any) => m.printerGroup?.id)
              .filter((id: unknown): id is string => Boolean(id));
            const categoryDefault = (it.menuItem?.category?.printerGroups ?? [])
              .map((m: any) => m.printerGroup?.id)
              .filter((id: unknown): id is string => Boolean(id));
            return {
              id: String(it.id),
              name: it.name || it.menuItem?.name || "Producto",
              quantity: Number(it.quantity ?? 1),
              notes: it.notes || null,
              kitchenDetail: comboKitchenDetail(it.menuItem),
              comboParts: comboPartsFromOrderItem(it),
              printerGroupIds:
                itemOverride.length > 0 ? itemOverride : categoryDefault,
              modifiers: (it.modifiers || []).map((m: any) => ({
                name: m.name || m.modifier?.name || "",
                priceAdd: Number(m.priceAdd ?? m.price ?? 0),
              })),
              seatNumber:
                typeof it.seatNumber === "number" ? it.seatNumber : null,
            };
          })}
        />
      )}

      {changeTypeOrder && (
        <ChangeOrderTypeModal
          isOpen={!!changeTypeOrder}
          onClose={() => setChangeTypeOrder(null)}
          orderId={changeTypeOrder.id}
          currentType={changeTypeOrder.orderType ?? null}
          currentAddress={changeTypeOrder.deliveryAddress ?? null}
          onSuccess={() => {
            setChangeTypeOrder(null);
            fetchOpenOrders();
          }}
        />
      )}

      {moveOrder?.table && moveOrder.orderType === "DINE_IN" ? (
        <MoveTableModal
          source={{
            id: moveOrder.id,
            orderNumber: moveOrder.orderNumber || String(moveOrder.id).slice(-6).toUpperCase(),
            table: moveOrder.table,
          }}
          onClose={() => setMoveOrder(null)}
          onSuccess={() => {
            setMoveOrder(null);
            useActiveOrderStore.getState().clear();
            const ticketState = useTicketStore.getState();
            ticketState.closeTicket(ticketState.activeIndex);
            fetchOpenOrders();
            router.replace("/pos/order-type");
          }}
        />
      ) : moveOrder && (
        <MergeTableModal
          isOpen={!!moveOrder}
          onClose={() => setMoveOrder(null)}
          source={{
            id: moveOrder.id,
            orderNumber:
              moveOrder.orderNumber ||
              String(moveOrder.id).slice(-6).toUpperCase(),
            total: Number(moveOrder.total ?? 0),
            customerName:
              moveOrder.customerName ?? moveOrder.user?.name ?? null,
            table: moveOrder.table ?? null,
            tableNumber: moveOrder.tableNumber ?? null,
            itemsCount: Array.isArray(moveOrder.items)
              ? moveOrder.items.length
              : 0,
          }}
          onSuccess={() => {
            setMoveOrder(null);
            useActiveOrderStore.getState().clear();
            fetchOpenOrders();
            router.replace("/pos/order-type");
          }}
        />
      )}

      {splitOrder && (
        <SplitOrderModal
          isOpen={!!splitOrder}
          onClose={() => setSplitOrder(null)}
          orderNumber={
            splitOrder.orderNumber ||
            String(splitOrder.id).slice(-6).toUpperCase()
          }
          items={(splitOrder.items || []).map((item: any) => ({
            id: String(item.id),
            name: item.name || item.menuItem?.name || "Producto",
            quantity: Number(item.quantity ?? 1),
            subtotal: Number(
              item.subtotal ??
                Number(item.unitPrice ?? item.price ?? 0) *
                  Number(item.quantity ?? 1),
            ),
            seatNumber:
              typeof item.seatNumber === "number" ? item.seatNumber : null,
          }))}
          onConfirm={handleConfirmActiveSplit}
        />
      )}

      {showCatalogSettings && (
        <CatalogSettingsSheet onClose={() => setShowCatalogSettings(false)} />
      )}

      {/* Overlay "Preparando cobro" — cubre el catálogo/ticket entre el tap en
          "Cobrar" (pantalla de inicio o sidebar) y la apertura del PaymentModal,
          para que el cobro se sienta directo y no se vea el ticket editable.
          z-[98]: sobre catálogo/sidebar, debajo del PaymentModal (z-[100]). */}
      {chargingIntent && !payOrder && (
        <div
          className="fixed inset-0 z-[98] flex flex-col items-center justify-center gap-4 bg-surf-0 font-sans"
          role="status"
          aria-live="polite"
        >
          <div className="h-10 w-10 animate-spin rounded-full border-[3px] border-[var(--brand)] border-t-transparent" />
          <p className="text-[16px] text-tx-sec">
            Preparando cobro…
          </p>
        </div>
      )}

      {payOrder && !isLoanMode && (
        <PaymentModal
          isOpen={!!payOrder}
          orderId={payOrder.id}
          onClose={cancelPayment}
          orderNumber={payOrder.orderNumber || String(payOrder.id).slice(-6).toUpperCase()}
          tableName={payOrder.table?.name || payOrder.tableNumber || undefined}
          total={Number(payOrder.total ?? 0)}
          discount={Number(payOrder.discount ?? 0)}
          requiresDiscountOverride={!canApplyDiscount}
          onApplyDiscount={handleApplyPaymentDiscount}
          items={(payOrder.items || []).map((i: any) => ({
            name: i.name || i.menuItem?.name || "Producto",
            quantity: i.quantity ?? 1,
            subtotal: Number(i.subtotal ?? 0),
            seatNumber:
              typeof i.seatNumber === "number" ? i.seatNumber : null,
          }))}
          onConfirm={handleConfirmPayment}
          onFinish={finishPayment}
          onPrintReceipt={() => printPaidReceiptRef.current?.()}
          orderType={payOrder.orderType}
          // En una cuenta ya enviada el repartidor puede asignarse después.
          driver={payOrder.deliveryDriverId ? "assigned" : "optional"}
          settings={paymentSettings(tpvConfig.extra)}
          employeeAccountEnabled={tpvConfig.employeeAccountEnabled}
          transferAccount={transferAccountFrom(ticketConfig)}
        />
      )}

      {/* LAYOUT PRINCIPAL — Grid 75/25 (col-span-3 catálogo, col-span-1 ticket).
          En móvil se colapsa a una sola columna y el toggle FAB alterna vista. */}
      <div
        className="flex h-full w-full flex-1 select-none overflow-hidden bg-surf-0 font-outfit md:grid"
        style={{ gridTemplateColumns: `minmax(0,1fr) ${sidebarWidth}px` }}
      >
        {/* CATALOGO — col-span-3 (75%) */}
        <div
          className={`${mobileView === "menu" ? "flex" : "hidden"} relative min-h-0 min-w-0 w-full flex-col overflow-hidden border-r border-bd bg-surf-0 md:flex`}
        >
          {/* FASE 6 · BANNER MODO PRÉSTAMO */}
          {isLoanMode && (
            <p role="note" className="shrink-0 border-b border-bd bg-surf-2 px-4 py-2 text-center text-[14px] text-tx-sec">
              {currentEmployee?.name || "Mesero"}: puedes tomar pedidos y mandarlos a cocina. Cobra la caja.
            </p>
          )}

          {/* TOP BAR: busqueda rapida + cuentas frecuentes. */}
          <header className="z-10 flex h-[64px] shrink-0 items-center gap-2 border-b border-bd bg-surf-1 px-3">
            <div className="flex shrink-0 items-center gap-2">
              {/* La navegación vive en el Panel de Inicio (menú único). Desde el
                  catálogo solo se regresa al Panel con este botón. */}
              <button
                type="button"
                onClick={() => {
                  // En una tablet de MESERO, el "inicio" del mesero es la planta
                  // de mesas, no el panel del POS. Sin esto, tras un pedido para
                  // llevar (botón Llevar) el mesero quedaba varado en el TPV
                  // normal sin forma clara de volver a /meseros.
                  const deviceRole =
                    typeof window !== "undefined"
                      ? localStorage.getItem("deviceRole")
                      : null;
                  const isWaiterDevice = isLoanMode && deviceRole === "WAITER";
                  router.push(isWaiterDevice ? "/meseros" : "/pos/order-type");
                }}
                aria-label="Volver al inicio"
                title="Inicio"
                className="flex h-[48px] items-center gap-2 rounded-md border border-bd-strong bg-surf-2 px-3 text-[15px] font-semibold text-tx-pri active:bg-surf-hover"
              >
                <Home size={18} aria-hidden />
                <span className="hidden sm:inline">Inicio</span>
              </button>
            </div>

            <label className="flex h-[48px] min-w-0 flex-1 items-center gap-2 rounded-md border border-bd-strong bg-surf-2 pl-3 focus-within:border-[var(--brand)]">
              <Search size={18} className="shrink-0 text-tx-sec" aria-hidden />
              <input
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                aria-label="Buscar producto"
                placeholder="Buscar producto"
                className="h-full min-w-0 flex-1 bg-transparent text-[16px] text-tx-pri outline-none placeholder:text-tx-sec"
              />
              {searchQuery && (
                <button type="button" onClick={() => setSearchQuery("")} aria-label="Borrar búsqueda" className="flex h-[46px] w-[46px] shrink-0 items-center justify-center text-tx-sec">
                  <X size={20} aria-hidden />
                </button>
              )}
            </label>

            <div className="flex items-center gap-3 shrink-0">
              {showVoiceOrderDictation && <VoiceOrderDictation />}
              <TopActionsDropdown
                hasActiveOrder={!!activeOrderId}
                onOpenDrawer={handleOpenCashDrawer}
                onReprintKitchen={handleReprintActiveKitchen}
                onReprintReceipt={handleReprintActiveReceipt}
                onRenameOrder={handleRenameActiveOrder}
                onChangeOrderType={handleChangeActiveOrderType}
                onMoveOrder={handleMoveActiveOrder}
                onSplitOrder={handleSplitActiveOrder}
                onDeleteOrder={handleDeleteActiveOrder}
                onSync={handleSyncNow}
                onOpenCatalogSettings={() => setShowCatalogSettings(true)}
              />
            </div>
          </header>

          {/* PAGE CONTENT — catálogo aprovecha el alto disponible */}
          <main className="flex-1 overflow-hidden flex flex-col min-h-0">
            {children}
          </main>
          {/* Celular: el ticket está en otra vista. Barra propia, no flotante:
              el botón flotante caía encima de los productos y de Cobrar. */}
          <div className="shrink-0 border-t border-bd bg-surf-1 p-2 md:hidden">
            <TouchButton tone={itemCount > 0 ? "primary" : "neutral"} onClick={() => setMobileView("ticket")} className="w-full">
              Ver ticket{itemCount > 0 && ` · ${itemsLabel(itemCount)}`}
            </TouchButton>
          </div>
        </div>

        {/* TICKET LATERAL — col-span-1 (25%) */}
        <div
          className={`${mobileView === "ticket" ? "flex" : "hidden"} relative z-20 min-h-0 w-full flex-col md:flex`}
        >
          <div className="shrink-0 bg-surf-0 px-3 pt-3 md:hidden">
            <TouchButton onClick={() => setMobileView("menu")} className="w-full">Agregar productos</TouchButton>
          </div>
          <SidebarTicket onOpenShift={() => setShowShift(true)} isShiftOpen={!!shiftOpen} isLoanMode={isLoanMode} />
        </div>
      </div>

      {showShift && currentEmployee && (
        <ShiftModal
          employee={currentEmployee}
          onShiftOpened={() => { void openCashDrawer(printers).catch(() => {}); }}
          onClose={() => {
            setShowShift(false);
            fetchShift();
          }}
          onShiftClosed={() => {
            // Turno cerrado → botar a la pantalla de PIN. El cache queda en
            // false (lo pone ShiftModal), así que al re-loguear el hub manda
            // directo a /pos/shift/open con el botón "Abrir Turno Ahora".
            setShowShift(false);
            logout();
            router.replace("/locked");
          }}
        />
      )}
    </div>
  );
}
