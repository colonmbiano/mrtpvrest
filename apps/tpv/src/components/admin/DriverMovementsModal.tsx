"use client";
import { useEffect, useState } from "react";
import { requestControlText } from "@/lib/request-control-text";
import api from "@/lib/api";
import { apiOrQueue } from "@/lib/offline";

type Movement = {
  id: string;
  type: "INCOME" | "EXPENSE" | "RETURN" | "FLOAT";
  category: string;
  amount: number;
  description: string | null;
  createdAt: string;
  photoUrl?: string | null;
  receiptStatus?: string;
  receiptReason?: string | null;
};

type DriverOrder = {
  id: string;
  orderNumber: string;
  status: string;
  paymentMethod: string | null;
  paymentStatus: string | null;
  total: number;
  deliveryFee: number | null;
  tip: number | null;
  cashCollected: boolean;
  transferVerified: boolean;
  transferVerifiedAt: string | null;
  customer: string | null;
  customerPhone: string | null;
  deliveryAddress: string | null;
  createdAt: string;
};

type ShippingVariant = { variant: string; count: number; amount: number };

type OrdersSummary = {
  count: number;
  total: number;
  deliveryFees: number;
  tips: number;
  byMethod: Record<string, number>;
  unverifiedTransferCount?: number;
  unverifiedTransferTotal?: number;
  // Desglose de envíos por variante/zona del turno (Lluvia, Noche, local…).
  shippingTotal?: number;
  shippingByVariant?: ShippingVariant[];
};

type CashSummary = {
  float: number;
  income: number;
  expense: number;
  returned: number;
  balance: number;
};

type Props = {
  driver: { id: string; name: string } | null;
  onClose: () => void;
  onRefresh: () => void;
  accent: string;
  // Quién puede ejecutar el corte (cerrar la caja del repartidor). El backend
  // exige rol ADMIN/OWNER/MANAGER; sin esto el botón daría 403.
  canCut?: boolean;
};

const PAYMENT_LABELS: Record<string, string> = {
  CASH: "Efectivo",
  TRANSFER: "Transferencia",
  CARD: "Tarjeta",
  OTHER: "Otro",
};

export default function DriverMovementsModal({ driver, onClose, onRefresh, accent, canCut }: Props) {
  const [tab, setTab] = useState<"movimientos" | "pedidos">("movimientos");
  const [movements, setMovements] = useState<Movement[]>([]);
  const [summary, setSummary] = useState<CashSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [cutting, setCutting] = useState(false);
  const [countedCash, setCountedCash] = useState("");
  const [differenceReason, setDifferenceReason] = useState("");
  const [orders, setOrders] = useState<DriverOrder[]>([]);
  const [ordersSummary, setOrdersSummary] = useState<OrdersSummary | null>(null);
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [ordersLoaded, setOrdersLoaded] = useState(false);
  // Corrección de método de pago: qué pedido tiene abierto el selector y si
  // hay una corrección en vuelo (bloquea los botones para evitar doble envío).
  const [correctingFor, setCorrectingFor] = useState<string | null>(null);
  const [savingMethod, setSavingMethod] = useState(false);

  // Form state
  const [type, setType] = useState<"EXPENSE" | "RETURN">("EXPENSE");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  // Gasto a crédito: si se marca, el gasto NO baja el corte del repartidor ni
  // la caja — se registra como cuenta por pagar (deuda del restaurante).
  const [pendingDebt, setPendingDebt] = useState(false);

  // Asignar fondo de cambio al repartidor (solo roles financieros). El efecto
  // en el turno depende del origen: "CAJA" = el efectivo sale del cajón y
  // regresa al corte del repartidor (neto cero, NO toca el esperado; solo se
  // simula en la caja del repartidor); "EXTERNO" = dinero de fuera que el
  // repartidor devuelve al liquidar (SÍ suma al esperado del turno).
  const [floatAmount, setFloatAmount] = useState("");
  const [floatDesc, setFloatDesc] = useState("");
  const [floatSource, setFloatSource] = useState<"CAJA" | "EXTERNO">("CAJA");
  const [floatPurpose, setFloatPurpose] = useState<"CAMBIO" | "COMPRAS">("CAMBIO");
  const [assigningFloat, setAssigningFloat] = useState(false);

  // Inventariar compras del repartidor (entrada de stock, SIN dinero). El gasto
  // ya está en su corte; esto solo suma al inventario. Offline-first vía
  // apiOrQueue (Idempotency-Key) — el backend es idempotente por movementId.
  const [ingredients, setIngredients] = useState<Array<{ id: string; name: string; unit?: string }>>([]);
  const [invFor, setInvFor] = useState<string | null>(null);
  const [invLines, setInvLines] = useState<Array<{ ingredientId: string; qty: string }>>([{ ingredientId: "", qty: "" }]);
  const [invSaving, setInvSaving] = useState(false);
  const [invDone, setInvDone] = useState<Set<string>>(new Set());

  // Categorías canónicas — mismas que la app de delivery y el catálogo de gastos
  // (OperatingExpenseCategory), para que repartidor/turno/reportes coincidan.
  const categories = [
    { value: "GASOLINA", label: "⛽ Gasolina" },
    { value: "COMPRAS", label: "🛒 Compras / Insumos" },
    { value: "MANTENIMIENTO", label: "🔧 Mantenimiento" },
    { value: "CASETAS", label: "🛣️ Casetas / Peaje" },
    { value: "OTROS", label: "📝 Otros" },
  ];

  async function fetchMovements() {
    if (!driver) return;
    try {
      setLoading(true);
      const { data } = await api.get(`/api/driver-cash/${driver.id}/movements`);
      setMovements(data.movements);
      setSummary(data.summary || null);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }

  async function fetchOrders() {
    if (!driver) return;
    try {
      setLoadingOrders(true);
      const { data } = await api.get(`/api/driver-cash/${driver.id}/orders`);
      setOrders(data.orders || []);
      setOrdersSummary(data.summary || null);
      setOrdersLoaded(true);
    } catch (e) {
      console.error(e);
    } finally {
      setLoadingOrders(false);
    }
  }

  // Set de pedidos cuya verificación de transferencia está en vuelo (evita
  // doble tap mientras responde el backend).
  const [verifyingIds, setVerifyingIds] = useState<Set<string>>(new Set());
  const [mpMovements, setMpMovements] = useState<Array<{
    id: string;
    amount: number;
    channel: string;
    dateApproved: string | null;
    speiTrackingKey: string | null;
    cardLastFour: string | null;
    authorizationCode: string | null;
    referenceText: string;
    alreadyVerifiedOrder: { orderId: string; orderNumber: string } | null;
    suggestedOrder: { orderId: string; orderNumber: string; customerName: string | null; orderTotal: number } | null;
  }>>([]);
  const [mpOpen, setMpOpen] = useState(false);
  const [mpLoading, setMpLoading] = useState(false);
  const [mpAutoVerifying, setMpAutoVerifying] = useState(false);

  async function fetchMpMovements() {
    if (!driver) return;
    setMpLoading(true);
    try {
      const { data } = await api.get(`/api/driver-cash/mercadopago/movements?driverId=${driver.id}&limit=25`);
      setMpMovements(Array.isArray(data?.movements) ? data.movements : []);
      setMpOpen(true);
    } catch (e: unknown) {
      const err = e as { response?: { data?: { error?: string } } };
      alert(err?.response?.data?.error || "No se pudo consultar Mercado Pago.");
    } finally {
      setMpLoading(false);
    }
  }

  async function autoVerifyWithMp() {
    if (!driver || mpAutoVerifying) return;
    setMpAutoVerifying(true);
    try {
      const { data } = await api.post("/api/driver-cash/mercadopago/auto-verify", {
        driverId: driver.id,
      });
      await fetchOrders();
      if (mpOpen) await fetchMpMovements();
      const count = Number(data?.verifiedCount || 0);
      alert(
        count > 0
          ? `✓ Se verificaron automáticamente ${count} pedido(s) contra tu cuenta de Mercado Pago.`
          : "No se encontraron coincidencias nuevas en Mercado Pago para las transferencias pendientes."
      );
    } catch (e: unknown) {
      const err = e as { response?: { data?: { error?: string } } };
      alert(err?.response?.data?.error || "No se pudo auto-verificar con Mercado Pago.");
    } finally {
      setMpAutoVerifying(false);
    }
  }

  async function verifyOrderWithMpReference(orderId: string, referenceText: string) {
    if (!driver) return;
    setVerifyingIds((p) => new Set(p).add(orderId));
    try {
      await api.patch(`/api/driver-cash/${driver.id}/orders/${orderId}/verify-transfer`, {
        verified: true,
        reference: referenceText,
      });
      await fetchOrders();
      await fetchMpMovements();
    } catch (e: unknown) {
      const err = e as { response?: { data?: { error?: string } } };
      alert(err?.response?.data?.error || "No se pudo aplicar la referencia de Mercado Pago.");
    } finally {
      setVerifyingIds((p) => { const n = new Set(p); n.delete(orderId); return n; });
    }
  }

  // Verificar / desverificar el cobro por transferencia de un pedido. El admin
  // confirma contra su banco que el SPEI llegó. Optimista: actualiza la fila al
  // instante y revierte si el backend falla.
  async function toggleTransferVerified(o: DriverOrder) {
    if (!driver || verifyingIds.has(o.id)) return;
    const next = !o.transferVerified;
    const detail = (await requestControlText(next ? "Referencia bancaria (mínimo 5 caracteres):" : "Motivo para retirar la verificación:"));
    if (!detail || detail.trim().length < 5) return;
    setVerifyingIds((p) => new Set(p).add(o.id));
    setOrders((prev) =>
      prev.map((x) => (x.id === o.id ? { ...x, transferVerified: next } : x)),
    );
    setOrdersSummary((s) =>
      s
        ? {
            ...s,
            unverifiedTransferCount: Math.max(0, (s.unverifiedTransferCount || 0) + (next ? -1 : 1)),
            unverifiedTransferTotal: Math.max(0, (s.unverifiedTransferTotal || 0) + (next ? -o.total : o.total)),
          }
        : s,
    );
    try {
      await api.patch(`/api/driver-cash/${driver.id}/orders/${o.id}/verify-transfer`, { verified: next,
        ...(next ? { reference: detail.trim() } : { reason: detail.trim() }) });
    } catch (e) {
      console.error(e);
      // Revertir
      setOrders((prev) =>
        prev.map((x) => (x.id === o.id ? { ...x, transferVerified: !next } : x)),
      );
      alert("No se pudo actualizar la verificación. Intenta de nuevo.");
    } finally {
      setVerifyingIds((p) => { const n = new Set(p); n.delete(o.id); return n; });
    }
  }

  useEffect(() => {
    if (!driver) return;
    let cancelled = false;
    // Arranque diferido (ver impresoras): evita set-state-in-effect.
    queueMicrotask(() => { if (!cancelled) fetchMovements(); });
    return () => { cancelled = true; };
  }, [driver]);

  // Carga diferida de pedidos: solo al abrir la pestaña por primera vez.
  // Arranque diferido a microtask (ver fetchMovements arriba): fetchOrders
  // hace setLoadingOrders síncrono y dispara set-state-in-effect en el lint.
  useEffect(() => {
    if (!(tab === "pedidos" && !ordersLoaded && !loadingOrders)) return;
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) fetchOrders(); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  async function handleAddMovement(e: React.FormEvent) {
    e.preventDefault();
    if (!driver || !(Number(amount) > 0)) { alert("Monto inválido"); return; }
    if (!category) { alert("Selecciona una categoría"); return; }

    try {
      setAdding(true);
      await api.post(`/api/driver-cash/${driver.id}/movements`, {
        type,
        category,
        amount: Number(amount),
        description,
        ...(type === "EXPENSE" && pendingDebt ? { pending: true } : {}),
      });
      setAmount("");
      setDescription("");
      setCategory("");
      setPendingDebt(false);
      fetchMovements();
      onRefresh();
    } catch (err: unknown) {
      const e2 = err as { response?: { data?: { error?: string } } };
      alert(e2?.response?.data?.error || "Error al registrar movimiento");
    } finally {
      setAdding(false);
    }
  }

  // Asigna fondo de cambio al repartidor (movimiento FLOAT). El backend valida
  // rol admin; el origen decide el efecto: CAJA no toca el esperado del turno
  // (sale y regresa), EXTERNO sí suma (se espera de vuelta al corte).
  async function handleAssignFloat(e: React.FormEvent) {
    e.preventDefault();
    if (assigningFloat || !driver || !Number.isFinite(Number(floatAmount)) || Number(floatAmount) <= 0) return;
    try {
      setAssigningFloat(true);
      await api.post(`/api/driver-cash/${driver.id}/float`, {
        amount: Number(floatAmount),
        description: floatDesc,
        source: floatSource,
        purpose: floatPurpose,
      });
      setFloatAmount("");
      setFloatDesc("");
      fetchMovements();
      onRefresh();
    } catch (err: unknown) {
      const e2 = err as { response?: { data?: { error?: string } } };
      alert(e2?.response?.data?.error || "No se pudo asignar el fondo");
    } finally {
      setAssigningFloat(false);
    }
  }

  // Corrige el método de pago de un pedido YA cobrado (p. ej. el repartidor
  // cobró en efectivo pero se registró como transferencia). El backend ajusta
  // la caja del repartidor en la misma transacción: si pasa a efectivo, ese
  // monto entra como ingreso a su corte; si deja de serlo, se retira (salvo que
  // el corte ya esté cerrado, donde avisa con `cashAdjusted: 'locked'`).
  async function correctPaymentMethod(order: DriverOrder, method: string) {
    if (savingMethod) return;
    const reason = (await requestControlText("Motivo de la corrección del pago (mínimo 5 caracteres):"));
    if (!reason || reason.trim().length < 5) return;
    setSavingMethod(true);
    try {
      const { data } = await api.put(`/api/orders/${order.id}/correct-payment-method`, {
        paymentMethod: method,
        reason: reason.trim(),
      });
      // Refleja el cambio en la fila sin re-fetch inmediato.
      setOrders((prev) =>
        prev.map((o) =>
          o.id === order.id ? { ...o, paymentMethod: method, cashCollected: method === "CASH" } : o,
        ),
      );
      setCorrectingFor(null);
      // La caja cambió: recargar movimientos/resumen del repartidor y el panel.
      fetchMovements();
      fetchOrders();
      onRefresh();
      if (data?.cashAdjusted === "locked") {
        alert(
          "Método corregido. Aviso: el corte de este repartidor ya estaba cerrado, " +
            "así que la caja no se ajustó automáticamente. Ajústalo a mano si aplica.",
        );
      }
    } catch (e: unknown) {
      const err = e as { response?: { data?: { error?: string } } };
      alert(err?.response?.data?.error || "No se pudo corregir el método de pago");
    } finally {
      setSavingMethod(false);
    }
  }

  // Catálogo de insumos (una vez) para inventariar las compras del repartidor.
  useEffect(() => {
    let cancelled = false;
    api.get("/api/purchases/lookup/ingredients")
      .then((r) => { if (!cancelled) setIngredients(Array.isArray(r.data) ? r.data : []); })
      .catch(() => { /* sin inventario: el botón no aparece útil, no rompe */ });
    return () => { cancelled = true; };
  }, []);

  function openInventory(mId: string) {
    setInvFor((cur) => (cur === mId ? null : mId));
    setInvLines([{ ingredientId: "", qty: "" }]);
  }
  function setLine(i: number, patch: Partial<{ ingredientId: string; qty: string }>) {
    setInvLines((prev) => prev.map((l, li) => (li === i ? { ...l, ...patch } : l)));
  }
  async function submitInventory(mId: string) {
    const items = invLines
      .filter((l) => l.ingredientId && Number(l.qty) > 0)
      .map((l) => ({ ingredientId: l.ingredientId, qty: Number(l.qty) }));
    if (items.length === 0) { alert("Agrega al menos un insumo con cantidad"); return; }
    setInvSaving(true);
    // Offline-first: si no hay red, se encola y sincroniza luego (idempotente).
    const res = await apiOrQueue("adjustment", "POST", "/api/driver-cash/inventory-in", { movementId: mId, items });
    setInvSaving(false);
    if (res.ok) {
      setInvDone((prev) => new Set(prev).add(mId));
      setInvFor(null);
    } else {
      alert(res.error || "No se pudo inventariar");
    }
  }

  // Cierra la caja del repartidor: aprueba TODOS los movimientos pendientes y
  // genera su DriverCashCut (el backend recalcula los totales, no confía en el
  // cliente). Tras el corte la lista queda vacía y se refresca el panel.
  async function handleCut() {
    if (!driver || !movements.length) return;
    const bal = summary?.balance ?? 0;
    if (countedCash.trim() === "" || !Number.isFinite(Number(countedCash)) || Number(countedCash) < 0) {
      alert("Captura el efectivo que realmente recibiste."); return;
    }
    if (Math.abs(Number(countedCash) - bal) >= 0.01 && differenceReason.trim().length < 5) {
      alert("Escribe el motivo de la diferencia."); return;
    }
    if (!window.confirm(
      `¿Cerrar el corte de ${driver.name}?\n\n` +
      `Esperado: $${bal.toFixed(2)}\nRecibido: $${Number(countedCash).toFixed(2)}\n` +
      `Movimientos: ${movements.length}\n\n` +
      `Se aprueban todos los movimientos pendientes. No se puede deshacer.`
    )) return;
    try {
      setCutting(true);
      const { data } = await api.post(`/api/driver-cash/${driver.id}/cut`, { countedCash: Number(countedCash), differenceReason: differenceReason.trim() });
      await fetchMovements();
      onRefresh();
      setCountedCash(""); setDifferenceReason("");
      alert(data.alreadyClosed ? "Ese corte ya estaba recibido; no se creó otro." : `Corte registrado. Recibido: $${Number(data.countedCash).toFixed(2)} · Diferencia: $${Number(data.cashDifference).toFixed(2)}`);
    } catch (e: unknown) {
      const err = e as { response?: { data?: { error?: string } } };
      alert(err?.response?.data?.error || "No se pudo realizar el corte");
    } finally {
      setCutting(false);
    }
  }

  async function saveReceipt(movementId: string, photo?: File) {
    if (!driver) return;
    const form = new FormData();
    if (photo) form.append("photo", photo);
    else {
      const reason = (await requestControlText("Motivo para autorizar este gasto sin comprobante (mínimo 5 caracteres):"));
      if (!reason || reason.trim().length < 5) return;
      form.append("reason", reason.trim());
    }
    try {
      await api.post(`/api/driver-cash/${driver.id}/movements/${movementId}/receipt`, form);
      await fetchMovements(); onRefresh();
    } catch (e: unknown) { alert((e as { response?: { data?: { error?: string } } }).response?.data?.error || "No se pudo guardar el comprobante."); }
  }

  if (!driver) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={onClose} />
      <div
        className="relative w-full max-w-lg bg-[var(--surf)] border border-[var(--border)] rounded-[2rem] shadow-2xl flex flex-col max-h-[90vh] overflow-hidden"
      >
        <div className="p-6 border-b border-[var(--border)] flex justify-between items-center bg-[var(--bg)]">
          <div>
            <h2 className="text-xl font-black text-white">💰 Caja del Repartidor</h2>
            <p className="text-xs font-bold" style={{ color: accent }}>{driver.name}</p>
          </div>
          <button onClick={onClose} className="text-[var(--text-secondary)] hover:text-white text-2xl">✕</button>
        </div>

        {/* Pestañas */}
        <div className="flex border-b border-[var(--border)] bg-[var(--bg)] px-6">
          {([
            { key: "movimientos", label: "Movimientos" },
            { key: "pedidos", label: "Pedidos del turno" },
          ] as const).map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className="relative py-3 px-4 text-xs font-semibold uppercase tracking-widest transition-colors"
              style={{ color: tab === t.key ? "var(--text-primary)" : "var(--text-secondary)" }}
            >
              {t.label}
              {tab === t.key && (
                <span
                  className="absolute left-0 right-0 -bottom-px h-0.5 rounded-full"
                  style={{ background: accent }}
                />
              )}
            </button>
          ))}
        </div>

        {tab === "movimientos" && (
        <div className="flex-1 overflow-y-auto p-6 space-y-8">
          {/* Formulario */}
          <form onSubmit={handleAddMovement} className="space-y-4 bg-[var(--surf2)] p-4 rounded-2xl border border-[var(--border)]">
            <h3 className="text-xs font-semibold uppercase tracking-widest text-white/40">Registrar Nuevo</h3>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-[var(--text-secondary)] uppercase ml-1">Tipo</label>
                <select
                  value={type}
                  onChange={(e) => setType(e.target.value as "EXPENSE" | "RETURN")}
                  className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm text-white outline-none"
                >
                  <option value="EXPENSE">🔻 Gasto / Salida</option>
                  <option value="RETURN">🔄 Devolución</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-[var(--text-secondary)] uppercase ml-1">Categoría</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm text-white outline-none"
                >
                  <option value="" disabled>Selecciona…</option>
                  {categories.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-1 space-y-1">
                <label className="text-[10px] font-bold text-[var(--text-secondary)] uppercase ml-1">Monto ($)</label>
                <input
                  type="number"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0"
                  className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm text-white outline-none"
                  required
                />
              </div>
              <div className="col-span-2 space-y-1">
                <label className="text-[10px] font-bold text-[var(--text-secondary)] uppercase ml-1">Descripción / Incidencia</label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Ej: Gasolina, Ponchadura..."
                  className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm text-white outline-none"
                />
              </div>
            </div>

            {/* Gasto a crédito (cuenta por pagar) — solo aplica a gastos */}
            {type === "EXPENSE" && (
              <label className="flex items-center gap-3 rounded-xl bg-[var(--bg)] border border-[var(--border)] p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={pendingDebt}
                  onChange={(e) => setPendingDebt(e.target.checked)}
                  className="h-5 w-5 accent-[var(--brand-primary)]"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-bold text-white">Pendiente de pago (a crédito)</span>
                  <span className="block text-[10px] text-white/40">No baja el corte del repartidor ni la caja. Queda como cuenta por pagar.</span>
                </span>
              </label>
            )}

            <button
              type="submit"
              disabled={adding}
              className="w-full py-3 rounded-xl font-black text-sm uppercase tracking-widest transition-transform active:scale-95 disabled:opacity-50"
              style={{ background: accent, color: "var(--brand-fg)" }}
            >
              {adding ? "Registrando..." : "Guardar Movimiento"}
            </button>
          </form>

          {/* Única asignación de fondos, tanto para cambio como para compras. */}
          {canCut && (
            <form onSubmit={handleAssignFloat} className="space-y-4 bg-[var(--surf2)] p-4 rounded-2xl border border-[var(--border)]">
              <h3 className="text-xs font-semibold uppercase tracking-widest text-white/40">Asignar fondos</h3>

              <div className="space-y-1">
                <label htmlFor="driver-fund-purpose" className="text-[10px] font-bold text-[var(--text-secondary)] uppercase ml-1">Uso del fondo</label>
                <select id="driver-fund-purpose" value={floatPurpose}
                  onChange={(e) => setFloatPurpose(e.target.value as "CAMBIO" | "COMPRAS")}
                  disabled={assigningFloat}
                  className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm text-white outline-none">
                  <option value="CAMBIO">Dar cambio</option>
                  <option value="COMPRAS">Compras / Insumos</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] font-bold text-[var(--text-secondary)] uppercase ml-1">Origen del efectivo</label>
                <div className="grid grid-cols-2 gap-2">
                  {([
                    { value: "CAJA", label: "🏪 Desde caja", hint: "Sale del cajón y regresa al corte; no altera el esperado" },
                    { value: "EXTERNO", label: "💵 Desde fuera", hint: "Suma al esperado; se devuelve al corte" },
                  ] as const).map((opt) => {
                    const active = floatSource === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={active}
                        disabled={assigningFloat}
                        onClick={() => setFloatSource(opt.value)}
                        className="rounded-xl px-3 py-2 text-left border transition-colors"
                        style={{
                          background: active ? "color-mix(in srgb, var(--warning) 14%, transparent)" : "var(--bg)",
                          borderColor: active ? "var(--warning)" : "var(--border)",
                        }}
                      >
                        <div className="text-sm font-bold text-white">{opt.label}</div>
                        <div className="text-[10px] text-[var(--text-secondary)]">{opt.hint}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-1 space-y-1">
                  <label htmlFor="driver-fund-amount" className="text-[10px] font-bold text-[var(--text-secondary)] uppercase ml-1">Monto ($)</label>
                  <input
                    id="driver-fund-amount"
                    type="number"
                    min="0.01"
                    max="50000"
                    step="0.01"
                    inputMode="decimal"
                    disabled={assigningFloat}
                    value={floatAmount}
                    onChange={(e) => setFloatAmount(e.target.value)}
                    placeholder="0"
                    className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm text-white outline-none"
                    required
                  />
                </div>
                <div className="col-span-2 space-y-1">
                  <label htmlFor="driver-fund-description" className="text-[10px] font-bold text-[var(--text-secondary)] uppercase ml-1">Descripción (opcional)</label>
                  <input
                    id="driver-fund-description"
                    type="text"
                    maxLength={300}
                    disabled={assigningFloat}
                    value={floatDesc}
                    onChange={(e) => setFloatDesc(e.target.value)}
                    placeholder="Ej: verduras o cambio para el turno"
                    className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm text-white outline-none"
                  />
                </div>
              </div>

              <p className="text-[10px] text-[var(--text-secondary)] ml-1">
                {floatSource === "CAJA"
                  ? "Sale de la caja y se devuelve al liquidar, descontando las compras comprobadas. No es un ingreso nuevo."
                  : "Es dinero adicional de fuera del negocio. Se suma al efectivo esperado y se devuelve al liquidar, descontando las compras comprobadas."}
              </p>

              <button
                type="submit"
                disabled={assigningFloat || !Number.isFinite(Number(floatAmount)) || !(Number(floatAmount) > 0) || Number(floatAmount) > 50000}
                className="w-full py-3 rounded-xl font-black text-sm uppercase tracking-widest transition-transform active:scale-95 disabled:opacity-50"
                style={{ background: "var(--warning)", color: "var(--brand-fg)" }}
              >
                {assigningFloat ? "Asignando…" : "Asignar fondos"}
              </button>
            </form>
          )}

          {/* Balance + corte: cerrar la caja del repartidor (solo roles financieros) */}
          {canCut && (
            <div className="space-y-3">
              <label htmlFor="driver-counted-cash" className="block text-sm font-bold">Efectivo que recibiste del repartidor</label>
              <input id="driver-counted-cash" type="number" min="0" step="0.01" inputMode="decimal"
                value={countedCash} onChange={(e) => setCountedCash(e.target.value)}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-sm" />
              {countedCash.trim() !== "" && <p className="text-sm">Diferencia: ${(Number(countedCash) - (summary?.balance || 0)).toFixed(2)}</p>}
              {countedCash.trim() !== "" && Math.abs(Number(countedCash) - (summary?.balance || 0)) >= 0.01 && <>
                <label htmlFor="driver-difference-reason" className="block text-sm">Motivo de la diferencia</label>
                <input id="driver-difference-reason" maxLength={500} value={differenceReason} onChange={(e) => setDifferenceReason(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-sm" />
              </>}
              <div className="rounded-2xl bg-[var(--surf2)] border border-[var(--border)] p-4">
                <div className="text-[10px] font-bold uppercase tracking-widest text-white/40 mb-1">Balance a entregar</div>
                <div className="text-2xl font-black text-white tabular-nums">${(summary?.balance ?? 0).toFixed(0)}</div>
                <div className="text-[10px] text-[var(--text-secondary)] mt-1">
                  Fondo ${(summary?.float ?? 0).toFixed(0)} + Cobrado ${(summary?.income ?? 0).toFixed(0)} − Gastos ${(summary?.expense ?? 0).toFixed(0)}
                  {(summary?.returned ?? 0) > 0 ? ` − Devol. $${(summary?.returned ?? 0).toFixed(0)}` : ""}
                </div>
              </div>
              <button
                type="button"
                onClick={handleCut}
                disabled={cutting || movements.length === 0 || countedCash.trim() === "" || !Number.isFinite(Number(countedCash)) || Number(countedCash) < 0
                  || (Math.abs(Number(countedCash) - (summary?.balance || 0)) >= 0.01 && differenceReason.trim().length < 5)}
                className="w-full py-3.5 rounded-xl font-black text-sm uppercase tracking-widest transition-transform active:scale-95 disabled:opacity-40"
                style={{ background: accent, color: "var(--brand-fg)" }}
              >
                {cutting ? "Cerrando corte…" : movements.length === 0 ? "Sin movimientos para cortar" : "Cerrar corte del repartidor"}
              </button>
            </div>
          )}

          {/* Lista de Movimientos */}
          <div className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-widest text-white/40 ml-1">Pendiente de corte</h3>
            {loading ? (
              <p className="text-sm text-[var(--text-secondary)] animate-pulse">Cargando movimientos...</p>
            ) : movements.length === 0 ? (
              <p className="text-sm text-[var(--text-secondary)] italic">Sin movimientos pendientes de corte.</p>
            ) : (
              <div className="space-y-2">
                {movements.map((m) => {
                  const canInv = m.type === 'EXPENSE' && m.category === 'COMPRAS';
                  const done = invDone.has(m.id);
                  return (
                  <div
                    key={m.id}
                    className="rounded-xl bg-[var(--surf2)] border border-[var(--border)] overflow-hidden"
                  >
                    <div className="flex items-center justify-between p-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`w-8 h-8 rounded-lg flex items-center justify-center text-sm shrink-0 ${
                            m.type === 'INCOME' ? 'bg-green-500/10 text-green-400' :
                            m.type === 'EXPENSE' ? 'bg-red-500/10 text-red-400' :
                            m.type === 'FLOAT' ? '' :
                            'bg-blue-500/10 text-blue-400'
                          }`}
                          style={m.type === 'FLOAT' ? { color: "var(--warning)", background: "color-mix(in srgb, var(--warning) 12%, transparent)" } : undefined}
                        >
                          {m.type === 'INCOME' ? '↑' : m.type === 'EXPENSE' ? '↓' : m.type === 'FLOAT' ? '$' : '↺'}
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-white truncate">{m.description || m.category}</div>
                          {m.type === "EXPENSE" && <div className="mt-1 space-y-1.5 text-xs">
                            {m.photoUrl ? (
                              // Con comprobante: miniatura clicable al original.
                              <a href={m.photoUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 group">
                                <img src={m.photoUrl} alt={`Comprobante de ${m.description || m.category}`}
                                  className="h-10 w-10 rounded-lg object-cover border border-[var(--border)]" />
                                <span className="underline text-white/70 group-hover:text-white">Ver comprobante</span>
                              </a>
                            ) : m.receiptStatus === "EXCEPTION" ? (
                              // Excepción aprobada: etiqueta distintiva verde con el motivo.
                              <span className="inline-flex items-start gap-1 rounded-md px-2 py-1 font-semibold border"
                                style={{ color: "var(--success)", background: "color-mix(in srgb, var(--success) 12%, transparent)", borderColor: "color-mix(in srgb, var(--success) 25%, transparent)" }}>
                                ✓ Excepción autorizada{m.receiptReason ? `: ${m.receiptReason}` : ""}
                              </span>
                            ) : (
                              // Pendiente: alerta ámbar.
                              <span className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-amber-400 border border-amber-400/25 bg-amber-400/10">
                                ⚠ Comprobante pendiente
                              </span>
                            )}
                            <div className="flex flex-wrap items-center gap-3">
                              <label className="cursor-pointer underline text-white/60 hover:text-white">
                                {m.photoUrl ? "Cambiar foto" : "Adjuntar foto"}
                                <input aria-label={`Comprobante de ${m.description || m.category}`} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only"
                                  onChange={(e) => { const photo = e.target.files?.[0]; if (photo) void saveReceipt(m.id, photo); e.target.value = ""; }} />
                              </label>
                              {canCut && !m.photoUrl && m.receiptStatus !== "EXCEPTION" && <button type="button" className="font-semibold underline text-amber-400 hover:text-amber-300" onClick={() => void saveReceipt(m.id)}>Justificar excepción</button>}
                            </div>
                          </div>}
                          <div className="text-[10px] text-[var(--text-secondary)]">{new Date(m.createdAt).toLocaleTimeString("es-MX", { timeZone: "America/Mexico_City", hour: "2-digit", minute: "2-digit" })}</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {canInv && (done ? (
                          <span className="text-[9px] font-semibold uppercase tracking-wider px-2 py-1 rounded-md bg-green-500/10 text-green-400 border border-green-500/20">✓ Inventariado</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openInventory(m.id)}
                            className="text-[9px] font-semibold uppercase tracking-wider px-2 py-1 rounded-md bg-white/5 text-white/70 border border-white/10 hover:text-white active:scale-95"
                          >📦 Inventariar</button>
                        ))}
                        <div
                          className={`text-sm font-semibold ${
                            m.type === 'INCOME' ? 'text-green-400' :
                            m.type === 'EXPENSE' ? 'text-red-400' :
                            m.type === 'FLOAT' ? '' :
                            'text-blue-400'
                          }`}
                          style={m.type === 'FLOAT' ? { color: "var(--warning)" } : undefined}
                        >
                          {m.type === 'EXPENSE' ? '-' : ''}${m.amount.toFixed(0)}
                        </div>
                      </div>
                    </div>

                    {invFor === m.id && !done && (
                      <div className="border-t border-[var(--border)] p-3 space-y-2 bg-[var(--bg)]">
                        <div className="text-[9px] font-semibold uppercase tracking-widest text-white/40">¿Qué insumos entraron? (suma al inventario, no toca el dinero)</div>
                        {invLines.map((l, i) => (
                          <div key={i} className="flex gap-2">
                            <select
                              value={l.ingredientId}
                              onChange={(e) => setLine(i, { ingredientId: e.target.value })}
                              className="flex-1 bg-[var(--surf2)] border border-[var(--border)] rounded-lg px-2 py-2 text-xs text-white outline-none"
                            >
                              <option value="">Insumo…</option>
                              {ingredients.map((ing) => <option key={ing.id} value={ing.id}>{ing.name}</option>)}
                            </select>
                            <input
                              type="number"
                              value={l.qty}
                              onChange={(e) => setLine(i, { qty: e.target.value })}
                              placeholder="Cant."
                              className="w-20 bg-[var(--surf2)] border border-[var(--border)] rounded-lg px-2 py-2 text-xs text-white outline-none"
                            />
                          </div>
                        ))}
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => setInvLines((prev) => [...prev, { ingredientId: "", qty: "" }])}
                            className="text-[10px] font-bold px-3 py-2 rounded-lg border border-[var(--border)] text-white/60 hover:text-white"
                          >+ línea</button>
                          <button
                            type="button"
                            onClick={() => submitInventory(m.id)}
                            disabled={invSaving}
                            className="flex-1 py-2 rounded-lg font-black text-xs uppercase tracking-widest active:scale-95 disabled:opacity-50"
                            style={{ background: accent, color: "var(--brand-fg)" }}
                          >{invSaving ? "Guardando…" : "Guardar en inventario"}</button>
                        </div>
                      </div>
                    )}
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
        )}

        {tab === "pedidos" && (
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {loadingOrders ? (
            <p className="text-sm text-[var(--text-secondary)] animate-pulse">Cargando pedidos...</p>
          ) : (
            <>
              {/* Resumen */}
              {ordersSummary && ordersSummary.count > 0 && (
                <div className="grid grid-cols-2 gap-3">
                  <div className="p-3 rounded-2xl bg-[var(--surf2)] border border-[var(--border)]">
                    <div className="text-[10px] font-bold uppercase tracking-widest text-white/40 mb-1">Pedidos</div>
                    <div className="text-xl font-black text-white">{ordersSummary.count}</div>
                  </div>
                  <div className="p-3 rounded-2xl bg-[var(--surf2)] border border-[var(--border)]">
                    <div className="text-[10px] font-bold uppercase tracking-widest text-white/40 mb-1">Total vendido</div>
                    <div className="text-xl font-black text-white">${ordersSummary.total.toFixed(0)}</div>
                  </div>
                  {Object.entries(ordersSummary.byMethod).map(([method, amount]) => (
                    <div key={method} className="p-3 rounded-2xl bg-[var(--surf2)] border border-[var(--border)]">
                      <div className="text-[10px] font-bold uppercase tracking-widest text-white/40 mb-1">
                        {PAYMENT_LABELS[method] || method}
                      </div>
                      <div className="text-base font-black" style={{ color: method === "CASH" ? "var(--success)" : "var(--text-primary)" }}>
                        ${amount.toFixed(0)}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Aviso: transferencias del turno aún sin verificar contra el banco */}
              {!!ordersSummary?.unverifiedTransferCount && (
                <div
                  className="p-3 rounded-2xl border space-y-2"
                  style={{ background: "color-mix(in srgb, var(--warning) 10%, transparent)", borderColor: "color-mix(in srgb, var(--warning) 25%, transparent)" }}
                >
                  <div className="flex items-center gap-2">
                    <span className="text-base">⚠️</span>
                    <div className="text-[11px] font-bold leading-tight" style={{ color: "var(--warning)" }}>
                      {ordersSummary.unverifiedTransferCount} transferencia
                      {ordersSummary.unverifiedTransferCount === 1 ? "" : "s"} sin verificar
                      {" · "}${(ordersSummary.unverifiedTransferTotal || 0).toFixed(0)}
                      <div className="text-[10px] font-medium opacity-70 mt-0.5">
                        Confírmalas automático contra tu cuenta de Mercado Pago o palomea abajo.
                      </div>
                    </div>
                  </div>
                  {canCut && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => void autoVerifyWithMp()}
                        disabled={mpAutoVerifying}
                        className="text-[11px] font-bold px-3 py-1.5 rounded-xl border border-sky-400/40 bg-sky-500/20 text-sky-200 hover:bg-sky-500/30 active:scale-95 transition-transform disabled:opacity-50"
                      >
                        {mpAutoVerifying ? "Buscando en MP…" : "⚡ Auto-verificar con Mercado Pago"}
                      </button>
                      <button
                        type="button"
                        onClick={() => (mpOpen ? setMpOpen(false) : void fetchMpMovements())}
                        disabled={mpLoading}
                        className="text-[11px] font-bold px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg)] text-white/80 hover:text-white active:scale-95 transition-transform disabled:opacity-50"
                      >
                        {mpLoading ? "Cargando MP…" : mpOpen ? "Ocultar movimientos MP" : "💳 Ver SPEI / Point en Mercado Pago"}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {!ordersSummary?.unverifiedTransferCount && canCut && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => (mpOpen ? setMpOpen(false) : void fetchMpMovements())}
                    disabled={mpLoading}
                    className="text-[11px] font-bold px-3 py-1.5 rounded-xl border border-sky-400/30 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20 active:scale-95 transition-transform disabled:opacity-50"
                  >
                    {mpLoading ? "Consultando MP…" : mpOpen ? "Ocultar movimientos MP" : "💳 Ver SPEI / Point recibidos en Mercado Pago"}
                  </button>
                </div>
              )}

              {mpOpen && (
                <div className="rounded-2xl bg-[var(--surf2)] border border-sky-500/30 p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-widest text-sky-300">
                      💳 Últimos cobros en Mercado Pago (SPEI / Point)
                    </h3>
                    <button
                      type="button"
                      onClick={() => void fetchMpMovements()}
                      disabled={mpLoading}
                      className="text-[10px] font-bold underline text-sky-300 disabled:opacity-50"
                    >
                      {mpLoading ? "..." : "Actualizar"}
                    </button>
                  </div>
                  {mpMovements.length === 0 ? (
                    <p className="text-xs text-[var(--text-secondary)]">Sin movimientos recientes en Mercado Pago.</p>
                  ) : (
                    <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                      {mpMovements.map((m) => (
                        <div
                          key={m.id}
                          className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2.5 text-xs flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="font-bold text-white flex items-center gap-1.5">
                              <span>{m.channel === "SPEI" ? "🏦 SPEI" : m.channel === "POINT" ? "💳 Point" : "🌐 Online"}</span>
                              <span className="text-emerald-400">${m.amount.toFixed(2)}</span>
                              {m.dateApproved && (
                                <span className="text-[10px] font-normal text-[var(--text-secondary)]">
                                  · {new Date(m.dateApproved).toLocaleTimeString("es-MX", { timeZone: "America/Mexico_City", hour: "2-digit", minute: "2-digit" })}
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] font-mono text-[var(--text-secondary)] truncate">
                              {m.referenceText}
                            </div>
                          </div>
                          <div className="shrink-0 text-right">
                            {m.alreadyVerifiedOrder ? (
                              <span className="text-[10px] font-bold text-emerald-400">
                                ✓ En #{m.alreadyVerifiedOrder.orderNumber}
                              </span>
                            ) : m.suggestedOrder ? (
                              <button
                                type="button"
                                onClick={() => void verifyOrderWithMpReference(m.suggestedOrder!.orderId, m.referenceText)}
                                disabled={verifyingIds.has(m.suggestedOrder.orderId)}
                                className="text-[10px] font-bold px-2.5 py-1 rounded-lg border border-emerald-400/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                              >
                                Verificar #{m.suggestedOrder.orderNumber} ✓
                              </button>
                            ) : (
                              <span className="text-[10px] text-[var(--text-secondary)]">Disponible</span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Envíos por variante/zona del turno (Lluvia, Noche, local…).
                  La variante se lee de las notas del renglón de envío server-side. */}
              {ordersSummary?.shippingByVariant && ordersSummary.shippingByVariant.length > 0 && (
                <div className="rounded-2xl bg-[var(--surf2)] border border-[var(--border)] p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-widest text-white/40">🛵 Envíos por variante</h3>
                    <span className="text-sm font-black text-white tabular-nums">${(ordersSummary.shippingTotal ?? 0).toFixed(0)}</span>
                  </div>
                  <div className="space-y-1.5">
                    {ordersSummary.shippingByVariant.map((v) => (
                      <div key={v.variant} className="flex items-center justify-between gap-3 text-xs">
                        <span className="text-white/80 truncate capitalize">{v.variant}</span>
                        <span className="flex items-center gap-3 shrink-0">
                          <span className="text-[var(--text-secondary)] tabular-nums">×{v.count}</span>
                          <span className="font-semibold text-white tabular-nums w-14 text-right">${v.amount.toFixed(0)}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Lista de pedidos */}
              <div className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-widest text-white/40 ml-1">Pedidos del turno (pendientes de corte)</h3>
                {orders.length === 0 ? (
                  <p className="text-sm text-[var(--text-secondary)] italic">No hay pedidos en el turno actual.</p>
                ) : (
                  <div className="space-y-2">
                    {orders.map((o) => (
                      <div
                        key={o.id}
                        className="p-3 rounded-xl bg-[var(--surf2)] border border-[var(--border)]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-white truncate">
                              {o.customer || "Público General"}
                            </div>
                            <div className="text-[10px] text-[var(--text-secondary)]">
                              {o.orderNumber} · {new Date(o.createdAt).toLocaleTimeString("es-MX", { timeZone: "America/Mexico_City", hour: "2-digit", minute: "2-digit" })}
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="text-sm font-semibold text-white">${o.total.toFixed(0)}</div>
                            <div
                              className="text-[10px] font-bold"
                              style={{ color: o.paymentMethod === "CASH" ? "var(--success)" : "var(--text-secondary)" }}
                            >
                              {PAYMENT_LABELS[o.paymentMethod || "OTHER"] || o.paymentMethod}
                            </div>
                          </div>
                        </div>
                        {(o.deliveryAddress || o.customerPhone) && (
                          <div className="mt-1.5 text-[10px] text-[var(--text-secondary)] truncate">
                            {[o.customerPhone, o.deliveryAddress].filter(Boolean).join(" · ")}
                          </div>
                        )}
                        {o.paymentMethod === "CASH" && !o.cashCollected && (
                          <div
                            className="mt-1.5 inline-block text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border"
                            style={{ color: "var(--warning)", background: "color-mix(in srgb, var(--warning) 12%, transparent)", borderColor: "color-mix(in srgb, var(--warning) 25%, transparent)" }}
                          >
                            Efectivo sin liquidar
                          </div>
                        )}
                        {/* Verificación de transferencia: el admin palomea que el
                            SPEI llegó a su banco. Solo para pedidos por transferencia. */}
                        {o.paymentMethod === "TRANSFER" && (
                          <div className="mt-2 flex items-center justify-between gap-2">
                            {o.transferVerified ? (
                              <span
                                className="inline-flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border"
                                style={{ color: "var(--success)", background: "color-mix(in srgb, var(--success) 12%, transparent)", borderColor: "color-mix(in srgb, var(--success) 25%, transparent)" }}
                              >
                                ✓ Transferencia verificada
                              </span>
                            ) : (
                              <span
                                className="inline-flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border"
                                style={{ color: "var(--warning)", background: "color-mix(in srgb, var(--warning) 12%, transparent)", borderColor: "color-mix(in srgb, var(--warning) 25%, transparent)" }}
                              >
                                Transferencia sin verificar
                              </span>
                            )}
                            {canCut && (
                              <button
                                onClick={() => toggleTransferVerified(o)}
                                disabled={verifyingIds.has(o.id)}
                                className="shrink-0 text-[10px] font-bold px-2.5 py-1 rounded-lg border active:scale-95 transition-transform disabled:opacity-50"
                                style={
                                  o.transferVerified
                                    ? { borderColor: "var(--border)", color: "var(--text-secondary)" }
                                    : { borderColor: "var(--success)", color: "var(--success)", background: "color-mix(in srgb, var(--success) 8%, transparent)" }
                                }
                              >
                                {verifyingIds.has(o.id)
                                  ? "..."
                                  : o.transferVerified
                                    ? "Desmarcar"
                                    : "Verificar ✓"}
                              </button>
                            )}
                          </div>
                        )}

                        {/* Corregir método de pago: para cuando el repartidor
                            cobró distinto a lo registrado (efectivo ↔ transfer).
                            Ajusta también la caja del repartidor en el backend. */}
                        <div className="mt-2 pt-2 border-t border-[var(--border)]">
                          {correctingFor === o.id ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-secondary)] mr-0.5">
                                Cobrado como:
                              </span>
                              {(["CASH", "TRANSFER", "CARD"] as const)
                                .filter((m) => m !== o.paymentMethod)
                                .map((m) => (
                                  <button
                                    key={m}
                                    type="button"
                                    onClick={() => correctPaymentMethod(o, m)}
                                    disabled={savingMethod}
                                    className="text-[11px] font-bold px-2.5 py-1.5 rounded-lg border active:scale-95 transition-transform disabled:opacity-50"
                                    style={{ borderColor: accent, color: accent, background: `${accent}14` }}
                                  >
                                    {PAYMENT_LABELS[m]}
                                  </button>
                                ))}
                              <button
                                type="button"
                                onClick={() => setCorrectingFor(null)}
                                disabled={savingMethod}
                                className="text-[11px] font-bold px-2.5 py-1.5 rounded-lg text-[var(--text-secondary)] hover:text-white disabled:opacity-50"
                              >
                                Cancelar
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setCorrectingFor(o.id)}
                              className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-secondary)] hover:text-white transition-colors"
                            >
                              ✏️ Corregir método de pago
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
        )}

        <div className="p-4 border-t border-[var(--border)] bg-[var(--bg)] flex justify-end">
          <button
            onClick={onClose}
            className="px-6 py-2 rounded-xl text-xs font-bold text-[var(--text-secondary)] hover:text-white transition-colors"
          >
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
}
