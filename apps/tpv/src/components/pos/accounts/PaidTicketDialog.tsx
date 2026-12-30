"use client";
import React, { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, Banknote, CreditCard, Loader2, Package, Printer, Undo2, Wallet } from "lucide-react";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";
import OrderPackagingPanel from "@/components/pos/OrderPackagingPanel";
import { loadOrder } from "@/lib/order-repository";
import { clock, money } from "@/lib/format";
import { accountTitle, mapOrderItems, orderTypeOf, payMethodLabel, type AccountItem, type OpenAccount } from "./account";

const MIN_REASON = 5;

// Métodos a los que el servidor permite corregir (CORRECTABLE_PAYMENT_METHODS).
const CORRECTION_METHODS = [
  { key: "CASH", label: "Efectivo", icon: Banknote },
  { key: "TRANSFER", label: "Transferencia", icon: ArrowLeftRight },
  { key: "CARD", label: "Tarjeta", icon: CreditCard },
];

const FIELD =
  "w-full rounded-md border border-bd-strong bg-surf-2 px-3 text-[16px] text-tx-pri outline-none placeholder:text-tx-sec focus:border-[var(--brand)]";

export interface PaidTicketActions {
  onReprint?: (id: string) => void;
  /** Sin permiso no se pasa y el botón no aparece. Debe lanzar si falla. */
  onCorrectMethod?: (account: OpenAccount, method: string, reason: string) => Promise<void>;
  onRefund?: (account: OpenAccount, payload: { amount?: number; reason: string }) => Promise<void>;
}

/** Detalle de un ticket ya cobrado. Corregir y reembolsar viven aquí dentro, no
 *  en la lista: son raros y mueven dinero, así que piden abrir el ticket. */
export function PaidTicketDialog({ account, onClose, onReprint, onCorrectMethod, onRefund }: PaidTicketActions & {
  account: OpenAccount;
  onClose: () => void;
}) {
  const [items, setItems] = useState<AccountItem[] | null>(account.items ?? null);
  const [extras, setExtras] = useState<{ label: string; amount: number }[]>([]);
  const [view, setView] = useState<"ticket" | "correct" | "refund">("ticket");
  const [packaging, setPackaging] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [refunded, setRefunded] = useState(0);
  const left = Math.round((account.total - refunded) * 100) / 100;
  const [amount, setAmount] = useState("");
  // Segundo toque antes de que React deshabilite el botón: no repetir la operación.
  const inFlight = useRef(false);

  useEffect(() => {
    let cancelled = false;
    loadOrder(account.id)
      .then((o: any) => {
        if (cancelled) return;
        setItems(mapOrderItems(o?.items));
        setRefunded(Number(o?.refundedAmount ?? 0));
        setExtras([
          { label: "Descuento", amount: -(Number(o?.discount ?? 0) + Number(o?.promoDiscount ?? 0)) },
          { label: "Envío", amount: Number(o?.deliveryFee ?? 0) },
          { label: "Propina (aparte del total)", amount: Number(o?.tip ?? 0) },
          { label: "Ya reembolsado", amount: -Number(o?.refundedAmount ?? 0) },
        ].filter((x) => x.amount !== 0));
      })
      // Sin conexión: se queda con lo que ya traía la lista.
      .catch(() => { if (!cancelled) setItems((cur) => cur ?? []); });
    return () => { cancelled = true; };
  }, [account.id]);

  const run = async (key: string, action: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(key);
    try {
      await action();
      onClose();
    } catch {
      // Quien ejecuta la acción ya mostró el motivo; la ventana queda abierta.
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  const when = clock(account.createdAt);
  const open = (next: typeof view) => { setReason(""); setAmount(String(left)); setView(next); };
  const reasonOk = reason.trim().length >= MIN_REASON;
  const refund = Number(amount);
  const refundOk = amount.trim() !== "" && Number.isFinite(refund) && refund > 0 && refund <= left + 0.005;
  const back = <TouchButton onClick={() => open("ticket")} disabled={busy !== null} className="flex-1">Volver</TouchButton>;

  if (view === "correct" && onCorrectMethod) {
    return (
      <BaseModal
        open onClose={onClose} busy={busy !== null}
        title="Corregir método de pago"
        description={`#${account.orderNumber} · ${money(account.total)} · se cobró como ${payMethodLabel(account.paymentMethod)}. No se hace un cobro nuevo.`}
        footer={back}
      >
        <label className="flex flex-col gap-1 text-[14px] text-tx-sec">
          Motivo de la corrección
          <input
            autoFocus value={reason} maxLength={500} disabled={busy !== null}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Mínimo 5 letras" className={`${FIELD} h-[48px]`}
          />
        </label>
        <p className="mb-2 mt-4 text-[14px] text-tx-sec">Cambiar a</p>
        <div className="flex gap-2">
          {CORRECTION_METHODS.filter((m) => m.key !== (account.paymentMethod || "").toUpperCase()).map((m) => (
            <TouchButton
              key={m.key} size="lg" disabled={!reasonOk || busy !== null}
              onClick={() => void run(m.key, () => onCorrectMethod(account, m.key, reason.trim()))}
              className="flex flex-1 items-center justify-center gap-2"
            >
              {busy === m.key ? <Loader2 size={18} className="animate-spin" aria-hidden /> : <m.icon size={18} aria-hidden />}
              {m.label}
            </TouchButton>
          ))}
        </div>
      </BaseModal>
    );
  }

  if (view === "refund" && onRefund) {
    return (
      <BaseModal
        open onClose={onClose} busy={busy !== null}
        title="Reembolsar"
        description={`#${account.orderNumber} de ${accountTitle(account)}. Se cobraron ${money(account.total)}${refunded ? ` y ya se devolvieron ${money(refunded)}` : ""}.`}
        footer={<>
          {back}
          <TouchButton
            tone="danger" disabled={!reason.trim() || !refundOk || busy !== null}
            onClick={() => void run("refund", () => onRefund(account, {
              // Sin monto = todo lo que falta por devolver.
              amount: Math.abs(refund - left) < 0.005 ? undefined : refund,
              reason: reason.trim(),
            }))}
            className="flex flex-[2] items-center justify-center gap-2"
          >
            {busy ? <Loader2 size={18} className="animate-spin" aria-hidden /> : <Undo2 size={18} aria-hidden />}
            Reembolsar {refundOk ? money(refund) : ""}
          </TouchButton>
        </>}
      >
        <div className="flex flex-col gap-3">
          <div className="flex items-end gap-2">
            <label className="flex flex-1 flex-col gap-1 text-[14px] text-tx-sec">
              Cuánto se devuelve
              <input
                type="number" inputMode="decimal" min={0} step="0.01" value={amount}
                onChange={(e) => setAmount(e.target.value)} className={`${FIELD} h-[48px]`}
              />
            </label>
            <TouchButton onClick={() => setAmount(String(left))} className="px-4">Todo</TouchButton>
          </div>
          <label className="flex flex-col gap-1 text-[14px] text-tx-sec">
            Motivo del reembolso
            <input
              value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)}
              placeholder="Por ejemplo: cobré de más" className={`${FIELD} h-[48px]`}
            />
          </label>
          {!refundOk && amount.trim() !== "" && (
            <p role="alert" className="text-[14px] text-danger">El monto debe ser mayor a cero y no pasar de {money(left)}.</p>
          )}
        </div>
      </BaseModal>
    );
  }

  return (
    <>
      <BaseModal
        open onClose={onClose} size="lg"
        title={accountTitle(account)}
        description={[
          `#${account.orderNumber}`, orderTypeOf(account.rawType).label, `${when.date} ${when.time}`,
          payMethodLabel(account.paymentMethod), account.driver && `Repartidor: ${account.driver}`, account.takenBy && `Tomó: ${account.takenBy}`,
        ].filter(Boolean).join(" · ")}
        footer={
          <div className="flex flex-1 flex-wrap gap-2">
            <TouchButton onClick={() => onReprint?.(account.id)} className="flex flex-1 items-center justify-center gap-2 whitespace-nowrap px-3">
              <Printer size={18} className="shrink-0" aria-hidden /> Reimprimir
            </TouchButton>
            <TouchButton onClick={() => setPackaging(true)} className="flex flex-1 items-center justify-center gap-2 px-3">
              <Package size={18} className="shrink-0" aria-hidden /> Empaques
            </TouchButton>
            {onCorrectMethod && (
              <TouchButton onClick={() => open("correct")} className="flex flex-1 items-center justify-center gap-2 whitespace-nowrap px-3">
                <Wallet size={18} className="shrink-0" aria-hidden /> Corregir método
              </TouchButton>
            )}
            {onRefund && (
              <TouchButton tone="danger" onClick={() => open("refund")} className="flex flex-1 items-center justify-center gap-2 px-3">
                <Undo2 size={18} className="shrink-0" aria-hidden /> Reembolsar
              </TouchButton>
            )}
          </div>
        }
      >
        {items === null ? (
          <p role="status" className="flex items-center gap-2 py-3 text-[15px] text-tx-sec">
            <Loader2 size={18} className="animate-spin" aria-hidden /> Cargando productos…
          </p>
        ) : items.length === 0 ? (
          <p className="py-3 text-[15px] text-tx-sec">Sin internet no se pueden ver los productos de este ticket.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-bd text-[15px]">
            {items.map((it, i) => (
              <li key={it.id ?? i} className="flex items-baseline gap-3 py-2">
                <span className="w-7 shrink-0 font-semibold tabular-nums text-tx-sec">{it.quantity}×</span>
                <span className="min-w-0 flex-1">
                  {it.name}
                  {it.notes && <span className="block text-[14px] text-tx-sec">{it.notes}</span>}
                </span>
                <span className="shrink-0 tabular-nums">{money(it.subtotal)}</span>
              </li>
            ))}
          </ul>
        )}
        <dl className="border-t border-bd-strong pt-2 text-[15px]">
          {extras.map((x) => (
            <div key={x.label} className="flex justify-between py-0.5 text-tx-sec">
              <dt>{x.label}</dt><dd className="tabular-nums">{money(x.amount)}</dd>
            </div>
          ))}
          <div className="flex items-baseline justify-between py-1 font-semibold">
            <dt>Total</dt><dd className="text-[20px] font-bold">{money(account.total)}</dd>
          </div>
        </dl>
      </BaseModal>
      {packaging && (
        <OrderPackagingPanel orderId={account.id} orderNumber={account.orderNumber} onClose={() => setPackaging(false)} />
      )}
    </>
  );
}
