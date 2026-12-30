"use client";
import React from "react";
import { Banknote, CreditCard, Delete, Landmark } from "lucide-react";
import { TouchButton } from "@/components/ui/TouchButton";

/** Métodos que reciben dinero: los únicos que se pueden repartir. */
export const TENDER_METHODS = [
  { id: "CASH", icon: Banknote, label: "Efectivo" },
  { id: "CARD", icon: CreditCard, label: "Tarjeta" },
  { id: "TRANSFER", icon: Landmark, label: "Transfer" },
] as const;

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "back"];

export function Keypad({ onKey }: { onKey: (key: string) => void }) {
  return (
    <div className="grid max-h-[460px] min-h-[216px] flex-1 grid-cols-3 grid-rows-4 gap-2">
      {KEYS.map((k) => (
        <TouchButton
          key={k}
          size="key"
          onClick={() => onKey(k)}
          aria-label={k === "back" ? "Borrar" : undefined}
          className="flex items-center justify-center tabular-nums"
        >
          {k === "back" ? <Delete size={24} aria-hidden /> : k}
        </TouchButton>
      ))}
    </div>
  );
}

export function ListNotice({ status, loading, failed, onRetry }: {
  status: "loading" | "error" | "ready";
  loading: string;
  failed: string;
  onRetry: () => void;
}) {
  if (status === "ready") return null;
  return (
    <div className="flex items-center gap-3 text-[15px] text-tx-sec" role="status">
      {status === "loading" ? loading : failed}
      {status === "error" && <TouchButton onClick={onRetry} className="px-4">Reintentar</TouchButton>}
    </div>
  );
}
