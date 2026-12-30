"use client";
import { bill } from "@/lib/format";
import { toast } from "sonner";
import { confirmDialog } from "@/lib/dialogs";
import { useCallback, useEffect, useState } from "react";
import api from "@/lib/api";
import { apiOrQueue, shiftActionQueued } from "@/lib/offline";
import ShiftControlPanel, { type DriverReceiptInput } from "./ShiftControlPanel";

const EXPENSE_CATEGORIES = [
  { value: "SUPPLIES", label: "🛒 Insumos" },
  { value: "CLEANING", label: "🧹 Limpieza" },
  { value: "FOOD",     label: "🍔 Alimentos" },
  { value: "OTHER",    label: "📦 Otro" },
];

const CASH_IN_CATEGORIES = [
  { value: "CHANGE",  label: "🪙 Cambio / feria" },
  { value: "DEPOSIT", label: "💵 Depósito a caja" },
  { value: "OTHER",   label: "📦 Otro" },
];

interface Props {
  employee: { id: string; name: string };
  onClose: () => void;
  /** Al cerrar el turno se invoca esto para botar al cajero a la pantalla
   *  de PIN (logout + /locked). Si no se pasa, solo se cierra el modal. */
  onShiftClosed?: () => void;
  /** Al abrir el turno con éxito se invoca esto — se usa para abrir el cajón
   *  monedero (el fondo de caja entra físicamente a la gaveta). Best-effort;
   *  si no se pasa, no ocurre nada extra. */
  onShiftOpened?: () => void;
}

export default function ShiftModal({ employee, onClose, onShiftClosed, onShiftOpened }: Props) {
  const [shift, setShift]           = useState<any>(null);
  const [loading, setLoading]       = useState(true);
  const [openingFloat, setOpeningFloat] = useState("");
  const [closingFloat, setClosingFloat] = useState("");
  const [closeNotes, setCloseNotes] = useState("");
  const [tab, setTab]               = useState<"summary"|"expenses"|"close">("summary");

  // Gasto nuevo
  const [expDesc, setExpDesc]   = useState("");
  const [expAmt, setExpAmt]     = useState("");
  const [expCat, setExpCat]     = useState("OTHER");
  const [addingExp, setAddingExp] = useState(false);
  const [savingExp, setSavingExp] = useState(false);

  // Ingreso de efectivo nuevo (cambio/feria a la gaveta)
  const [cashDesc, setCashDesc]     = useState("");
  const [cashAmt, setCashAmt]       = useState("");
  const [cashCat, setCashCat]       = useState("CHANGE");
  const [addingCash, setAddingCash] = useState(false);
  const [savingCash, setSavingCash] = useState(false);

  const [opening, setOpening]   = useState(false);
  const [closing, setClosing]   = useState(false);

  // Previsualización del total con PIN de admin (corte ciego: el cajero no ve
  // el total hasta cerrar, pero un supervisor puede revisarlo antes del cierre).
  const [showPreview, setShowPreview] = useState(false);
  const [previewPin, setPreviewPin]   = useState("");
  const [previewData, setPreviewData] = useState<any>(null);
  const [previewErr, setPreviewErr]   = useState("");
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [driverReceipts, setDriverReceipts] = useState<DriverReceiptInput[]>([]);
  const [closeReviewReason, setCloseReviewReason] = useState("");
  const [reviewValid, setReviewValid] = useState(false);
  const updateCloseReview = useCallback((receipts: DriverReceiptInput[], reason: string, valid: boolean) => {
    setDriverReceipts(receipts); setCloseReviewReason(reason); setReviewValid(valid);
  }, []);

  const fetchShift = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await api.get("/api/shifts/active");
      const isOpen = Boolean(data?.isOpen ?? data?.id);
      setShift(isOpen ? data : null);
      if (typeof window !== "undefined") {
        localStorage.setItem("tpv-shift-open", isOpen ? "true" : "false");
      }
    } catch {
      // El servidor incomunicado no significa turno cerrado. Si este equipo
      // confirmó uno abierto, mostramos un resumen local y evitamos ofrecer
      // una segunda apertura duplicada.
      if (
        typeof window !== "undefined" &&
        localStorage.getItem("tpv-shift-open") === "true"
      ) {
        setShift((current: any) =>
          current ?? {
            id: null,
            isOpen: true,
            openedAt: new Date().toISOString(),
            employeeName: employee.name,
            expenses: [],
            cashIns: [],
            _optimistic: true,
          },
        );
      }
    }
    finally { setLoading(false); }
  }, [employee.name]);

  useEffect(() => {
    let cancelled = false;
    // Arranque diferido (ver impresoras): evita set-state-in-effect.
    queueMicrotask(() => { if (!cancelled) fetchShift(); });
    return () => { cancelled = true; };
  }, [fetchShift]);

  async function openShift() {
    if (!openingFloat) { toast.error("Ingresa el fondo de caja"); return; }
    setOpening(true);
    try {
      const floatNum = Number(openingFloat);
      // Mismo camino que /pos/shift/open: online abre normal, offline encola
      // con Idempotency-Key y entramos optimistamente. Solo 4xx legítimos
      // (permisos/plan/validación) bloquean.
      const res = await apiOrQueue("shift", "POST", "/api/shifts/open", {
        openingFloat: floatNum,
        employeeId: employee.id,
        employeeName: employee.name,
      });

      if (res.ok) {
        // Online: el backend devuelve el CashShift. Offline (encolado): no hay
        // objeto del server, así que armamos uno optimista para que el modal
        // muestre el resumen. Los movimientos/cierre necesitan red y shift.id.
        setShift(
          res.data ?? {
            id: null,
            isOpen: true,
            openingFloat: floatNum,
            openedAt: new Date().toISOString(),
            employeeName: employee.name,
            expenses: [],
            cashIns: [],
            _optimistic: true,
          },
        );
        if (typeof window !== "undefined") {
          localStorage.setItem("tpv-shift-open", "true");
        }
        // Turno abierto → abrir el cajón para colocar el fondo de caja.
        onShiftOpened?.();
        setTab("summary");
        return;
      }

      toast.error(res.error || "No se pudo guardar. Intenta de nuevo.");
    } finally { setOpening(false); }
  }

  async function addExpense() {
    if (!expDesc || !expAmt) { toast.error("Completa descripción y monto"); return; }
    setSavingExp(true);
    try {
      const amount = Number(expAmt);
      const res = await shiftActionQueued(
        "shift-expense",
        "expenses",
        { description: expDesc, amount, category: expCat },
        shift?.id,
      );
      if (res.ok) {
        // Online: el server devuelve el gasto. Offline (encolado): lo agregamos
        // optimista para que el resumen del corte lo refleje al instante.
        const optimistic = res.data ?? {
          id: null, description: expDesc, amount, category: expCat,
          createdAt: new Date().toISOString(), _optimistic: true,
        };
        setShift((s: any) => ({ ...s, expenses: [optimistic, ...(s.expenses || [])] }));
        setExpDesc(""); setExpAmt(""); setExpCat("OTHER");
        setAddingExp(false);
      } else {
        toast.error(res.error || "No se pudo guardar. Intenta de nuevo.");
      }
    } finally { setSavingExp(false); }
  }

  async function deleteExpense(id: string) {
    if (!(await confirmDialog({ title: "¿Eliminar este gasto?", confirmLabel: "Eliminar", danger: true }))) return;
    try {
      await api.delete(`/api/shifts/expenses/${id}`);
      setShift((s: any) => ({ ...s, expenses: s.expenses.filter((e: any) => e.id !== id) }));
    } catch {}
  }

  async function addCashIn() {
    if (!cashDesc || !cashAmt) { toast.error("Completa descripción y monto"); return; }
    setSavingCash(true);
    try {
      const amount = Number(cashAmt);
      const res = await shiftActionQueued(
        "shift-cashin",
        "cash-ins",
        { description: cashDesc, amount, category: cashCat },
        shift?.id,
      );
      if (res.ok) {
        const optimistic = res.data ?? {
          id: null, description: cashDesc, amount, category: cashCat,
          createdAt: new Date().toISOString(), _optimistic: true,
        };
        setShift((s: any) => ({ ...s, cashIns: [optimistic, ...(s.cashIns || [])] }));
        setCashDesc(""); setCashAmt(""); setCashCat("CHANGE");
        setAddingCash(false);
      } else {
        toast.error(res.error || "No se pudo guardar. Intenta de nuevo.");
      }
    } finally { setSavingCash(false); }
  }

  async function deleteCashIn(id: string) {
    if (!(await confirmDialog({ title: "¿Eliminar este ingreso?", confirmLabel: "Eliminar", danger: true }))) return;
    try {
      await api.delete(`/api/shifts/cash-ins/${id}`);
      setShift((s: any) => ({ ...s, cashIns: s.cashIns.filter((c: any) => c.id !== id) }));
    } catch {}
  }

  async function loadPreview() {
    if (!previewPin) { setPreviewErr("Ingresa el PIN de admin"); return; }
    setLoadingPreview(true);
    setPreviewErr("");
    try {
      const { data } = await api.post(`/api/shifts/${shift.id}/preview`, {
        pin: previewPin,
        // Si el cajero ya capturó el fondo de cierre, mostramos el desfase tentativo.
        countedCash: closingFloat ? Number(closingFloat) : undefined,
      });
      setPreviewData(data);
      setPreviewPin("");
    } catch (e: any) {
      setPreviewErr(e.response?.data?.error || "No se pudo obtener el total");
      setPreviewData(null);
    } finally { setLoadingPreview(false); }
  }

  async function closeShift() {
    if (!(await confirmDialog({ title: "¿Cerrar el turno?", message: "No se puede deshacer.", confirmLabel: "Cerrar turno", danger: true }))) return;
    setClosing(true);
    try {
      const res = await shiftActionQueued(
        "shift-close",
        "close",
        { closingFloat: Number(closingFloat) || 0, notes: closeNotes, driverReceipts, closeReviewReason },
        shift?.id,
      );
      if (res.ok) {
        // Online: el server devuelve el turno cerrado (con corte). Offline
        // (encolado): marcamos el shift local como cerrado de forma optimista;
        // el corte definitivo y el reveal con PIN quedan para tras sincronizar.
        setShift((s: any) =>
          res.data ?? { ...s, isOpen: false, closedAt: new Date().toISOString(), closingFloat: Number(closingFloat) || 0, _optimistic: true },
        );
        // Ya no hay turno abierto en la sucursal: dejamos el cache en false
        // para que, tras re-loguear con PIN, el hub mande directo a
        // /pos/shift/open (botón "Abrir Turno Ahora").
        if (typeof window !== "undefined") {
          localStorage.setItem("tpv-shift-open", "false");
        }
        // El tab "Cerrar turno" desaparece al quedar cerrado; volvemos al
        // resumen para que el cajero vea el corte (y no un cuerpo vacío).
        setTab("summary");
      } else {
        toast.error(res.error || "No se pudo guardar. Intenta de nuevo.");
      }
    } finally { setClosing(false); }
  }

  function formatTime(date: string) {
    return new Date(date).toLocaleString("es-MX", {
      timeZone: "America/Mexico_City", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit"
    });
  }

  const totalExpenses = shift?.expenses?.reduce((s: number, e: any) => s + e.amount, 0) || 0;
  const totalCashIn = shift?.cashIns?.reduce((s: number, c: any) => s + c.amount, 0) || 0;

  // ── SIN TURNO ABIERTO ──
  if (!loading && !shift) {
    return (
      <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4 backdrop-blur-sm">
        <div className="bg-[var(--surf)] border border-[var(--border)] rounded-3xl w-full max-w-sm p-8">
          <div className="flex justify-between items-center mb-6">
            <h2 className="text-xl font-syne font-black text-white">🕒 Abrir Turno</h2>
            <button onClick={onClose} className="text-[var(--text-secondary)] hover:text-white text-xl">✕</button>
          </div>
          <div className="text-center mb-6">
            <div className="text-5xl mb-3">💰</div>
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              No hay turno abierto. Ingresa el fondo de caja inicial para comenzar.
            </p>
          </div>
          <div className="mb-4">
            <label className="text-xs font-bold mb-2 block" style={{ color: "var(--text-secondary)" }}>
              Fondo de caja inicial
            </label>
            <input
              type="number" value={openingFloat}
              onChange={e => setOpeningFloat(e.target.value)}
              placeholder="$0.00"
              className="w-full px-4 py-3 rounded-xl text-lg font-black outline-none text-center"
              style={{ background: "var(--surf2)", border: "1px solid var(--border)", color: "var(--gold)" }}
            />
          </div>
          <div className="text-xs mb-6 p-3 rounded-xl" style={{ background: "rgba(245,166,35,0.08)", color: "var(--text-secondary)" }}>
            👤 Cajero: <strong style={{ color: "var(--gold)" }}>{employee.name}</strong>
          </div>
          <button onClick={openShift} disabled={opening}
            className="w-full py-4 rounded-2xl font-syne font-black text-base"
            style={{ background: "var(--gold)", color: "#000" }}>
            {opening ? "Abriendo..." : "🟢 Abrir turno"}
          </button>
        </div>
      </div>
    );
  }

  // ── CARGANDO ──
  if (loading) {
    return (
      <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50">
        <div className="text-4xl animate-bounce">🍔</div>
      </div>
    );
  }

  const isClosed = !shift?.isOpen;

  return (
    <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4 backdrop-blur-sm">
      <div className="bg-[var(--surf)] border border-[var(--border)] rounded-3xl w-full max-w-2xl flex flex-col" style={{ maxHeight: "90vh" }}>

        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b" style={{ borderColor: "var(--border)" }}>
          <div>
            <h2 className="text-xl font-syne font-black text-white flex items-center gap-2">
              🕒 Turno
              {isClosed
                ? <span className="text-xs px-2 py-1 rounded-full font-bold" style={{ background: "rgba(239,68,68,0.12)", color: "#ef4444" }}>Cerrado</span>
                : <span className="text-xs px-2 py-1 rounded-full font-bold" style={{ background: "rgba(34,197,94,0.12)", color: "#22c55e" }}>Abierto</span>
              }
            </h2>
            <p className="text-xs mt-1" style={{ color: "var(--text-secondary)" }}>
              {employee.name} · Inicio: {formatTime(shift.openedAt)}
              {isClosed && shift.closedAt && ` · Cierre: ${formatTime(shift.closedAt)}`}
            </p>
          </div>
          <button onClick={() => (isClosed && onShiftClosed ? onShiftClosed() : onClose())} className="w-9 h-9 rounded-xl flex items-center justify-center text-lg" style={{ background: "var(--surf2)", color: "var(--text-secondary)" }}>✕</button>
        </div>

        {/* Tabs */}
        <div className="flex border-b flex-shrink-0" style={{ borderColor: "var(--border)" }}>
          {[
            { key: "summary",  label: "📊 Resumen" },
            { key: "expenses", label: `💸 Movimientos (${(shift?.expenses?.length || 0) + (shift?.cashIns?.length || 0)})` },
            ...(!isClosed ? [{ key: "close", label: "🔒 Cerrar turno" }] : []),
          ].map((t: any) => (
            <button key={t.key} onClick={() => setTab(t.key)}
              className="flex-1 py-3 text-xs font-bold transition-all"
              style={{
                color: tab === t.key ? "var(--gold)" : "var(--text-secondary)",
                borderBottom: tab === t.key ? "2px solid var(--gold)" : "2px solid transparent",
                background: tab === t.key ? "rgba(245,166,35,0.05)" : "transparent",
              }}>
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-5">

          {/* ── TAB: RESUMEN ── */}
          {tab === "summary" && (
            <div className="flex flex-col gap-4">
              {/* Fondo */}
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-2xl p-4 text-center" style={{ background: "var(--surf2)", border: "1px solid var(--border)" }}>
                  <div className="text-xs font-bold mb-1" style={{ color: "var(--text-secondary)" }}>Fondo inicial</div>
                  <div className="text-2xl font-black" style={{ color: "var(--gold)" }}>{bill(shift.openingFloat)}</div>
                </div>
                {isClosed && shift.closingFloat != null && (
                  <div className="rounded-2xl p-4 text-center" style={{ background: "var(--surf2)", border: "1px solid var(--border)" }}>
                    <div className="text-xs font-bold mb-1" style={{ color: "var(--text-secondary)" }}>Fondo cierre</div>
                    <div className="text-2xl font-black" style={{ color: "#3b82f6" }}>{bill(shift.closingFloat)}</div>
                  </div>
                )}
              </div>

              {/* Ventas por método */}
              <div className="rounded-2xl border p-4" style={{ background: "var(--surf2)", borderColor: "var(--border)" }}>
                <div className="text-xs font-semibold mb-3" style={{ color: "var(--text-secondary)" }}>Ventas por método de pago</div>
                {[
                  { label: "💵 Efectivo",       value: isClosed ? shift.totalCash     : null, color: "#22c55e" },
                  { label: "💳 Tarjeta",         value: isClosed ? shift.totalCard     : null, color: "#3b82f6" },
                  { label: "📲 Transferencia",   value: isClosed ? shift.totalTransfer : null, color: "#8b5cf6" },
                  { label: "🎁 Cortesía",        value: isClosed ? shift.totalCourtesy : null, color: "#f59e0b" },
                ].map(row => (
                  <div key={row.label} className="flex justify-between items-center py-2 border-b last:border-0"
                    style={{ borderColor: "var(--border)" }}>
                    <span className="text-sm" style={{ color: "var(--text-secondary)" }}>{row.label}</span>
                    <span className="font-syne font-semibold text-sm" style={{ color: row.color }}>
                      {row.value != null ? bill(row.value) : "—"}
                    </span>
                  </div>
                ))}
              </div>

              {/* Totales */}
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-2xl p-3 text-center" style={{ background: "rgba(34,197,94,0.08)", border: "1px solid rgba(34,197,94,0.2)" }}>
                  <div className="text-xs font-bold mb-1" style={{ color: "var(--text-secondary)" }}>Total ventas</div>
                  <div className="text-xl font-black" style={{ color: "#22c55e" }}>
                    {isClosed ? bill(shift.totalSales) : "—"}
                  </div>
                </div>
                <div className="rounded-2xl p-3 text-center" style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.2)" }}>
                  <div className="text-xs font-bold mb-1" style={{ color: "var(--text-secondary)" }}>Gastos</div>
                  <div className="text-xl font-black" style={{ color: "#ef4444" }}>{bill(totalExpenses)}</div>
                </div>
                <div className="rounded-2xl p-3 text-center" style={{ background: "rgba(245,166,35,0.08)", border: "1px solid rgba(245,166,35,0.3)" }}>
                  <div className="text-xs font-bold mb-1" style={{ color: "var(--text-secondary)" }}>Pedidos</div>
                  <div className="text-xl font-black" style={{ color: "var(--gold)" }}>
                    {isClosed ? shift.ordersCount : "—"}
                  </div>
                </div>
              </div>

              {!isClosed && (
                <div className="rounded-2xl p-3 text-xs text-center" style={{ background: "rgba(59,130,246,0.08)", color: "#3b82f6", border: "1px solid rgba(59,130,246,0.2)" }}>
                  ℹ️ Las ventas se calculan al cerrar el turno
                </div>
              )}

              {isClosed && shift.notes && (
                <div className="rounded-2xl p-3 text-sm" style={{ background: "var(--surf2)", color: "var(--text-secondary)" }}>
                  📝 {shift.notes}
                </div>
              )}

              {/* Turno cerrado → salir a la pantalla de PIN. Quedarse en el
                  POS sin turno abierto no tiene sentido (no se puede cobrar). */}
              {isClosed && (
                <button
                  onClick={() => (onShiftClosed ? onShiftClosed() : onClose())}
                  className="w-full py-4 rounded-2xl font-syne font-black text-base mt-1"
                  style={{ background: "var(--gold)", color: "#000" }}>
                  🔓 Salir a pantalla de PIN
                </button>
              )}
            </div>
          )}

          {/* ── TAB: MOVIMIENTOS (gastos + ingresos de efectivo) ── */}
          {tab === "expenses" && (
            <div className="flex flex-col gap-3">
              {/* ── INGRESOS DE EFECTIVO (cambio/feria) ── */}
              {!isClosed && (
                <button onClick={() => setAddingCash(true)}
                  className="w-full py-3 rounded-2xl font-syne font-semibold text-sm"
                  style={{ background: "rgba(34,197,94,0.15)", color: "#22c55e", border: "1px solid rgba(34,197,94,0.3)" }}>
                  + Ingresar efectivo / cambio
                </button>
              )}

              {addingCash && (
                <div className="rounded-2xl border p-4 flex flex-col gap-3" style={{ background: "var(--surf2)", borderColor: "#22c55e" }}>
                  <div className="text-xs font-semibold" style={{ color: "#22c55e" }}>Ingreso de efectivo</div>
                  <input value={cashDesc} onChange={e => setCashDesc(e.target.value)}
                    placeholder="Descripción * (ej. Cambio para caja)"
                    className="w-full px-3 py-2.5 rounded-xl text-sm outline-none"
                    style={{ background: "var(--surf)", border: "1px solid var(--border)", color: "var(--text)" }} />
                  <div className="flex gap-2">
                    <input type="number" value={cashAmt} onChange={e => setCashAmt(e.target.value)}
                      placeholder="Monto *"
                      className="flex-1 px-3 py-2.5 rounded-xl text-sm outline-none"
                      style={{ background: "var(--surf)", border: "1px solid var(--border)", color: "var(--text)" }} />
                    <select value={cashCat} onChange={e => setCashCat(e.target.value)}
                      className="flex-1 px-3 py-2.5 rounded-xl text-sm outline-none"
                      style={{ background: "var(--surf)", border: "1px solid var(--border)", color: "var(--text)" }}>
                      {CASH_IN_CATEGORIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                    </select>
                  </div>
                  <div className="flex gap-2">
                    <button onClick={() => { setAddingCash(false); setCashDesc(""); setCashAmt(""); }}
                      className="flex-1 py-2 rounded-xl text-xs font-bold border" style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}>
                      Cancelar
                    </button>
                    <button onClick={addCashIn} disabled={savingCash}
                      className="flex-1 py-2 rounded-xl text-xs font-semibold" style={{ background: "#22c55e", color: "#000" }}>
                      {savingCash ? "Guardando..." : "Guardar"}
                    </button>
                  </div>
                </div>
              )}

              {shift?.cashIns?.length > 0 && (
                <>
                  <div className="rounded-2xl p-3 text-center" style={{ background: "rgba(34,197,94,0.08)", border: "1px solid rgba(34,197,94,0.2)" }}>
                    <div className="text-xs font-bold mb-0.5" style={{ color: "var(--text-secondary)" }}>Total ingresos de efectivo</div>
                    <div className="text-2xl font-black" style={{ color: "#22c55e" }}>+{bill(totalCashIn)}</div>
                  </div>
                  {shift.cashIns.map((ci: any) => (
                    <div key={ci.id} className="flex items-center gap-3 p-3 rounded-xl border"
                      style={{ background: "var(--surf2)", borderColor: "var(--border)" }}>
                      <div className="text-lg flex-shrink-0">
                        {CASH_IN_CATEGORIES.find(c => c.value === ci.category)?.label.split(" ")[0] || "🪙"}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-bold truncate">{ci.description}</div>
                        <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                          {new Date(ci.createdAt).toLocaleTimeString("es-MX", { timeZone: "America/Mexico_City", hour: "2-digit", minute: "2-digit" })}
                        </div>
                      </div>
                      <div className="font-syne font-semibold" style={{ color: "#22c55e" }}>+{bill(ci.amount)}</div>
                      {!isClosed && (
                        <button onClick={() => deleteCashIn(ci.id)}
                          className="w-7 h-7 rounded-lg flex items-center justify-center text-xs"
                          style={{ background: "rgba(239,68,68,0.1)", color: "#ef4444" }}>✕</button>
                      )}
                    </div>
                  ))}
                  <div className="h-px my-1" style={{ background: "var(--border)" }} />
                </>
              )}

              {/* ── GASTOS ── */}
              {!isClosed && (
                <button onClick={() => setAddingExp(true)}
                  className="w-full py-3 rounded-2xl font-syne font-semibold text-sm"
                  style={{ background: "var(--gold)", color: "#000" }}>
                  + Registrar gasto
                </button>
              )}

              {addingExp && (
                <div className="rounded-2xl border p-4 flex flex-col gap-3" style={{ background: "var(--surf2)", borderColor: "var(--gold)" }}>
                  <div className="text-xs font-semibold" style={{ color: "var(--gold)" }}>Nuevo gasto</div>
                  <input value={expDesc} onChange={e => setExpDesc(e.target.value)}
                    placeholder="Descripción *"
                    className="w-full px-3 py-2.5 rounded-xl text-sm outline-none"
                    style={{ background: "var(--surf)", border: "1px solid var(--border)", color: "var(--text)" }} />
                  <div className="flex gap-2">
                    <input type="number" value={expAmt} onChange={e => setExpAmt(e.target.value)}
                      placeholder="Monto *"
                      className="flex-1 px-3 py-2.5 rounded-xl text-sm outline-none"
                      style={{ background: "var(--surf)", border: "1px solid var(--border)", color: "var(--text)" }} />
                    <select value={expCat} onChange={e => setExpCat(e.target.value)}
                      className="flex-1 px-3 py-2.5 rounded-xl text-sm outline-none"
                      style={{ background: "var(--surf)", border: "1px solid var(--border)", color: "var(--text)" }}>
                      {EXPENSE_CATEGORIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                    </select>
                  </div>
                  <div className="flex gap-2">
                    <button onClick={() => { setAddingExp(false); setExpDesc(""); setExpAmt(""); }}
                      className="flex-1 py-2 rounded-xl text-xs font-bold border" style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}>
                      Cancelar
                    </button>
                    <button onClick={addExpense} disabled={savingExp}
                      className="flex-1 py-2 rounded-xl text-xs font-semibold" style={{ background: "var(--gold)", color: "#000" }}>
                      {savingExp ? "Guardando..." : "Guardar"}
                    </button>
                  </div>
                </div>
              )}

              {shift?.expenses?.length === 0 ? (
                <div className="text-center py-12">
                  <div className="text-4xl mb-2">✅</div>
                  <div className="text-xs" style={{ color: "var(--text-secondary)" }}>Sin gastos registrados</div>
                </div>
              ) : (
                <>
                  <div className="rounded-2xl p-3 text-center" style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.2)" }}>
                    <div className="text-xs font-bold mb-0.5" style={{ color: "var(--text-secondary)" }}>Total gastos</div>
                    <div className="text-2xl font-black" style={{ color: "#ef4444" }}>{bill(totalExpenses)}</div>
                  </div>
                  {shift.expenses.map((exp: any) => (
                    <div key={exp.id} className="flex items-center gap-3 p-3 rounded-xl border"
                      style={{ background: "var(--surf2)", borderColor: "var(--border)" }}>
                      <div className="text-lg flex-shrink-0">
                        {EXPENSE_CATEGORIES.find(c => c.value === exp.category)?.label.split(" ")[0] || "📦"}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-bold truncate">{exp.description}</div>
                        <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                          {new Date(exp.createdAt).toLocaleTimeString("es-MX", { timeZone: "America/Mexico_City", hour: "2-digit", minute: "2-digit" })}
                        </div>
                      </div>
                      <div className="font-syne font-semibold" style={{ color: "#ef4444" }}>{bill(exp.amount)}</div>
                      {!isClosed && (
                        <button onClick={() => deleteExpense(exp.id)}
                          className="w-7 h-7 rounded-lg flex items-center justify-center text-xs"
                          style={{ background: "rgba(239,68,68,0.1)", color: "#ef4444" }}>✕</button>
                      )}
                    </div>
                  ))}
                </>
              )}
            </div>
          )}

          {/* ── TAB: CERRAR TURNO ── */}
          {tab === "close" && !isClosed && (
            <div className="flex flex-col gap-4">
              {shift?.id && <ShiftControlPanel shiftId={shift.id} onChange={updateCloseReview} />}
              <div className="rounded-2xl p-4 text-center" style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.3)" }}>
                <div className="text-4xl mb-2">🔒</div>
                <div className="font-syne font-black text-lg text-white mb-1">Cerrar turno</div>
                <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  Al cerrar se calcularán las ventas totales del período
                </div>
              </div>

              <div>
                <label className="text-xs font-bold mb-2 block" style={{ color: "var(--text-secondary)" }}>
                  Efectivo total contado en caja
                </label>
                <input type="number" value={closingFloat} onChange={e => setClosingFloat(e.target.value)}
                  placeholder="$0.00"
                  className="w-full px-4 py-3 rounded-xl text-lg font-black outline-none text-center"
                  style={{ background: "var(--surf2)", border: "1px solid var(--border)", color: "var(--gold)" }} />
              </div>

              <div>
                <label className="text-xs font-bold mb-2 block" style={{ color: "var(--text-secondary)" }}>
                  Notas del turno (opcional)
                </label>
                <textarea value={closeNotes} onChange={e => setCloseNotes(e.target.value)}
                  placeholder="Observaciones, incidencias..."
                  rows={3}
                  className="w-full px-4 py-3 rounded-xl text-sm outline-none resize-none"
                  style={{ background: "var(--surf2)", border: "1px solid var(--border)", color: "var(--text)" }} />
              </div>

              {/* Resumen rápido */}
              <div className="rounded-2xl border p-4" style={{ background: "var(--surf2)", borderColor: "var(--border)" }}>
                <div className="text-xs font-semibold mb-3" style={{ color: "var(--text-secondary)" }}>Resumen al cierre</div>
                <div className="flex justify-between text-sm py-1">
                  <span style={{ color: "var(--text-secondary)" }}>Fondo inicial</span>
                  <span className="font-bold">{bill(shift.openingFloat)}</span>
                </div>
                {totalCashIn > 0 && (
                  <div className="flex justify-between text-sm py-1">
                    <span style={{ color: "var(--text-secondary)" }}>Ingresos de efectivo</span>
                    <span className="font-bold" style={{ color: "#22c55e" }}>+{bill(totalCashIn)}</span>
                  </div>
                )}
                <div className="flex justify-between text-sm py-1">
                  <span style={{ color: "var(--text-secondary)" }}>Gastos registrados</span>
                  <span className="font-bold" style={{ color: "#ef4444" }}>-{bill(totalExpenses)}</span>
                </div>
                <div className="flex justify-between text-sm py-1">
                  <span style={{ color: "var(--text-secondary)" }}>Número de gastos</span>
                  <span className="font-bold">{shift.expenses?.length || 0}</span>
                </div>
              </div>

              {/* ── Ver total con PIN de admin (antes de cerrar) ── */}
              {!showPreview && !previewData && (
                <button onClick={() => setShowPreview(true)}
                  className="w-full py-3 rounded-2xl font-syne font-semibold text-sm"
                  style={{ background: "var(--surf2)", color: "var(--gold)", border: "1px solid var(--border)" }}>
                  👁️ Ver total (PIN admin)
                </button>
              )}

              {showPreview && !previewData && (
                <div className="rounded-2xl border p-4 flex flex-col gap-3" style={{ background: "var(--surf2)", borderColor: "var(--gold)" }}>
                  <div className="text-xs font-semibold" style={{ color: "var(--gold)" }}>
                    PIN de admin para revelar el total
                  </div>
                  <input type="password" inputMode="numeric" value={previewPin}
                    onChange={e => { setPreviewPin(e.target.value); setPreviewErr(""); }}
                    onKeyDown={e => { if (e.key === "Enter") loadPreview(); }}
                    placeholder="••••" autoFocus
                    className="w-full px-4 py-3 rounded-xl text-lg font-black outline-none text-center"
                    style={{ background: "var(--surf)", border: "1px solid var(--border)", color: "var(--gold)" }} />
                  {previewErr && <div className="text-xs text-center" style={{ color: "#ef4444" }}>{previewErr}</div>}
                  <div className="flex gap-2">
                    <button onClick={() => { setShowPreview(false); setPreviewPin(""); setPreviewErr(""); }}
                      className="flex-1 py-2 rounded-xl text-xs font-bold border" style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}>
                      Cancelar
                    </button>
                    <button onClick={loadPreview} disabled={loadingPreview}
                      className="flex-1 py-2 rounded-xl text-xs font-semibold" style={{ background: "var(--gold)", color: "#000" }}>
                      {loadingPreview ? "Cargando..." : "Ver total"}
                    </button>
                  </div>
                </div>
              )}

              {previewData && (
                <div className="rounded-2xl border p-4 flex flex-col gap-1" style={{ background: "rgba(245,166,35,0.06)", borderColor: "rgba(245,166,35,0.3)" }}>
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-semibold" style={{ color: "var(--gold)" }}>
                      Total en vivo · {previewData.revealedBy}
                    </span>
                    <button onClick={() => { setPreviewData(null); setShowPreview(false); }}
                      className="text-xs" style={{ color: "var(--text-secondary)" }}>Ocultar ✕</button>
                  </div>
                  {[
                    { label: "💵 Efectivo", v: previewData.totalCash, c: "#22c55e" },
                    { label: "💳 Tarjeta", v: previewData.totalCard, c: "#3b82f6" },
                    { label: "📲 Transferencia", v: previewData.totalTransfer, c: "#8b5cf6" },
                    { label: "🎁 Cortesía", v: previewData.totalCourtesy, c: "#f59e0b" },
                  ].map(r => (
                    <div key={r.label} className="flex justify-between text-sm py-1">
                      <span style={{ color: "var(--text-secondary)" }}>{r.label}</span>
                      <span className="font-syne font-semibold" style={{ color: r.c }}>{bill(r.v || 0)}</span>
                    </div>
                  ))}
                  <div className="h-px my-1" style={{ background: "var(--border)" }} />
                  <div className="flex justify-between text-sm py-1">
                    <span style={{ color: "var(--text-secondary)" }}>Total ventas</span>
                    <span className="font-black" style={{ color: "#22c55e" }}>{bill(previewData.totalSales || 0)}</span>
                  </div>
                  <div className="flex justify-between text-sm py-1">
                    <span style={{ color: "var(--text-secondary)" }}>Efectivo esperado en caja</span>
                    <span className="font-black" style={{ color: "var(--gold)" }}>{bill(previewData.expectedCash || 0)}</span>
                  </div>
                  {previewData.variance != null && (
                    <div className="flex justify-between text-sm py-1">
                      <span style={{ color: "var(--text-secondary)" }}>Desfase vs contado</span>
                      <span className="font-black" style={{ color: previewData.variance < 0 ? "#ef4444" : "#22c55e" }}>
                        {previewData.variance >= 0 ? "+" : ""}{bill(previewData.variance)}
                      </span>
                    </div>
                  )}
                  <div className="text-[12px] mt-1" style={{ color: "var(--text-secondary)" }}>
                    Pedidos: {previewData.ordersCount} · cálculo en vivo, el turno sigue abierto
                  </div>
                </div>
              )}

              <button onClick={closeShift} disabled={closing || (Boolean(shift?.id) && !reviewValid) || closingFloat.trim() === ""}
                className="w-full py-4 rounded-2xl font-syne font-black text-base"
                style={{ background: "#ef4444", color: "#fff" }}>
                {closing ? "Cerrando turno..." : "🔒 Cerrar turno definitivamente"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
