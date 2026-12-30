"use client";
import React from "react";
import { CheckCircle2, Circle, Globe, Printer } from "lucide-react";
import { TouchButton } from "@/components/ui/TouchButton";
import { clock, elapsed, money } from "@/lib/format";
import { accountTitle, orderTypeOf, payMethodLabel, type OpenAccount } from "./account";

const STATUS: Record<string, { label: string; tone: string }> = {
  READY: { label: "Lista", tone: "text-success" },
  ON_THE_WAY: { label: "En camino", tone: "text-info" },
};

/**
 * Un renglón por cuenta: tocarlo la abre (o abre el detalle si ya se cobró). Al
 * lado solo quedan las dos acciones que no pueden esperar: imprimir y cobrar.
 */
export function AccountRow({ account, now, paid, hideMoney, selection, onOpen, onPrint, onCharge }: {
  account: OpenAccount;
  now: number;
  paid: boolean;
  hideMoney: boolean;
  /** null = no se está seleccionando; -1 = sin marcar; 0+ = orden en que se marcó. */
  selection: number | null;
  onOpen: () => void;
  onPrint: () => void;
  onCharge: () => void;
}) {
  const title = accountTitle(account);
  const type = orderTypeOf(account.rawType);
  const Icon = type.icon;
  const when = clock(account.createdAt);
  const status = paid ? undefined : STATUS[account.status];
  const selecting = selection !== null;
  const checked = selecting && selection >= 0;
  const facts = [
    `#${account.orderNumber}`,
    paid ? payMethodLabel(account.paymentMethod) : null,
    !paid && account.rawType === "DINE_IN" && (account.numberOfGuests ?? 0) > 1 ? `${account.numberOfGuests} personas` : null,
    !paid && account.itemsCount > 0 ? `${account.itemsCount} ${account.itemsCount === 1 ? "producto" : "productos"}` : null,
    account.driver,
    account.takenBy && account.takenBy !== account.driver ? `Tomó ${account.takenBy}` : null,
    !paid && account.phone,
  ].filter(Boolean).join(" · ");

  return (
    <li
      className={`flex items-center gap-x-2 border-b border-bd py-2 pl-2 pr-1 sm:flex-nowrap sm:py-1.5 ${paid ? "" : "flex-wrap"} ${checked ? "bg-surf-hover" : ""}`}
    >
      <button
        type="button"
        onClick={onOpen}
        aria-pressed={selecting ? checked : undefined}
        aria-label={selecting
          ? `Seleccionar cuenta de ${title}`
          : `${paid || account.itemsLocked ? "Ver" : "Editar"} cuenta de ${title}`}
        className={`flex h-[52px] min-w-0 flex-1 ${paid ? "basis-0" : "basis-full"} touch-manipulation items-center gap-3 rounded-md text-left active:bg-surf-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand)] sm:basis-0`}
      >
        {selecting && (checked
          ? <CheckCircle2 size={24} className="shrink-0 text-tx-pri" aria-hidden />
          : <Circle size={24} className="shrink-0 text-tx-sec" aria-hidden />)}
        <span
          className="flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-md bg-surf-3"
          style={{ color: type.color }}
          title={type.label}
        >
          <Icon size={20} aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-[16px] font-semibold leading-tight">{title}</span>
            {account.isWeb && (
              <span className="flex shrink-0 items-center gap-1 text-[12px] font-semibold text-tx-pri">
                <Globe size={13} className="text-info" aria-hidden /> Web
              </span>
            )}
            {status && <span className={`shrink-0 text-[13px] font-semibold ${status.tone}`}>{status.label}</span>}
            {checked && <span className="shrink-0 text-[13px] text-tx-sec">{selection === 0 ? "Cuenta final" : "Se junta"}</span>}
          </span>
          <span className="block truncate text-[13px] leading-snug text-tx-sec">{facts}</span>
        </span>
        <span className="shrink-0 text-right text-[13px] leading-snug text-tx-sec">
          {paid
            ? <><span className="block text-tx-pri">{when.time}</span>{when.date}</>
            : <><span className="block text-tx-pri">{elapsed(account.createdAt, now)}</span>{when.time}</>}
        </span>
        <span className="min-w-[84px] shrink-0 text-right text-[16px] font-bold">{money(account.total)}</span>
      </button>

      {!selecting && (
        <span className="ml-auto flex shrink-0 gap-2">
          <TouchButton
            onClick={onPrint}
            aria-label={paid ? `Reimprimir recibo de ${title}` : `Imprimir cuenta de ${title}`}
            className="flex w-[48px] items-center justify-center"
          >
            <Printer size={20} aria-hidden />
          </TouchButton>
          {!paid && !hideMoney && (account.chargeBlocked ? (
            <span role="note" className="flex h-[48px] w-[104px] items-center justify-center text-center text-[13px] font-semibold leading-tight text-tx-sec">
              {account.chargeBlocked}
            </span>
          ) : (
            <TouchButton tone="primary" onClick={onCharge} aria-label={`Cobrar cuenta de ${title}`} className="w-[104px]">
              Cobrar
            </TouchButton>
          ))}
        </span>
      )}
    </li>
  );
}
