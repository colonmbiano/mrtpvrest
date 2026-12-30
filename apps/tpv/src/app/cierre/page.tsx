'use client';

import { clock, elapsed, money } from "@/lib/format";
import { toast } from "sonner";
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Check, Plus } from 'lucide-react';
import api from '@/lib/api';
import { shiftActionQueued } from '@/lib/offline';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { useAuthStore } from '@/store/authStore';
import BaseModal from '@/components/ui/BaseModal';
import { TouchButton } from '@/components/ui/TouchButton';
import NumpadPIN from '@/components/NumpadPIN';
import PurchasesExpensesModal from '@/components/pos/PurchasesExpensesModal';
import ShiftControlPanel, { type DriverReceiptInput } from '@/components/admin/ShiftControlPanel';
import { usePrinters, useReceiptIdentity, useFullTicketConfig } from '@/hooks/usePrinters';
import { printShiftCloseTicket, type ShiftCloseTicketInput } from '@/lib/printer-tcp';

interface ShiftExpense {
  id: string;
  description: string;
  amount: number;
  category: string;
  createdAt: string;
}

interface ShiftCashIn {
  id: string;
  description: string;
  amount: number;
  category: string;
  createdAt: string;
}

// Detalle de una transferencia del turno (respuesta del cierre). Se imprime
// al final del ticket de corte para cotejarla contra la app del banco.
interface ShiftTransferOrder {
  orderNumber?: string | number | null;
  customerName?: string | null;
  amount: number;
  paidAt?: string | null;
}

interface Shift {
  id: string;
  openedAt: string;
  closedAt?: string | null;
  employeeName?: string | null;
  openingFloat: number;
  blindClose: boolean;
  closingFloat?: number | null;
  totalCash: number;
  totalCard: number;
  totalTransfer: number;
  totalCourtesy?: number;
  totalSales: number;
  totalExpenses: number;
  totalCashIn?: number;
  ordersCount?: number;
  expectedCash: number | null;
  /** El backend lo pone en true si este empleado puede ver el esperado (turno
   *  no ciego, o rol admin/owner con el flag del restaurante, o permiso
   *  canViewExpectedCash). Si es false, expectedCash viene null. */
  canRevealExpected?: boolean;
  notes?: string | null;
  expenses?: ShiftExpense[];
  cashIns?: ShiftCashIn[];
  // Transferencias del turno (solo llega en la respuesta del cierre).
  transferOrders?: ShiftTransferOrder[];
  // Cuántos meseros/staff quedaron cerrados (clock-out) junto con la caja.
  staffClockedOut?: number;
  // Cuántos repartidores recibieron su corte automático al cerrar la caja.
  driversCut?: number;
  // Turno reconstruido localmente porque no había red para leer /current
  // (totales desconocidos). Permite cerrar offline; se reconcilia al sincronizar.
  _offline?: boolean;
}

// Turno mínimo local para permitir el cierre sin red. Los totales reales los
// computa el servidor al sincronizar el cierre (lee las órdenes de la BD).
function buildOfflineShift(): Shift {
  return {
    id: '', openedAt: new Date().toISOString(), openingFloat: 0, blindClose: false,
    totalCash: 0, totalCard: 0, totalTransfer: 0, totalCourtesy: 0, totalSales: 0,
    totalExpenses: 0, totalCashIn: 0, ordersCount: 0, expectedCash: null,
    expenses: [], cashIns: [], _offline: true,
  };
}


// Monto con signo negativo SOLO si hay algo que restar (evita "−$0.00").
const fmtNeg = (n: number) => (Number(n) > 0 ? `−${money(n)}` : money(n));

// Un gasto del repartidor se reconoce porque el backend lo etiqueta con
// category REPARTIDOR o el concepto empieza con "Repartidor".
const isDriverExpense = (e: ShiftExpense) =>
  e.category === 'REPARTIDOR' || /^repartidor/i.test(e.description || '');

export default function CierreTurno() {
  const router = useRouter();
  const isOnline = useOnlineStatus();
  const employee = useAuthStore((s) => s.employee);
  const { printers } = usePrinters();
  const { businessName } = useReceiptIdentity();
  const { config: ticketConfig } = useFullTicketConfig();
  const [shift, setShift] = useState<Shift | null>(null);
  const [countedTotal, setCountedTotal] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [showExpenses, setShowExpenses] = useState(false);
  const [showCashIn, setShowCashIn] = useState(false);
  const [driverReceipts, setDriverReceipts] = useState<DriverReceiptInput[]>([]);
  const [closeReviewReason, setCloseReviewReason] = useState('');
  const [reviewValid, setReviewValid] = useState(false);
  const [reviewRevision, setReviewRevision] = useState(0);
  const updateCloseReview = useCallback((receipts: DriverReceiptInput[], reason: string, valid: boolean) => {
    setDriverReceipts(receipts);
    setCloseReviewReason(reason);
    setReviewValid(valid);
  }, []);

  // Post-cierre: el turno ya cerrado (respuesta del backend) + estado de impresión.
  const [closedShift, setClosedShift] = useState<Shift | null>(null);
  const [printMsg, setPrintMsg] = useState('');
  // Revelado del arqueo en corte ciego (tras validar PIN de admin).
  const [revealed, setRevealed] = useState<{ expectedCash: number; variance: number } | null>(null);
  const [showPinModal, setShowPinModal] = useState(false);
  const [now, setNow] = useState(0);
  useEffect(() => { queueMicrotask(() => setNow(Date.now())); }, []);

  // Arma el payload del ticket de cierre a partir del turno cerrado.
  const buildTicketInput = (s: Shift, reveal: boolean, isReprint = false): ShiftCloseTicketInput => ({
    shiftId: s.id,
    businessName: businessName || ticketConfig?.businessName || null,
    openedAt: s.openedAt,
    closedAt: s.closedAt ?? new Date().toISOString(),
    cashierName: s.employeeName ?? null,
    closedByName: employee?.name ?? null,
    openingFloat: Number(s.openingFloat || 0),
    totalCash: Number(s.totalCash || 0),
    totalCard: Number(s.totalCard || 0),
    totalTransfer: Number(s.totalTransfer || 0),
    totalCourtesy: Number(s.totalCourtesy || 0),
    totalExpenses: Number(s.totalExpenses || 0),
    totalCashIn: Number(s.totalCashIn || 0),
    totalSales: Number(s.totalSales || 0),
    ordersCount: Number(s.ordersCount || 0),
    closingFloat: Number(s.closingFloat ?? 0),
    // En ciego, expectedCash llega null; al revelar usamos el valor del endpoint.
    expectedCash: reveal ? (revealed?.expectedCash ?? s.expectedCash) : s.expectedCash,
    expenses: (s.expenses ?? []).map((e) => ({
      description: e.description, amount: Number(e.amount || 0), category: e.category,
    })),
    cashIns: (s.cashIns ?? []).map((c) => ({
      description: c.description, amount: Number(c.amount || 0), category: c.category,
    })),
    transfers: (s.transferOrders ?? []).map((t) => ({
      orderNumber: t.orderNumber ?? null,
      customerName: t.customerName ?? null,
      amount: Number(t.amount || 0),
      paidAt: t.paidAt ?? null,
    })),
    notes: s.notes ?? null,
    blindClose: s.blindClose,
    reveal,
    isReprint,
    fontFamily: ticketConfig?.fontFamily,
    fontSize: ticketConfig?.fontSize,
    lineSpacing: ticketConfig?.lineSpacing,
    lineWeight: ticketConfig?.lineWeight,
    paperWidth: ticketConfig?.paperWidth,
  });

  const printTicket = async (s: Shift, reveal: boolean, isReprint = false) => {
    setPrintMsg('Imprimiendo corte…');
    try {
      const res = await printShiftCloseTicket(printers, buildTicketInput(s, reveal, isReprint));
      if (res.ok > 0) {
        setPrintMsg('Ticket de corte impreso.');
      } else {
        const why = res.failed[0]?.error || 'sin impresora de caja';
        setPrintMsg(`No se pudo imprimir el corte: ${why}`);
      }
    } catch (err: any) {
      setPrintMsg(`No se pudo imprimir el corte (${err?.message || 'error'}).`);
    }
  };

  // Si /current falla por red pero el cache dice que hay turno abierto,
  // reconstruimos un turno local mínimo para poder cerrar offline.
  const offlineShiftFallback = (): boolean => {
    const open = typeof window !== 'undefined' && localStorage.getItem('tpv-shift-open') === 'true';
    if (open) { setShift(buildOfflineShift()); return true; }
    return false;
  };

  const loadShift = async () => {
    try {
      const { data } = await api.get('/api/shifts/current');
      if (!data || !data.id) {
        setError('No hay un turno abierto en esta caja');
        return;
      }
      setShift(data);
    } catch {
      // Offline: permitir el cierre con un turno local; si ni siquiera hay
      // turno abierto en cache, sí mostramos el error.
      if (!offlineShiftFallback()) setError('No pudimos cargar el turno');
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data } = await api.get('/api/shifts/current');
        if (cancelled) return;
        if (!data || !data.id) {
          setError('No hay un turno abierto en esta caja');
          return;
        }
        setShift(data);
      } catch {
        if (!cancelled && !offlineShiftFallback()) setError('No pudimos cargar el turno');
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Carga del borrador (solo total + notas; ya no hay denominaciones).
  useEffect(() => {
    if (!shift) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const raw = localStorage.getItem(`cierre-draft-${shift.id}`);
      if (raw) {
        try {
          const d = JSON.parse(raw);
          if (typeof d.countedTotal === 'string') setCountedTotal(d.countedTotal);
          if (typeof d.notes === 'string') setNotes(d.notes);
        } catch {}
      }
    });
    return () => { cancelled = true; };
  }, [shift]);

  const expenses = shift?.expenses ?? [];
  const totalExpenses = useMemo(
    () => (shift?.totalExpenses ?? expenses.reduce((s, e) => s + Number(e.amount || 0), 0)),
    [shift?.totalExpenses, expenses],
  );

  const cashIns = shift?.cashIns ?? [];
  const totalCashIn = useMemo(
    () => cashIns.reduce((s, c) => s + Number(c.amount || 0), 0),
    [cashIns],
  );

  // Registra un ingreso de efectivo (vía cola: online entra directo, offline se
  // encola contra el turno abierto y se reconcilia al sincronizar el cierre).
  const addCashIn = async (description: string, amount: number, category: string) => {
    if (!shift) return;
    const res = await shiftActionQueued(
      'shift-cashin', 'cash-ins', { description, amount, category }, shift.id || undefined,
    );
    if (!res.ok) { toast.error(res.error || 'No se pudo registrar el ingreso'); return; }
    // Optimista: lo agregamos al turno local (offline no podemos releer /current).
    const entry: ShiftCashIn = res.data ?? {
      id: '', description, amount, category, createdAt: new Date().toISOString(),
    };
    setShift((s) => (s ? { ...s, cashIns: [entry, ...(s.cashIns ?? [])] } : s));
  };

  const counted = Number(countedTotal);
  const countedValid = countedTotal.trim() !== '' && Number.isFinite(counted) && counted >= 0;

  // ¿Mostramos el efectivo esperado en vivo? El backend ya decidió (turno no
  // ciego, o permiso del empleado) y solo manda expectedCash si está permitido.
  const expectedCashLive = shift?.expectedCash ?? null;
  const canReveal = !!shift?.canRevealExpected && expectedCashLive != null;
  // Diferencia en vivo contra lo que el cajero teclea (negativo = faltante).
  const difference =
    canReveal && countedValid && expectedCashLive != null ? counted - expectedCashLive : null;

  const onSubmit = async () => {
    if (!shift?.id || !countedValid || !reviewValid) return;
    setSubmitting(true);
    setError('');
    try {
      // Vía cola con fallback de despliegue: online cierra y devuelve el corte;
      // offline lo encola contra el turno abierto (gate de orden garantiza que
      // el corte server-side corra DESPUÉS de las órdenes encoladas).
      const res = await shiftActionQueued<Shift>(
        'shift-close', 'close',
        { closingFloat: counted, notes: notes.trim() || null, driverReceipts, closeReviewReason },
        shift.id || undefined,
      );

      if (!res.ok) {
        setError(res.error || 'No pudimos cerrar el turno');
        setReviewValid(false);
        setReviewRevision((revision) => revision + 1);
        setSubmitting(false);
        return;
      }

      if (shift.id) localStorage.removeItem(`cierre-draft-${shift.id}`);
      // Ya no hay turno abierto en la caja: dejamos el cache en false para que,
      // al volver al /hub (botón "Listo"), redirija a /pos/shift/open.
      localStorage.setItem('tpv-shift-open', 'false');

      if (res.data) {
        // Online: usamos el corte real del backend.
        const closedWithCount: Shift = { ...res.data, closingFloat: res.data.closingFloat ?? counted };
        setClosedShift(closedWithCount);
        // En corte ciego sale sin desfase (reveal=false); el supervisor lo revela con su PIN.
        void printTicket(closedWithCount, !closedWithCount.blindClose);
      } else {
        // Offline (encolado): no hay corte del servidor. Imprimimos un ticket
        // PENDIENTE con lo contado; el corte definitivo y el reveal quedan para
        // después de reconectar (reimpresión).
        const pending: Shift = {
          ...shift,
          closingFloat: counted,
          closedAt: new Date().toISOString(),
          notes: [notes.trim(), 'CORTE PENDIENTE DE SINCRONIZAR'].filter(Boolean).join(' · '),
        };
        setClosedShift(pending);
        void printTicket(pending, false);
      }
    } catch (err: any) {
      setError(err?.response?.data?.error || 'No pudimos cerrar el turno');
      setSubmitting(false);
    }
  };

  // Revelar el arqueo de un corte ciego con PIN de admin, y reimprimir completo.
  const onRevealPin = async (pin: string) => {
    if (!closedShift) return;
    // El reveal valida el PIN y lee el snapshot en el servidor: requiere red.
    if (!isOnline) throw new Error('Necesitas conexión para revelar el arqueo');
    try {
      const { data } = await api.post(`/api/shifts/${closedShift.id}/reveal`, { pin });
      const rev = { expectedCash: Number(data.expectedCash || 0), variance: Number(data.variance || 0) };
      setRevealed(rev);
      setShowPinModal(false);
      // Reimprime el corte ya con el desfase visible.
      const merged: Shift = { ...closedShift, expectedCash: rev.expectedCash };
      await printTicket(merged, true, true);
    } catch (err: any) {
      throw new Error(err?.response?.data?.error || 'PIN incorrecto');
    }
  };

  const onSaveDraft = () => {
    if (shift) {
      localStorage.setItem(`cierre-draft-${shift.id}`, JSON.stringify({ countedTotal, notes }));
    }
    router.replace('/hub');
  };

  // ── PANTALLA POST-CIERRE ────────────────────────────────────────────────
  // Tras cerrar: resumen + ticket impreso. En corte ciego el desfase queda
  // oculto hasta que un supervisor lo revele con su PIN.
  if (closedShift) {
    const cs = closedShift;
    const showArqueo = !cs.blindClose || !!revealed;
    const expected = revealed?.expectedCash ?? cs.expectedCash ?? null;
    const variance =
      revealed?.variance ??
      (expected != null ? Number(cs.closingFloat || 0) - expected : null);

    return (
      <main className="flex h-[100dvh] flex-col items-center overflow-y-auto bg-surf-0 p-4 text-tx-pri">
        <div className="my-auto w-full max-w-[480px]">
          <h1 className="flex items-center gap-2 font-display text-[26px] font-bold">
            <Check size={26} aria-hidden /> Turno cerrado
          </h1>
          <p role="status" className="mt-1 text-[15px] text-tx-sec">
            {printMsg || 'Generando ticket de corte…'}
            {!!cs.staffClockedOut && ` ${cs.staffClockedOut === 1 ? 'También salió 1 mesero.' : `También salieron ${cs.staffClockedOut} meseros.`}`}
            {!!cs.driversCut && ` ${cs.driversCut === 1 ? 'Se cortó 1 repartidor.' : `Se cortaron ${cs.driversCut} repartidores.`}`}
          </p>

          <dl className="mt-4 flex flex-col gap-2 rounded-lg border border-bd bg-surf-1 p-4 text-[15px]">
            <Line label="Ventas" value={money(cs.totalSales)} strong />
            <Line label="Efectivo" value={money(cs.totalCash)} />
            <Line label="Tarjeta" value={money(cs.totalCard)} />
            <Line label="Transferencia" value={money(cs.totalTransfer)} />
            {Number(cs.totalCourtesy) > 0 && <Line label="Cortesía" value={money(cs.totalCourtesy)} />}
            {Number(cs.totalCashIn) > 0 && <Line label="Efectivo que metiste" value={`+${money(cs.totalCashIn)}`} />}
            <Line label="Gastos" value={fmtNeg(cs.totalExpenses)} />
            <div className="my-1 border-t border-bd" />
            <Line label="Efectivo contado" value={money(cs.closingFloat)} strong />
            {showArqueo && expected != null
              ? <><Line label="Esperado en caja" value={money(expected)} /><Difference value={variance ?? 0} /></>
              : <p className="text-[14px] text-tx-sec">Corte ciego: un supervisor puede ver la diferencia con su PIN.</p>}
          </dl>

          <div className="mt-4 flex flex-col gap-2">
            {cs.blindClose && !revealed && <TouchButton size="lg" onClick={() => setShowPinModal(true)}>Ver diferencia con PIN</TouchButton>}
            <TouchButton size="lg" onClick={() => printTicket(cs, showArqueo, true)}>Reimprimir corte</TouchButton>
            <TouchButton size="lg" tone="primary" onClick={() => router.replace('/hub')}>Listo</TouchButton>
          </div>
        </div>
        {showPinModal && <PinModal onClose={() => setShowPinModal(false)} onSubmit={onRevealPin} />}
      </main>
    );
  }

  // Qué falta para cerrar: el botón lo dice en vez de quedarse gris.
  const missing = !countedValid ? 'Escribe cuánto contaste'
    : !shift ? (error ? 'Sin turno abierto' : 'Cargando turno…')
    : !shift.id ? 'Sin conexión: guarda el borrador'
    : !reviewValid ? 'Resuelve los pendientes'
    : null;

  return (
    <main className="flex h-[100dvh] flex-col bg-surf-0 text-tx-pri">
      <header className="flex shrink-0 items-center gap-3 border-b border-bd bg-surf-1 p-3">
        <TouchButton onClick={() => router.back()} className="flex items-center gap-2 px-3">
          <ArrowLeft size={18} aria-hidden /> Volver
        </TouchButton>
        <div className="min-w-0">
          <h1 className="font-display text-[20px] font-bold leading-tight">Corte de caja</h1>
          {shift && !shift._offline && now > 0 && (
            <p className="truncate text-[14px] text-tx-sec">Abierto a las {clock(shift.openedAt).time} · {elapsed(shift.openedAt, now)}</p>
          )}
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto md:grid md:grid-cols-[minmax(0,1fr)_minmax(300px,380px)] md:overflow-hidden">
        <div className="flex flex-col gap-4 p-4 md:min-h-0 md:overflow-y-auto">
          <section className="rounded-lg border border-bd bg-surf-1 p-4">
            <label htmlFor="counted" className="block text-[17px] font-semibold">Efectivo que contaste</label>
            <p className="text-[14px] text-tx-sec">Todo lo que hay en la caja, con el fondo.</p>
            <input
              id="counted"
              type="number"
              inputMode="decimal"
              min={0}
              step="0.01"
              value={countedTotal}
              onChange={(e) => setCountedTotal(e.target.value)}
              placeholder="0.00"
              autoFocus
              className="mt-2 h-[76px] w-full rounded-md border border-bd-strong bg-surf-2 px-4 text-[36px] font-bold tabular-nums text-tx-pri outline-none placeholder:text-tx-sec focus:border-[var(--brand)]"
            />
          </section>

          {shift?.id ? (
            <ShiftControlPanel key={`${shift.id}:${reviewRevision}`} shiftId={shift.id} onChange={updateCloseReview} />
          ) : shift?._offline ? (
            <p role="alert" className="rounded-md border border-[var(--warning)] bg-warning-soft p-3 text-[15px]">
              Sin conexión no se pueden revisar los pendientes. Guarda el borrador y cierra cuando vuelva la red.
            </p>
          ) : null}

          <Movements title="Gastos y compras" action="Registrar" onAction={() => setShowExpenses(true)} empty="Sin gastos en este turno."
            rows={expenses.map((e) => ({ id: e.id, name: e.description, note: isDriverExpense(e) ? 'Repartidor' : null, amount: fmtNeg(e.amount) }))}
            total={expenses.length > 1 ? fmtNeg(totalExpenses) : null} />
          <Movements title="Efectivo que metiste a la caja" action="Agregar" onAction={() => setShowCashIn(true)} empty="Nada en este turno."
            rows={cashIns.map((c) => ({ id: c.id, name: c.description, note: null, amount: `+${money(c.amount)}` }))}
            total={cashIns.length > 1 ? `+${money(totalCashIn)}` : null} />

          <label className="block text-[14px] text-tx-sec">
            Notas (opcional)
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Ej. Faltó cambio en monedas al abrir"
              rows={2}
              className="mt-1 w-full resize-none rounded-md border border-bd-strong bg-surf-2 p-3 text-[16px] text-tx-pri outline-none placeholder:text-tx-sec focus:border-[var(--brand)]"
            />
          </label>
        </div>

        <aside aria-label="Resumen del corte" className="flex flex-col border-t border-bd bg-surf-1 md:min-h-0 md:border-l md:border-t-0">
          <dl className="flex flex-1 flex-col gap-2 p-4 text-[15px] md:overflow-y-auto">
            <Line label="Contaste" value={money(countedValid ? counted : 0)} strong />
            {canReveal ? (
              <>
                <Line label="Debe haber" value={money(expectedCashLive)} />
                {difference != null && <Difference value={difference} />}
              </>
            ) : (
              <p className="text-[14px] text-tx-sec">Corte ciego: la diferencia la ve el supervisor.</p>
            )}
            <div className="my-1 border-t border-bd" />
            <p className="text-[14px] text-tx-sec">No cuenta como efectivo</p>
            <Line label="Tarjeta" value={money(shift?.totalCard)} />
            <Line label="Transferencia" value={money(shift?.totalTransfer)} />
          </dl>
          <div className="flex shrink-0 flex-col gap-2 border-t border-bd p-3">
            {error && <p role="alert" className="rounded-md border border-[var(--danger)] bg-danger-soft p-3 text-[15px]">{error}</p>}
            <TouchButton size="xl" tone="primary" onClick={onSubmit} disabled={missing !== null || submitting} className="text-[17px] disabled:!text-tx-pri">
              {submitting ? 'Cerrando…' : missing ?? 'Cerrar turno'}
            </TouchButton>
            <TouchButton onClick={onSaveDraft}>Guardar borrador y salir</TouchButton>
          </div>
        </aside>
      </div>

      {/* Al cerrar la ventana se relee el turno para que el gasto nuevo entre al corte. */}
      <PurchasesExpensesModal
        isOpen={showExpenses}
        onClose={() => { setShowExpenses(false); loadShift(); }}
      />
      {showCashIn && <CashInModal onClose={() => setShowCashIn(false)} onSubmit={addCashIn} />}
    </main>
  );
}

function Movements({ title, action, onAction, empty, rows, total }: {
  title: string;
  action: string;
  onAction: () => void;
  empty: string;
  rows: { id: string; name: string; note: string | null; amount: string }[];
  total: string | null;
}) {
  return (
    <section className="rounded-lg border border-bd bg-surf-1 p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[17px] font-semibold">{title}</h2>
        <TouchButton onClick={onAction} className="flex shrink-0 items-center gap-2 px-4"><Plus size={18} aria-hidden /> {action}</TouchButton>
      </div>
      {rows.length === 0 ? <p className="text-[15px] text-tx-sec">{empty}</p> : (
        <ul className="mt-2 divide-y divide-bd text-[15px]">
          {rows.map((row, i) => (
            <li key={row.id || i} className="flex items-baseline justify-between gap-3 py-2.5">
              <span className="min-w-0 break-words">{row.name}{row.note && <span className="text-tx-sec"> · {row.note}</span>}</span>
              <span className="shrink-0 font-semibold tabular-nums">{row.amount}</span>
            </li>
          ))}
          {total && <li className="flex justify-between py-2.5 font-semibold"><span>Total</span><span className="tabular-nums">{total}</span></li>}
        </ul>
      )}
    </section>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className={strong ? 'font-semibold' : 'text-tx-sec'}>{label}</dt>
      <dd className={`tabular-nums ${strong ? 'text-[20px] font-bold' : 'font-semibold'}`}>{value}</dd>
    </div>
  );
}

function Difference({ value }: { value: number }) {
  const off = Math.abs(value) >= 0.005;
  return (
    <div role="status" className={`flex items-baseline justify-between gap-3 rounded-md border px-3 py-2.5 ${
      !off ? 'border-[var(--success)] bg-success-soft' : value < 0 ? 'border-[var(--danger)] bg-danger-soft' : 'border-[var(--warning)] bg-warning-soft'
    }`}>
      <span className="font-semibold">{!off ? 'La caja cuadra' : value < 0 ? 'Falta' : 'Sobra'}</span>
      {off && <span className="text-[20px] font-bold tabular-nums">{money(Math.abs(value))}</span>}
    </div>
  );
}

// PIN de supervisor para ver la diferencia de un corte ciego.
function PinModal({ onClose, onSubmit }: { onClose: () => void; onSubmit: (pin: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const submit = async (pin: string) => {
    setBusy(true);
    setErr('');
    try {
      await onSubmit(pin);
    } catch (e: any) {
      setErr(e?.message || 'PIN incorrecto');
      setBusy(false);
    }
  };

  return (
    <BaseModal open size="sm" onClose={onClose} busy={busy} title="Ver diferencia" description="PIN de un administrador">
      <NumpadPIN onSubmit={submit} disabled={busy} maxDigits={4} />
      {err && <p role="alert" className="mt-3 rounded-md border border-[var(--danger)] bg-danger-soft px-3 py-2.5 text-center text-[15px]">{err}</p>}
    </BaseModal>
  );
}

// Modal para registrar un ingreso de efectivo a la caja (cambio/feria que el
// cajero mete a la gaveta y que no proviene de una venta).
const CASH_IN_CATEGORIES = [
  { value: 'CHANGE', label: 'Cambio' },
  { value: 'DEPOSIT', label: 'Depósito' },
  { value: 'OTHER', label: 'Otro' },
];

function CashInModal({
  onClose,
  onSubmit,
}: {
  onClose: () => void;
  onSubmit: (description: string, amount: number, category: string) => Promise<void>;
}) {
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('CHANGE');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const submit = async () => {
    const amt = Number(amount);
    if (!description.trim()) { setErr('Ingresa una descripción'); return; }
    if (!Number.isFinite(amt) || amt <= 0) { setErr('Monto inválido'); return; }
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      await onSubmit(description.trim(), amt, category);
      onClose();
    } catch (e: any) {
      setErr(e?.response?.data?.error || e?.message || 'No se pudo registrar');
      setBusy(false);
    }
  };

  return (
    <BaseModal
      open
      top
      size="sm"
      busy={busy}
      onClose={onClose}
      title="Meter efectivo a la caja"
      description="Cambio o dinero que no viene de una venta. Suma a lo que debe haber."
      footer={<TouchButton size="lg" tone="primary" disabled={busy} onClick={submit} className="flex-1">{busy ? 'Guardando…' : 'Agregar'}</TouchButton>}
    >
      <label className="block text-[14px] text-tx-sec">
        Monto
        <input
          type="number"
          inputMode="decimal"
          autoFocus
          min={0}
          step="0.01"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="0.00"
          className="mt-1 h-[60px] w-full rounded-md border border-bd-strong bg-surf-2 px-4 text-[26px] font-bold tabular-nums text-tx-pri outline-none placeholder:text-tx-sec focus:border-[var(--brand)]"
        />
      </label>
      <label className="mt-3 block text-[14px] text-tx-sec">
        Descripción
        <input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
          placeholder="Ej. Cambio para la caja"
          className="mt-1 h-[52px] w-full rounded-md border border-bd-strong bg-surf-2 px-3 text-[16px] text-tx-pri outline-none placeholder:text-tx-sec focus:border-[var(--brand)]"
        />
      </label>
      <div role="group" aria-label="Tipo" className="mt-3 grid grid-cols-3 gap-2">
        {CASH_IN_CATEGORIES.map((c) => (
          <TouchButton key={c.value} selected={category === c.value} onClick={() => setCategory(c.value)}>{c.label}</TouchButton>
        ))}
      </div>
      {err && <p role="alert" className="mt-3 rounded-md border border-[var(--danger)] bg-danger-soft px-3 py-2.5 text-[15px]">{err}</p>}
    </BaseModal>
  );
}
