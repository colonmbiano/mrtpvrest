"use client";
import React, { useRef, useState } from "react";
import { Bike, Loader2, Printer } from "lucide-react";
import { TouchButton } from "@/components/ui/TouchButton";
import { confirmDialog } from "@/lib/dialogs";
import { clock, money } from "@/lib/format";
import { toast } from "sonner";
import type { DeliveredOrder } from "./useDeliveredUnpaid";

const sum = (orders: DeliveredOrder[]) => orders.reduce((n, o) => n + o.total, 0);
const deliveries = (n: number) => `${n} ${n === 1 ? "entrega" : "entregas"}`;

/**
 * Entregas de hoy que nadie ha cobrado, por repartidor. Antes, al marcarse como
 * entregadas, desaparecían de "Abiertas" y parecía que se habían borrado.
 */
export function DeliveredPane({ orders, onCollect, onReload, onPrint }: {
  orders: DeliveredOrder[];
  onCollect: (order: DeliveredOrder) => Promise<void>;
  onReload: () => void;
  onPrint?: (id: string) => void;
}) {
  // El ref cierra el paso a un segundo toque antes de que React repinte.
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);

  const receive = async (batch: DeliveredOrder[], driver: string) => {
    if (lock.current) return;
    lock.current = true;
    try {
      const cash = batch[0]!.isCash;
      const what = batch.length === 1 ? `${batch[0]!.customerName} · #${batch[0]!.orderNumber}` : deliveries(batch.length);
      const ok = await confirmDialog({
        title: cash
          ? (driver === "Sin repartidor" ? `¿Ya tienes estos ${money(sum(batch))}?` : `¿${driver} ya te dio ${money(sum(batch))}?`)
          : `¿Ya te llegó la transferencia de ${money(sum(batch))}?`,
        message: cash ? `${what}. Pasa a Cobradas y entra a tu caja.` : `${what}. Pasa a Cobradas; no entra a tu caja.`,
        confirmLabel: "Sí, recibido",
        cancelLabel: "Todavía no",
      });
      if (!ok) return;
      setBusy(true);
      let received = 0;
      let failure = "";
      // De una en una: si alguna falla se queda en la lista para reintentar.
      for (const order of batch) {
        try { await onCollect(order); received += order.total; } catch (err) { failure = (err as Error).message; }
      }
      if (received > 0) toast.success(`Recibido ${money(received)}`);
      if (failure) { toast.error(`No se registró todo: ${failure}`); onReload(); }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  if (orders.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-1 text-center text-[16px] text-tx-sec">
        <b className="text-[17px] text-tx-pri">Nada pendiente de recibir</b>
        Las entregas de hoy sin cobrar aparecen aquí.
      </div>
    );
  }

  return (
    <div className="-mr-2 min-h-0 flex-1 overflow-y-auto overscroll-contain pr-2">
      {[...new Set(orders.map((o) => o.driver))].map((driver) => {
        const list = orders.filter((o) => o.driver === driver);
        const cash = list.filter((o) => o.isCash);
        const transfers = list.length - cash.length;
        return (
          <section key={driver} aria-label={`Entregas de ${driver}`} className="mb-3">
            <header className="flex items-center gap-3 border-b border-bd px-2 py-2">
              <span className="flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-md bg-surf-3">
                <Bike size={20} className="text-[#E8590C]" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-[18px] font-bold leading-tight">{driver}</h2>
                <p className="truncate text-[13px] text-tx-sec">
                  {cash.length > 0 && `${deliveries(cash.length)} en efectivo`}
                  {cash.length > 0 && transfers > 0 && " · "}
                  {transfers > 0 && `${transfers} por transferencia`}
                </p>
              </div>
              {cash.length > 0 && <b className="shrink-0 text-[24px] tabular-nums">{money(sum(cash))}</b>}
              {cash.length > 1 && (
                <TouchButton disabled={busy} onClick={() => receive(cash, driver)} className="shrink-0 px-4">Recibir todo</TouchButton>
              )}
            </header>
            <ul>
              {list.map((o) => (
                <li key={o.id} className="flex items-center gap-2 border-b border-bd py-1.5 pl-2 pr-1">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[16px] font-semibold leading-tight">{o.customerName}</p>
                    <p className="truncate text-[13px] text-tx-sec">#{o.orderNumber} · {o.methodLabel} · Entregada {clock(o.deliveredAt).time}</p>
                  </div>
                  <b className="min-w-[84px] shrink-0 text-right text-[16px]">{money(o.total)}</b>
                  {onPrint && (
                    <TouchButton onClick={() => onPrint(o.id)} aria-label={`Imprimir cuenta de ${o.customerName}`} className="flex w-[48px] shrink-0 items-center justify-center">
                      <Printer size={20} aria-hidden />
                    </TouchButton>
                  )}
                  <TouchButton
                    tone="primary" disabled={busy} onClick={() => receive([o], driver)}
                    aria-label={`${o.isCash ? "Recibir" : "Confirmar"} ${money(o.total)} de ${o.customerName}`} className="flex w-[104px] shrink-0 items-center justify-center"
                  >
                    {busy ? <Loader2 size={20} className="animate-spin" aria-hidden /> : o.isCash ? "Recibir" : "Confirmar"}
                  </TouchButton>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
