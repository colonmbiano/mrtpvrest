"use client";

/** Cuántas personas hay en la mesa: abre los asientos del ticket para poder
 *  asignar cada platillo y dividir la cuenta por persona. */

import { useState } from "react";
import { Minus, Plus } from "lucide-react";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";

interface GuestCountModalProps {
  isOpen: boolean;
  /** Capacidad nominal de la mesa, usada como default y máximo razonable. */
  tableCapacity?: number | null;
  /** Nombre de la mesa para feedback visual ("Mesa 3", etc.). */
  tableName?: string | null;
  onClose: () => void;
  onConfirm: (guests: number) => void;
}

const MIN_GUESTS = 1;
const HARD_MAX   = 50;

export default function GuestCountModal({
  isOpen,
  tableCapacity,
  tableName,
  onClose,
  onConfirm,
}: GuestCountModalProps) {
  const defaultGuests = Math.max(MIN_GUESTS, Math.min(HARD_MAX, tableCapacity || 4));
  // Mostramos la cuadrícula hasta capacidad+2 para dar holgura sin
  // saturar la pantalla; nunca más de HARD_MAX.
  const gridMax = Math.max(8, Math.min(HARD_MAX, defaultGuests + 2));

  const [guests, setGuests] = useState(defaultGuests);

  // Render-phase sync (ver CategoryModal): equivalente al efecto de reset
  // pero sin set-state-in-effect.
  const [prevSync, setPrevSync] = useState({ isOpen, defaultGuests });
  if (prevSync.isOpen !== isOpen || prevSync.defaultGuests !== defaultGuests) {
    setPrevSync({ isOpen, defaultGuests });
    if (isOpen) setGuests(defaultGuests);
  }

  return (
    <BaseModal
      open={isOpen}
      onClose={onClose}
      title="¿Cuántas personas?"
      description={tableName || undefined}
      footer={<TouchButton tone="primary" size="lg" onClick={() => onConfirm(guests)} className="flex-1 text-[17px]">Empezar orden</TouchButton>}
    >
      <div className="grid grid-cols-5 gap-2 sm:grid-cols-6">
        {Array.from({ length: gridMax }, (_, i) => i + 1).map((n) => (
          <TouchButton key={n} selected={n === guests} onClick={() => setGuests(n)} className="text-[17px] tabular-nums">{n}</TouchButton>
        ))}
      </div>
      <div className="mt-4 flex items-center justify-center gap-3">
        <TouchButton aria-label="Quitar una persona" disabled={guests <= MIN_GUESTS} onClick={() => setGuests((g) => Math.max(MIN_GUESTS, g - 1))} className="flex w-[56px] items-center justify-center"><Minus size={20} aria-hidden /></TouchButton>
        <span aria-live="polite" className="min-w-[120px] text-center text-[17px] font-semibold tabular-nums">{guests} {guests === 1 ? "persona" : "personas"}</span>
        <TouchButton aria-label="Agregar una persona" disabled={guests >= HARD_MAX} onClick={() => setGuests((g) => Math.min(HARD_MAX, g + 1))} className="flex w-[56px] items-center justify-center"><Plus size={20} aria-hidden /></TouchButton>
      </div>
    </BaseModal>
  );
}
