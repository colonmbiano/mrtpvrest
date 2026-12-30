"use client";
import React from "react";
import { Minus, Plus } from "lucide-react";
import { billSuggestions } from "@/lib/payment-split";
import type { TENDER_METHODS } from "./ui";
import { TouchButton } from "@/components/ui/TouchButton";
import { bill, money } from "@/lib/format";

export interface SplitPerson {
  key: string;
  label: string;
  amount: number;
}

/** Cada persona paga su parte con su propio método. */
export function SplitPanel({
  kind, onKindChange, hasSeats, parts, onPartsChange, people, tenders, methods, onMethod,
}: {
  kind: "EQUAL" | "BY_SEAT";
  onKindChange: (k: "EQUAL" | "BY_SEAT") => void;
  hasSeats: boolean;
  parts: number;
  onPartsChange: (n: number) => void;
  people: SplitPerson[];
  /** Métodos activos en la sucursal. */
  tenders: readonly (typeof TENDER_METHODS)[number][];
  methods: Record<string, string>;
  onMethod: (key: string, method: string) => void;
}) {
  // Efectivo recibido de cada persona: solo ayuda a dar el cambio, no viaja.
  const [received, setReceived] = React.useState<Record<string, number>>({});
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {hasSeats && (
          <>
            <TouchButton selected={kind === "EQUAL"} onClick={() => onKindChange("EQUAL")} className="px-4">Partes iguales</TouchButton>
            <TouchButton selected={kind === "BY_SEAT"} onClick={() => onKindChange("BY_SEAT")} className="px-4">Por asiento</TouchButton>
          </>
        )}
        {kind === "EQUAL" && (
          <div className="flex items-center gap-2">
            <TouchButton onClick={() => onPartsChange(parts - 1)} disabled={parts <= 2} aria-label="Quitar persona" className="flex w-[48px] shrink-0 items-center justify-center"><Minus size={20} aria-hidden /></TouchButton>
            <span className="min-w-[96px] text-center text-[17px] font-semibold tabular-nums" aria-live="polite">{parts} personas</span>
            <TouchButton onClick={() => onPartsChange(parts + 1)} disabled={parts >= 20} aria-label="Agregar persona" className="flex w-[48px] shrink-0 items-center justify-center"><Plus size={20} aria-hidden /></TouchButton>
          </div>
        )}
      </div>

      <ul className="-mr-2 flex min-h-0 flex-1 flex-col divide-y divide-bd overflow-y-auto pr-2">
        {people.map((p) => {
          const got = received[p.key];
          return (
            <li key={p.key} className="flex flex-col gap-2 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-[110px] flex-1">
                  <div className="text-[14px] text-tx-sec">{p.label}</div>
                  <div className="text-[20px] font-bold tabular-nums">{money(p.amount)}</div>
                </div>
                <div className="grid auto-cols-fr grid-flow-col gap-2" role="group" aria-label={`Cómo paga ${p.label}`}>
                  {tenders.map((m) => (
                    <TouchButton key={m.id} selected={methods[p.key] === m.id} onClick={() => onMethod(p.key, m.id)} className="min-w-[84px]">
                      {m.label}
                    </TouchButton>
                  ))}
                </div>
              </div>
              {methods[p.key] === "CASH" && (
                <div className="flex flex-wrap items-center gap-2">
                  {billSuggestions(p.amount, 3).map((b) => (
                    <TouchButton key={b} selected={got === b} onClick={() => setReceived((r) => ({ ...r, [p.key]: b }))} className="px-4 tabular-nums">
                      {bill(b)}
                    </TouchButton>
                  ))}
                  <span className="ml-auto text-[15px] font-semibold tabular-nums" aria-live="polite">
                    {got != null && got >= p.amount ? `Cambio ${money(got - p.amount)}` : "Pago exacto"}
                  </span>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
