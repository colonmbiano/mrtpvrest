"use client";
import React, { useState } from "react";
import { Bike, ChefHat, Loader2, Merge } from "lucide-react";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";
import { money } from "@/lib/format";
import { accountTitle, type OpenAccount } from "./account";

export interface Driver { id: string; name: string; isAvailable?: boolean }

export interface SelectionActions {
  /** La primera cuenta recibe los productos; las demás se cierran. Lanza si falla. */
  onMerge?: (target: OpenAccount, sources: OpenAccount[]) => Promise<void>;
  onAssignDriver?: (accounts: OpenAccount[], driverId: string) => Promise<void>;
  /** Vuelve a mandar las comandas a cocina. */
  onSendToKitchen?: (accounts: OpenAccount[]) => Promise<void>;
  drivers?: Driver[];
}

/** Acciones para las cuentas marcadas en la pantalla de inicio. */
export function SelectionBar({ selected, onDone, onMerge, onAssignDriver, onSendToKitchen, drivers = [] }: SelectionActions & {
  selected: OpenAccount[];
  onDone: () => void;
}) {
  const [dialog, setDialog] = useState<"merge" | "driver" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const total = selected.reduce((sum, a) => sum + a.total, 0);
  const [target, ...sources] = selected;

  const run = async (key: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await action();
      onDone();
    } catch {
      // Quien ejecuta la acción muestra el motivo y refresca la lista.
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-bd-strong pt-3">
      <p className="min-w-[130px] flex-1 text-[14px] text-tx-sec" role="status">
        {selected.length === 0
          ? "Toca las cuentas que quieras marcar"
          : <>{selected.length} {selected.length === 1 ? "cuenta" : "cuentas"} · <b className="text-[16px] text-tx-pri">{money(total)}</b></>}
      </p>
      {onSendToKitchen && (
        <TouchButton disabled={!selected.length || busy !== null} onClick={() => void run("kitchen", () => onSendToKitchen(selected))} className="flex items-center gap-2 px-4">
          {busy === "kitchen" ? <Loader2 size={18} className="animate-spin" aria-hidden /> : <ChefHat size={18} aria-hidden />} Reenviar a cocina
        </TouchButton>
      )}
      {onAssignDriver && (
        <TouchButton disabled={!selected.length || busy !== null} onClick={() => setDialog("driver")} className="flex items-center gap-2 px-4">
          <Bike size={18} aria-hidden /> Repartidor
        </TouchButton>
      )}
      {onMerge && (
        <TouchButton tone="primary" disabled={selected.length < 2 || busy !== null} onClick={() => setDialog("merge")} className="flex items-center gap-2 px-4">
          <Merge size={18} aria-hidden /> Juntar
        </TouchButton>
      )}

      {target && onMerge && (
        <BaseModal
          open={dialog === "merge"} onClose={() => setDialog(null)} busy={busy !== null} size="sm"
          title={`Juntar ${selected.length} cuentas`}
          description={`Todo queda en #${target.orderNumber} de ${accountTitle(target)}. ${sources.length === 1 ? "La otra cuenta se cierra" : `Las otras ${sources.length} se cierran`} después de pasar sus productos.`}
          footer={<>
            <TouchButton onClick={() => setDialog(null)} disabled={busy !== null} className="flex-1">Volver</TouchButton>
            <TouchButton tone="primary" disabled={busy !== null} onClick={() => void run("merge", () => onMerge(target, sources))} className="flex flex-[2] items-center justify-center gap-2">
              {busy === "merge" && <Loader2 size={18} className="animate-spin" aria-hidden />} Juntar cuentas
            </TouchButton>
          </>}
        >
          <p className="flex items-baseline justify-between text-[15px] text-tx-sec">
            Nuevo total <b className="text-[22px] text-tx-pri">{money(total)}</b>
          </p>
        </BaseModal>
      )}

      {onAssignDriver && (
        <BaseModal
          open={dialog === "driver"} onClose={() => setDialog(null)} busy={busy !== null}
          title="¿Quién lo lleva?"
          description={`${selected.length === 1 ? "El pedido pasa" : `Los ${selected.length} pedidos pasan`} a En camino y le llega el aviso al repartidor.`}
        >
          {drivers.length === 0 ? (
            <p className="py-4 text-[15px] text-tx-sec">No hay repartidores activos. Se dan de alta en Panel central, Empleados.</p>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {drivers.map((d) => (
                <TouchButton key={d.id} size="lg" disabled={busy !== null} onClick={() => void run(d.id, () => onAssignDriver(selected, d.id))} className="px-3 text-left">
                  <span className="block truncate">{busy === d.id ? "Asignando…" : d.name}</span>
                  {d.isAvailable === false && <span className="block text-[13px] font-normal text-tx-sec">Ocupado</span>}
                </TouchButton>
              ))}
            </div>
          )}
        </BaseModal>
      )}
    </div>
  );
}
