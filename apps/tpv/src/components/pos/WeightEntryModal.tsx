import { money } from "@/lib/format";
import React, { useState } from "react";
import { type Product } from "@/store/ticketStore";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";

export function WeightEntryModal({
  product,
  onClose,
  onConfirm,
}: {
  product: Product;
  onClose: () => void;
  onConfirm: (kg: number) => void;
}) {
  const pricePerKg = Number(product.promoPrice || product.price || 0);
  const [value, setValue] = useState("");
  const kg = Number(value);
  const valid = Number.isFinite(kg) && kg > 0;
  const total = valid ? pricePerKg * kg : 0;

  const submit = () => {
    if (valid) onConfirm(kg);
  };

  return (
    <BaseModal
      open
      top
      size="sm"
      onClose={onClose}
      title={product.name}
      description={`${money(pricePerKg)} por kilo`}
      footer={
        <TouchButton tone="primary" size="lg" disabled={!valid} onClick={submit} className="flex-1 text-[17px] tabular-nums">
          {valid ? `Agregar ${money(total)}` : "Escribe el peso"}
        </TouchButton>
      }
    >
      <label className="block text-[14px] text-tx-sec">
        Peso en kilos
        <input
          autoFocus
          type="number"
          inputMode="decimal"
          step="0.001"
          min="0"
          placeholder="1.5"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onWheel={(e) => e.currentTarget.blur()}
          onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
          className="mt-1 h-[60px] w-full rounded-md border border-bd-strong bg-surf-2 px-4 text-[26px] font-bold tabular-nums text-tx-pri outline-none placeholder:text-tx-sec focus:border-[var(--brand)]"
        />
      </label>
      <div className="mt-3 grid grid-cols-3 gap-2">
        {[0.25, 0.5, 0.75, 1, 1.5, 2].map((q) => (
          <TouchButton key={q} selected={kg === q} onClick={() => setValue(String(q))} className="tabular-nums">{q} kg</TouchButton>
        ))}
      </div>
    </BaseModal>
  );
}
