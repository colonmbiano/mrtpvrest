"use client";
import React from "react";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";

/** De quién es el platillo y en qué tiempo sale. "Compartido" y "Sin tiempo"
 *  quedan en null: cocina los imprime sin etiqueta. */

export const COURSE_OPTIONS = [
  { value: "ENTRADA", label: "Entrada" },
  { value: "FUERTE",  label: "Fuerte" },
  { value: "POSTRE",  label: "Postre" },
  { value: "BEBIDA",  label: "Bebida" },
] as const;

export type CourseValue = (typeof COURSE_OPTIONS)[number]["value"];

interface SeatCoursePickerProps {
  open: boolean;
  itemName: string;
  seatNumber: number | null;
  course: string | null;
  /** Cuántos comensales tiene la mesa. Cuando no hay info, default 8
   *  (rango razonable que cubre la mayoría de mesas restauranteras). */
  guestsHint?: number | null;
  onClose: () => void;
  onConfirm: (seatNumber: number | null, course: string | null) => void;
}

const DEFAULT_SEAT_COUNT = 8;

export default function SeatCoursePicker({
  open,
  itemName,
  seatNumber,
  course,
  guestsHint,
  onClose,
  onConfirm,
}: SeatCoursePickerProps) {
  const [seat, setSeat] = React.useState<number | null>(seatNumber);
  const [crs, setCrs] = React.useState<string | null>(course);

  // Re-sync cuando se abre con item distinto. Render-phase (ver
  // CategoryModal): equivalente al efecto pero sin set-state-in-effect.
  const [prevSync, setPrevSync] = React.useState({ open, seatNumber, course });
  if (prevSync.open !== open || prevSync.seatNumber !== seatNumber || prevSync.course !== course) {
    setPrevSync({ open, seatNumber, course });
    if (open) {
      setSeat(seatNumber);
      setCrs(course);
    }
  }

  const seatCount = Math.max(
    DEFAULT_SEAT_COUNT,
    typeof guestsHint === "number" && guestsHint > 0 ? guestsHint : DEFAULT_SEAT_COUNT
  );

  const handleConfirm = () => {
    onConfirm(seat, crs);
    onClose();
  };

  return (
    <BaseModal
      open={open}
      onClose={onClose}
      title={itemName}
      footer={<TouchButton size="lg" tone="primary" onClick={handleConfirm} className="flex-1">Aplicar</TouchButton>}
    >
      <div role="group" aria-label="Asiento">
        <p className="mb-1.5 text-[14px] text-tx-sec">Asiento</p>
        <TouchButton selected={seat == null} onClick={() => setSeat(null)} className="mb-2 w-full">Compartido</TouchButton>
        <div className="grid grid-cols-4 gap-2">
          {Array.from({ length: seatCount }, (_, i) => i + 1).map((n) => (
            <TouchButton key={n} selected={seat === n} onClick={() => setSeat(n)} className="text-[17px] tabular-nums">{n}</TouchButton>
          ))}
        </div>
      </div>
      <div role="group" aria-label="Tiempo" className="mt-4">
        <p className="mb-1.5 text-[14px] text-tx-sec">Tiempo</p>
        <TouchButton selected={crs == null} onClick={() => setCrs(null)} className="mb-2 w-full">Sin tiempo</TouchButton>
        <div className="grid grid-cols-4 gap-2">
          {COURSE_OPTIONS.map((opt) => (
            <TouchButton key={opt.value} selected={crs === opt.value} onClick={() => setCrs(opt.value)} className="px-1">{opt.label}</TouchButton>
          ))}
        </div>
      </div>
    </BaseModal>
  );
}
