"use client";

import { money } from "@/lib/format";
import React, { useMemo, useState } from "react";
import { Minus, Plus } from "lucide-react";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";

interface SplitItem {
  id: string;
  name: string;
  quantity: number;
  subtotal: number;
  seatNumber?: number | null;
}

export interface SplitSelection {
  id: string;
  quantity: number;
}

interface Props {
  isOpen: boolean;
  orderNumber: string;
  items: SplitItem[];
  onClose: () => void;
  onConfirm: (items: SplitSelection[]) => Promise<void>;
}

export default function SplitOrderModal({
  isOpen,
  orderNumber,
  items,
  onClose,
  onConfirm,
}: Props) {
  const [selected, setSelected] = useState<Record<string, number>>({});
  const [submitting, setSubmitting] = useState(false);

  const selectedCount = useMemo(
    () => items.reduce((sum, item) => sum + (selected[item.id] || 0), 0),
    [items, selected],
  );
  const totalCount = items.reduce((sum, item) => sum + item.quantity, 0);
  const selectedTotal = useMemo(
    () => items.reduce((sum, item) =>
      sum + Math.round((item.subtotal * (selected[item.id] || 0) / item.quantity) * 100) / 100, 0),
    [items, selected],
  );

  const changeQuantity = (item: SplitItem, quantity: number) => {
    setSelected((current) => ({
      ...current,
      [item.id]: Math.max(0, Math.min(item.quantity, quantity)),
    }));
  };

  const invalid = selectedCount === 0 || selectedCount === totalCount;

  const confirmSplit = async () => {
    if (invalid || submitting) return;
    setSubmitting(true);
    try {
      await onConfirm(items.filter((item) => (selected[item.id] ?? 0) > 0).map((item) => ({
        id: item.id,
        quantity: selected[item.id] ?? 0,
      })));
      setSelected({});
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <BaseModal
      open={isOpen}
      busy={submitting}
      onClose={onClose}
      title={`Dividir ticket #${orderNumber}`}
      description="Elige lo que pasa al ticket nuevo."
      footer={
        <>
          <div className="flex min-w-0 flex-1 flex-col justify-center px-2">
            <span className="text-[14px] text-tx-sec">Ticket nuevo · {selectedCount} de {totalCount}</span>
            <span className="text-[20px] font-bold tabular-nums">{money(selectedTotal)}</span>
          </div>
          <TouchButton size="lg" tone="primary" disabled={invalid || submitting} onClick={confirmSplit} className="px-6">
            {submitting ? "Dividiendo…" : "Crear ticket"}
          </TouchButton>
        </>
      }
    >
      <ul className="divide-y divide-bd">
        {items.map((item) => {
          const count = selected[item.id] || 0;
          return (
            <li key={item.id} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="break-words text-[15px] font-semibold leading-snug">{item.quantity} × {item.name}</p>
                <p className="text-[14px] tabular-nums text-tx-sec">
                  {money(item.subtotal)}{item.seatNumber ? ` · Asiento ${item.seatNumber}` : ""}
                </p>
              </div>
              <div role="group" aria-label={`Unidades de ${item.name} para el nuevo ticket`} className="flex shrink-0 items-center gap-2">
                <TouchButton onClick={() => changeQuantity(item, count - 1)} disabled={count === 0 || submitting} aria-label={`Quitar una unidad de ${item.name}`} className="flex w-[48px] items-center justify-center"><Minus size={18} aria-hidden /></TouchButton>
                <span aria-live="polite" className="w-7 text-center text-[17px] font-bold tabular-nums">{count}</span>
                <TouchButton onClick={() => changeQuantity(item, count + 1)} disabled={count === item.quantity || submitting} aria-label={`Agregar una unidad de ${item.name}`} className="flex w-[48px] items-center justify-center"><Plus size={18} aria-hidden /></TouchButton>
              </div>
            </li>
          );
        })}
      </ul>
    </BaseModal>
  );
}
