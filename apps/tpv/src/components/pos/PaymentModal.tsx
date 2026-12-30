"use client";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft, Gift, Layers, MoreHorizontal, Package, Printer, Tag, UserRound, Users,
} from "lucide-react";
import DiscountModal from "@/components/pos/DiscountModal";
import ManagerOverrideModal from "@/components/ManagerOverrideModal";
import { consumePendingOverride } from "@/lib/overrideTokens";
import { billSuggestions, groupTenders, splitByWeight, splitEqual, typeAmount } from "@/lib/payment-split";
import OrderPackagingPanel from "./OrderPackagingPanel";
import { DigitalPanel } from "./payment/DigitalPanel";
import { SplitPanel, type SplitPerson } from "./payment/SplitPanel";
import { Keypad, ListNotice, TENDER_METHODS } from "./payment/ui";
import { TouchButton } from "@/components/ui/TouchButton";
import { usePaymentList } from "./payment/usePaymentList";
import { useModal } from "@/hooks/useModal";
import { bill, money } from "@/lib/format";
import { paymentSettings, type PaymentSettings } from "@/lib/payment-settings";
import {
  type PaymentCharge, type PaymentItem, type PaymentResult, type PaymentTip, type TransferAccount,
} from "./payment/types";

export { transferAccountFrom } from "./payment/types";
export type { PaymentCharge, PaymentResult } from "./payment/types";

/**
 * PaymentModal — única pantalla de cobro del TPV (cuentas abiertas y venta directa).
 *
 * Está medida para la tablet de caja (960 × 600): cuenta y total a la izquierda,
 * forma de pago y teclado a la derecha, sin deslizar. El único botón con el color
 * de la marca es el que cobra, y él mismo dice qué falta para poder cobrar.
 */
interface PaymentModalProps {
  isOpen: boolean;
  /** Salir sin cobrar. */
  onClose: () => void;
  /** Se cobró: el padre limpia la cuenta y sigue con lo que toque. */
  onFinish: () => void;
  /** Debe lanzar si el cobro no quedó registrado: la pantalla se queda abierta. */
  onConfirm: (charge: PaymentCharge) => Promise<PaymentResult | void>;
  /** Imprime el recibo del cobro recién registrado. */
  onPrintReceipt?: () => void | Promise<void>;
  orderNumber?: string | null;
  orderId?: string | null;
  tableName?: string;
  total: number;
  items: PaymentItem[];
  discount?: number;
  /** El cajero no tiene permiso de descuento: descuentos y cortesías piden PIN. */
  requiresDiscountOverride?: boolean;
  transferAccount?: TransferAccount | null;
  onApplyDiscount?: (type: "percent" | "fixed", value: number, reason: string) => void | Promise<void>;
  /** Ajustes de cobro de la sucursal: métodos, propinas y ticket. */
  settings?: PaymentSettings;
  orderType?: "DINE_IN" | "TAKEOUT" | "DELIVERY" | null;
  /** Domicilio: "required" obliga a elegir repartidor, "optional" deja cobrar sin
   *  él, "assigned" es que la cuenta ya lo tiene. */
  driver?: "required" | "optional" | "assigned";
  /** Permite cargar la cuenta a un empleado (tenant con nómina activa). */
  employeeAccountEnabled?: boolean;
}

type Tab = "CASH" | "CARD" | "TRANSFER" | "MIXED" | "SPLIT" | "MORE";

export default function PaymentModal({ isOpen, ...props }: PaymentModalProps) {
  // Se monta de cero en cada cobro: así ninguna venta hereda el método, la
  // propina ni la división de la anterior.
  return isOpen ? <PaymentScreen {...props} /> : null;
}

const cents = (n: number) => Math.round(n * 100);

function PaymentScreen({
  onClose, onFinish, onConfirm, onPrintReceipt, orderNumber, orderId, tableName, total, items, discount = 0,
  requiresDiscountOverride = false, transferAccount = null, onApplyDiscount, settings = paymentSettings(undefined),
  orderType, driver = "required", employeeAccountEnabled = false,
}: Omit<PaymentModalProps, "isOpen">) {
  const tenders = TENDER_METHODS.filter((m) => settings.methods.includes(m.id));
  // Abre en el primero disponible: efectivo, lo más frecuente en piso.
  const [tab, setTab] = useState<Tab>(tenders[0]!.id);
  const [other, setOther] = useState<"COURTESY" | "EMPLOYEE_ACCOUNT" | null>(null);
  const [tipPercent, setTipPercent] = useState(0);
  const [cashEntry, setCashEntry] = useState(""); // "" = pago exacto
  const [cashFresh, setCashFresh] = useState(true); // la siguiente tecla empieza un monto nuevo
  const [mixed, setMixed] = useState<Record<string, string>>({});
  const [mixedRow, setMixedRow] = useState<string>(tenders[0]!.id);
  const [splitKind, setSplitKind] = useState<"EQUAL" | "BY_SEAT">("EQUAL");
  const [parts, setParts] = useState(2);
  const [splitMethods, setSplitMethods] = useState<Record<string, string>>({});
  // null = lo normal: según el ajuste de la sucursal; dividida siempre imprime.
  const [printChoice, setPrintChoice] = useState<boolean | null>(null);
  const [employeeId, setEmployeeId] = useState<string | null>(null);
  const [employeeSearch, setEmployeeSearch] = useState("");
  const [employeeDiscount, setEmployeeDiscount] = useState("");
  const [chosenDriver, setChosenDriver] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"discount" | "packaging" | "pin" | null>(null);
  const [discountSaving, setDiscountSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // El ref se actualiza al instante: frena el segundo toque antes de que React
  // vuelva a pintar el botón deshabilitado.
  const submittingRef = useRef(false);
  const [paid, setPaid] = useState<{ title: string; total: number; received: number; printed: boolean } | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { titleRef.current?.focus(); }, []);

  const asksDriver = orderType === "DELIVERY" && driver !== "assigned";
  const drivers = usePaymentList("/api/delivery", asksDriver);
  // Con un solo repartidor obligatorio no hay nada que elegir.
  const driverId = chosenDriver
    ?? (asksDriver && driver === "required" && drivers.list.length === 1 ? drivers.list[0]!.id : null);
  // Un domicilio que obliga repartidor lo cobra él completo: no se reparte.
  const canShare = !(asksDriver && driver === "required");

  const courtesyEnabled = settings.methods.includes("COURTESY");
  // Con una sola opción, la pestaña lleva su nombre y no hay nada más que elegir.
  const onlyOther = courtesyEnabled !== employeeAccountEnabled ? (courtesyEnabled ? "COURTESY" : "EMPLOYEE_ACCOUNT") : null;
  const method = tab === "MORE" ? (onlyOther ?? other) : tab;
  const employees = usePaymentList("/api/employees/sync", method === "EMPLOYEE_ACCOUNT");

  // ── Importes ──────────────────────────────────────────────────────────────
  const subtotal = useMemo(() => items.reduce((a, it) => a + it.subtotal, 0), [items]);
  const shownDiscount = discount > 0 ? discount : Math.max(0, cents(subtotal - total) / 100);
  const extra = Math.max(0, cents(total - (subtotal - shownDiscount)) / 100);
  // Una cortesía no cobra nada y lo del empleado sale de su nómina: sin propina.
  const tipAllowed = tab !== "MORE";
  const tipAmount = tipAllowed ? cents(total * (tipPercent / 100)) / 100 : 0;
  const due = cents(total + tipAmount) / 100;

  const received = cashEntry === "" ? due : Number(cashEntry) || 0;
  const cashDiff = cents(received - due) / 100;

  const mixedTenders = TENDER_METHODS
    .map((m) => ({ method: m.id as string, amount: Number(mixed[m.id]) || 0 }))
    .filter((t) => t.amount > 0);
  const mixedLeft = cents(due - mixedTenders.reduce((a, t) => a + t.amount, 0)) / 100;

  const seats = useMemo(() => {
    const bySeat = new Map<number, number>();
    let shared = 0;
    for (const it of items) {
      if (typeof it.seatNumber === "number") bySeat.set(it.seatNumber, (bySeat.get(it.seatNumber) ?? 0) + it.subtotal);
      else shared += it.subtotal;
    }
    return [...bySeat]
      .sort(([a], [b]) => a - b)
      .map(([seat, own]) => ({ seat, weight: own + shared / bySeat.size }));
  }, [items]);
  const people: SplitPerson[] = splitKind === "BY_SEAT"
    ? splitByWeight(due, seats.map((s) => s.weight)).map((amount, i) => ({ key: `s${seats[i]!.seat}`, label: `Asiento ${seats[i]!.seat}`, amount }))
    : splitEqual(due, parts).map((amount, i) => ({ key: `p${i}`, label: `Persona ${i + 1}`, amount }));
  const unpaidPeople = people.filter((p) => !splitMethods[p.key]).length;

  const employee = employees.list.find((e) => e.id === employeeId);
  const printReceipt = printChoice ?? (settings.printReceipt || tab === "SPLIT");

  // ── Qué falta para poder cobrar: el botón lo dice en vez de quedarse gris ──
  const missing: string | null = discountSaving
    ? "Guardando descuento…"
    : asksDriver && driver === "required" && !driverId
      ? "Elige repartidor"
      : tab === "CASH" && cashDiff < 0
        ? `Faltan ${money(-cashDiff)}`
        : tab === "MIXED" && mixedLeft !== 0
          ? mixedLeft > 0 ? `Faltan ${money(mixedLeft)}` : `Sobran ${money(-mixedLeft)}`
          : tab === "SPLIT" && unpaidPeople > 0
            ? unpaidPeople === 1 ? "Falta que pague 1 persona" : `Falta que paguen ${unpaidPeople} personas`
            : tab === "MORE" && !method
              ? "Elige una opción"
              : method === "EMPLOYEE_ACCOUNT" && !employee
                ? "Elige empleado"
                : null;
  const actionLabel = submitting
    ? "Cobrando…"
    : missing ?? (method === "COURTESY"
      ? "Registrar cortesía"
      : method === "EMPLOYEE_ACCOUNT"
        ? `Cargar a ${employee?.name}`
        : `Cobrar ${money(due)}`);

  const buildCharge = (overrideToken?: string | null): PaymentCharge => {
    const tip: PaymentTip | undefined = tipAmount > 0 ? { percent: tipPercent, amount: tipAmount } : undefined;
    const charge: PaymentCharge = { method: method ?? "CASH", tip, driverId, printReceipt, overrideToken };
    if (method === "EMPLOYEE_ACCOUNT") {
      charge.account = {
        employeeId: employeeId!,
        discountPct: employeeDiscount.trim() === "" ? null : Number(employeeDiscount),
      };
    }
    if (tab === "MIXED" || tab === "SPLIT") {
      const tenders = groupTenders(tab === "MIXED"
        ? mixedTenders
        : people.map((p) => ({ method: splitMethods[p.key]!, amount: p.amount })));
      // Si todo entró por el mismo método es un cobro normal, no uno mixto.
      if (tenders.length === 1) charge.method = tenders[0]!.method;
      else { charge.method = "MIXED"; charge.payments = tenders; }
    }
    if (tab === "SPLIT") {
      charge.split = {
        kind: splitKind,
        amounts: people.map((p) => p.amount),
        methods: people.map((p) => splitMethods[p.key]!),
        ...(splitKind === "BY_SEAT" ? { seats: seats.map((s) => s.seat) } : {}),
      };
    }
    return charge;
  };

  const heading = [
    tableName ? (/^mesa\b/i.test(tableName) ? tableName : `Mesa ${tableName}`) : null,
    orderNumber ? `Orden ${orderNumber.replace(/^#/, "")}` : "Venta nueva",
  ].filter(Boolean).join(" · ");

  const charge = async (overrideToken?: string | null) => {
    if (missing || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const result = await onConfirm(buildCharge(overrideToken));
      // Solo el efectivo se detiene en el cambio: es donde hay algo que entregar.
      if (tab === "CASH") {
        const paidTotal = result?.total ?? due;
        setPaid({ title: heading, total: paidTotal, received: cashEntry === "" ? paidTotal : received, printed: printReceipt });
      } else {
        onFinish();
      }
    } catch {
      // El padre ya avisó qué falló; seguimos aquí para poder reintentar.
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const pressCharge = () => {
    if (method === "COURTESY" && requiresDiscountOverride) setDialog("pin");
    else void charge();
  };

  // Botón Atrás de Android: sale del cobro, no de la pantalla de atrás.
  useModal(true, () => { if (paid) onFinish(); else if (!submitting) onClose(); });

  if (paid) return <ChangeScreen paid={paid} onPrint={onPrintReceipt} onFinish={onFinish} />;

  const pressCash = (key: string) => {
    setCashEntry(typeAmount(cashFresh && key !== "back" ? "" : cashEntry, key));
    setCashFresh(false);
  };
  const pressBill = (value: string) => { setCashEntry(value); setCashFresh(true); };

  const tabs: { id: Tab; label: string; icon: React.ElementType }[] = [
    ...tenders,
    ...(canShare && tenders.length > 1 ? [{ id: "MIXED" as const, label: "Mixto", icon: Layers }] : []),
    ...(canShare ? [{ id: "SPLIT" as const, label: "Dividir", icon: Users }] : []),
    ...(onlyOther === "COURTESY" ? [{ id: "MORE" as const, label: "Cortesía", icon: Gift }]
      : onlyOther ? [{ id: "MORE" as const, label: "Empleado", icon: UserRound }]
      : courtesyEnabled ? [{ id: "MORE" as const, label: "Más", icon: MoreHorizontal }]
      : []),
  ];

  return (
    <Shell labelledBy="payment-title">
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:grid md:grid-cols-[minmax(0,5fr)_minmax(0,8fr)] md:overflow-hidden">
        {/* La cuenta */}
        <section className="flex shrink-0 flex-col gap-3 border-bd bg-surf-1 p-4 md:min-h-0 md:border-r">
          <div className="flex items-center gap-3">
            <TouchButton onClick={onClose} disabled={submitting} className="flex items-center gap-2 px-3">
              <ArrowLeft size={18} aria-hidden /> Volver
            </TouchButton>
            <h2 id="payment-title" ref={titleRef} tabIndex={-1} className="min-w-0 truncate text-[15px] font-semibold text-tx-sec outline-none">
              <span className="sr-only">Cobrar </span>{heading}
            </h2>
          </div>
          <div className="font-display text-[44px] font-bold leading-none">{money(due)}</div>

          <ul className="hidden min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto text-[15px] md:flex">
            {items.map((it, i) => (
              <li key={i} className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 break-words">
                  {it.quantity} × {it.name}
                  {typeof it.seatNumber === "number" && <span className="text-tx-sec"> (asiento {it.seatNumber})</span>}
                </span>
                <span className="shrink-0 tabular-nums">{money(it.subtotal)}</span>
              </li>
            ))}
          </ul>
          {(shownDiscount > 0 || extra > 0 || tipAmount > 0) && (
            <dl className="flex flex-col gap-1 border-t border-bd pt-2 text-[15px]">
              {shownDiscount > 0 && <Line label="Descuento" value={`−${money(shownDiscount)}`} />}
              {extra > 0 && <Line label={orderType === "DELIVERY" ? "Envío" : "Otros cargos"} value={money(extra)} />}
              {tipAmount > 0 && <Line label={`Propina ${tipPercent}%`} value={money(tipAmount)} />}
            </dl>
          )}

          {(onApplyDiscount || orderId) && (
            <div className="flex gap-2">
              {onApplyDiscount && (
                <TouchButton onClick={() => setDialog("discount")} disabled={discountSaving || submitting} className="flex flex-1 items-center justify-center gap-2">
                  <Tag size={18} aria-hidden /> {shownDiscount > 0 ? "Cambiar descuento" : "Descuento"}
                </TouchButton>
              )}
              {orderId && (
                <TouchButton onClick={() => setDialog("packaging")} disabled={submitting} className="flex flex-1 items-center justify-center gap-2">
                  <Package size={18} aria-hidden /> Empaques
                </TouchButton>
              )}
            </div>
          )}

          {tipAllowed && (
            <div role="group" aria-label="Propina">
              <div className="mb-1.5 text-[14px] text-tx-sec">Propina</div>
              <div className="grid auto-cols-fr grid-flow-col gap-2">
                {[0, ...settings.tipSuggestions].map((pct) => (
                  <TouchButton key={pct} selected={tipPercent === pct} onClick={() => setTipPercent(pct)} className="tabular-nums">
                    {pct === 0 ? "Sin" : `${pct}%`}
                  </TouchButton>
                ))}
              </div>
            </div>
          )}

          {tab === "CASH" && (
            <div className="grid grid-cols-2 gap-3 rounded-md bg-surf-3 px-4 py-3">
              <Amount label="Recibido" value={cashEntry === "" ? money(due) : `$${cashEntry}`} />
              <div aria-live="polite">
                <Amount label={cashDiff < 0 ? "Faltan" : "Cambio"} value={money(Math.abs(cashDiff))} danger={cashDiff < 0} />
              </div>
            </div>
          )}
        </section>

        {/* Cómo paga */}
        <section className="flex shrink-0 grow flex-col gap-3 p-4 pb-0 md:min-h-0">
          <div role="group" aria-label="Forma de pago" className="grid grid-cols-3 gap-2 sm:auto-cols-fr sm:grid-flow-col sm:grid-cols-none">
            {tabs.map(({ id, label, icon: Icon }) => (
              <TouchButton key={id} selected={tab === id} onClick={() => setTab(id)} size="lg" className="flex flex-col items-center justify-center gap-1 px-1">
                <Icon size={20} aria-hidden /> {label}
              </TouchButton>
            ))}
          </div>

          {asksDriver && (
            <div role="group" aria-label="Repartidor" className="flex items-center gap-2 overflow-x-auto">
              <span className="shrink-0 text-[14px] text-tx-sec">Repartidor</span>
              <ListNotice status={drivers.status} loading="Cargando…" failed="No se pudo cargar la lista." onRetry={drivers.retry} />
              {drivers.status === "ready" && drivers.list.length === 0 && (
                <span className="text-[15px]">No hay repartidores activos</span>
              )}
              {drivers.list.map((d) => (
                <TouchButton key={d.id} selected={driverId === d.id} onClick={() => setChosenDriver(chosenDriver === d.id ? null : d.id)} className="shrink-0 px-4">
                  {d.name}{d.isAvailable === false ? " (ocupado)" : ""}
                </TouchButton>
              ))}
            </div>
          )}

          <div className="flex min-h-0 flex-1 flex-col gap-3">
            {tab === "CASH" && (
              <>
                <div className="grid auto-cols-fr grid-flow-col gap-2" role="group" aria-label="Con cuánto paga">
                  <TouchButton selected={cashEntry === ""} onClick={() => pressBill("")}>Exacto</TouchButton>
                  {billSuggestions(due).map((b) => (
                    <TouchButton key={b} selected={cashFresh && cashEntry === String(b)} onClick={() => pressBill(String(b))} className="tabular-nums">
                      {bill(b)}
                    </TouchButton>
                  ))}
                </div>
                <Keypad onKey={pressCash} />
              </>
            )}

            {(tab === "CARD" || tab === "TRANSFER") && (
              <DigitalPanel key={tab} method={tab} orderId={orderId} amount={due} orderTotal={total} transferAccount={transferAccount} onPaidOnline={onFinish} />
            )}

            {tab === "MIXED" && (
              <div className="grid min-h-0 flex-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-2">
                  {tenders.map((m) => (
                    <TouchButton key={m.id} selected={mixedRow === m.id} onClick={() => setMixedRow(m.id)} size="lg" className="flex items-center justify-between gap-2 px-4">
                      <span>{m.label}</span>
                      <span className="text-[20px] font-bold tabular-nums">${mixed[m.id] || "0"}</span>
                    </TouchButton>
                  ))}
                  <TouchButton
                    disabled={mixedLeft === 0}
                    onClick={() => {
                      const rest = cents((Number(mixed[mixedRow]) || 0) + mixedLeft) / 100;
                      setMixed((v) => ({ ...v, [mixedRow]: rest > 0 ? String(rest) : "" }));
                    }}
                  >
                    Poner aquí el resto
                  </TouchButton>
                </div>
                <div className="flex min-h-0 flex-col">
                  <Keypad onKey={(k) => setMixed((v) => ({ ...v, [mixedRow]: typeAmount(v[mixedRow] ?? "", k) }))} />
                </div>
              </div>
            )}

            {tab === "SPLIT" && (
              <SplitPanel
                kind={splitKind}
                onKindChange={setSplitKind}
                hasSeats={seats.length > 1}
                parts={parts}
                onPartsChange={(n) => setParts(Math.min(20, Math.max(2, n)))}
                people={people}
                tenders={tenders}
                methods={splitMethods}
                onMethod={(key, m) => setSplitMethods((v) => ({ ...v, [key]: m }))}
              />
            )}

            {tab === "MORE" && !onlyOther && (
              <div className="grid grid-cols-2 gap-2">
                <TouchButton selected={other === "COURTESY"} onClick={() => setOther("COURTESY")} size="lg" className="flex items-center justify-center gap-2">
                  <Gift size={20} aria-hidden /> Cortesía
                </TouchButton>
                <TouchButton selected={other === "EMPLOYEE_ACCOUNT"} onClick={() => setOther("EMPLOYEE_ACCOUNT")} size="lg" className="flex items-center justify-center gap-2">
                  <UserRound size={20} aria-hidden /> Empleado
                </TouchButton>
              </div>
            )}
            {method === "COURTESY" && (
              <p className="max-w-[46ch] text-[17px] leading-relaxed">
                La cuenta se cierra sin cobrar <b className="tabular-nums">{money(total)}</b>.
                {requiresDiscountOverride && " Un supervisor debe autorizarla con su PIN."}
              </p>
            )}
            {method === "EMPLOYEE_ACCOUNT" && (
              <EmployeePanel
                people={employees}
                selected={employeeId}
                onSelect={setEmployeeId}
                search={employeeSearch}
                onSearch={setEmployeeSearch}
                discount={employeeDiscount}
                onDiscount={setEmployeeDiscount}
              />
            )}
          </div>

          <div className="sticky bottom-0 -mx-4 flex shrink-0 gap-2 border-t border-bd bg-surf-0 p-4">
            {onPrintReceipt && (
              <TouchButton
                selected={printReceipt}
                onClick={() => setPrintChoice(!printReceipt)}
                disabled={submitting}
                size="xl"
                className="flex items-center gap-2 px-4"
              >
                <Printer size={20} aria-hidden /> {printReceipt ? "Con ticket" : "Sin ticket"}
              </TouchButton>
            )}
            <button
              type="button"
              onClick={pressCharge}
              disabled={missing !== null || submitting}
              className="h-[64px] flex-1 touch-manipulation rounded-md bg-[var(--brand)] px-3 text-[19px] font-bold tabular-nums text-[var(--brand-fg)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tx-pri active:bg-[var(--brand-active)] disabled:cursor-not-allowed disabled:bg-surf-3 disabled:text-tx-pri"
            >
              {actionLabel}
            </button>
          </div>
        </section>
      </div>

      {dialog === "packaging" && orderId && (
        <OrderPackagingPanel orderId={orderId} orderNumber={orderNumber ?? ""} onClose={() => setDialog(null)} />
      )}
      {onApplyDiscount && (
        <DiscountModal
          isOpen={dialog === "discount"}
          onClose={() => setDialog(null)}
          subtotal={subtotal}
          requiresOverride={requiresDiscountOverride}
          initialType="fixed"
          initialValue={shownDiscount}
          onApply={(type, value, reason) => {
            setDiscountSaving(true);
            // Si falla, el padre avisa; la pantalla de cobro sigue abierta.
            void Promise.resolve(onApplyDiscount(type, value, reason))
              .catch(() => {})
              .finally(() => setDiscountSaving(false));
          }}
        />
      )}
      <ManagerOverrideModal
        isOpen={dialog === "pin"}
        onClose={() => setDialog(null)}
        permission="apply_discount"
        // El token se toma aquí mismo y viaja con este cobro; si se quedara
        // pendiente, cualquier otra petición podría consumirlo antes.
        onSuccess={() => { void charge(consumePendingOverride()); }}
      />
    </Shell>
  );
}

function Shell({ labelledBy, narrow = false, children }: { labelledBy: string; narrow?: boolean; children: React.ReactNode }) {
  // Tocar fuera NO cierra: un roce accidental perdía todo lo capturado (BUG-28).
  return (
    <div role="dialog" aria-modal="true" aria-labelledby={labelledBy} className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 font-sans lg:p-6">
      <div className={`flex h-full w-full flex-col overflow-hidden bg-surf-0 text-tx-pri lg:h-[min(88vh,720px)] lg:rounded-xl lg:border lg:border-bd-strong ${narrow ? "lg:max-w-xl" : "lg:max-w-5xl"}`}>
        {children}
      </div>
    </div>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-tx-sec">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

function Amount({ label, value, danger = false }: { label: string; value: string; danger?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="text-[14px] text-tx-sec">{label}</div>
      <div className={`truncate text-[24px] font-bold tabular-nums ${danger ? "text-danger" : ""}`}>{value}</div>
    </div>
  );
}

/** Cambio a dar, en grande. Es lo último que ve el cajero en todo cobro en efectivo. */
function ChangeScreen({ paid, onPrint, onFinish }: {
  paid: { title: string; total: number; received: number; printed: boolean };
  onPrint?: () => void | Promise<void>;
  onFinish: () => void;
}) {
  const [printing, setPrinting] = useState(false);
  const [printed, setPrinted] = useState(paid.printed);
  const change = cents(paid.received - paid.total) / 100;
  const print = async () => {
    if (!onPrint || printing) return;
    setPrinting(true);
    try {
      await onPrint();
      setPrinted(true);
    } catch {
      // El padre avisa; el botón queda listo para reintentar.
    } finally {
      setPrinting(false);
    }
  };
  return (
    <Shell labelledBy="payment-change" narrow>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="text-[15px] text-tx-sec">Cobro registrado. {paid.title}</div>
        <h2 id="payment-change" className="text-[24px] font-semibold">{change < 0 ? "El total subió, faltan" : "Cambio a dar"}</h2>
        <div className={`font-display text-[clamp(56px,14vw,96px)] font-bold leading-none ${change < 0 ? "text-danger" : ""}`}>
          {money(Math.abs(change))}
        </div>
        <div className="text-[17px] tabular-nums text-tx-sec">
          Total {money(paid.total)}, recibido {money(paid.received)}
        </div>
      </div>
      <div className="flex shrink-0 gap-2 border-t border-bd p-4">
        {onPrint && (
          <TouchButton onClick={() => void print()} disabled={printing} size="xl" className="flex items-center gap-2 px-5">
            <Printer size={20} aria-hidden /> {printing ? "Imprimiendo…" : printed ? "Imprimir otra vez" : "Imprimir ticket"}
          </TouchButton>
        )}
        <button
          type="button"
          onClick={onFinish}
          className="h-[64px] flex-1 touch-manipulation rounded-md bg-[var(--brand)] text-[19px] font-bold text-[var(--brand-fg)] active:bg-[var(--brand-active)]"
        >
          Listo
        </button>
      </div>
    </Shell>
  );
}

const inputClass =
  "min-h-[48px] rounded-md border border-bd-strong bg-surf-2 px-3 text-[16px] text-tx-pri outline-none placeholder:text-tx-sec focus:border-[var(--brand)]";

function EmployeePanel({ people, selected, onSelect, search, onSearch, discount, onDiscount }: {
  people: ReturnType<typeof usePaymentList>;
  selected: string | null;
  onSelect: (id: string) => void;
  search: string;
  onSearch: (s: string) => void;
  discount: string;
  onDiscount: (s: string) => void;
}) {
  const q = search.trim().toLowerCase();
  const shown = q ? people.list.filter((e) => e.name.toLowerCase().includes(q)) : people.list;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <p className="text-[15px] text-tx-sec">Se descuenta de su nómina y no entra a caja.</p>
      <div className="flex gap-2">
        <input value={search} onChange={(e) => onSearch(e.target.value)} placeholder="Buscar empleado" aria-label="Buscar empleado" className={`${inputClass} min-w-0 flex-1`} />
        <label className="flex items-center gap-2 text-[14px] text-tx-sec">
          Descuento %
          <input
            value={discount}
            onChange={(e) => onDiscount(e.target.value.replace(/[^0-9.]/g, ""))}
            inputMode="decimal"
            placeholder="El suyo"
            className={`${inputClass} w-[96px] text-right tabular-nums`}
          />
        </label>
      </div>
      <ListNotice status={people.status} loading="Cargando empleados…" failed="No se pudo cargar la lista de empleados." onRetry={people.retry} />
      {people.status === "ready" && shown.length === 0 && <p className="text-[15px]">Ningún empleado coincide.</p>}
      <div className="grid min-h-0 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
        {shown.map((e) => (
          <TouchButton key={e.id} selected={selected === e.id} onClick={() => onSelect(e.id)} size="lg" className="truncate">
            {e.name}
          </TouchButton>
        ))}
      </div>
    </div>
  );
}
