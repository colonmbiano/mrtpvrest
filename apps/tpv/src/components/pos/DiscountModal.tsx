"use client";
import { money } from "@/lib/format";
import React, { useState, useEffect } from "react";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";
import ManagerOverrideModal from "@/components/ManagerOverrideModal";

interface DiscountModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Subtotal del ticket (antes de descuento) — se usa para preview de %. */
  subtotal: number;
  /** Si el rol actual ya tiene `apply_discount`, no requerimos PIN. */
  requiresOverride: boolean;
  /** Aplica al ticket. type: percent → value es %; fixed → value es $. */
  onApply: (type: "percent" | "fixed", value: number, reason: string) => void;
  /** Prellenado editable: tipo/valor del descuento actual del pedido. */
  initialType?: "percent" | "fixed";
  initialValue?: number;
  /** Etiqueta del botón primario (default "Aplicar descuento"). */
  primaryLabel?: string;
  /** Acción secundaria opcional (ej. "Imprimir sin cambios"). */
  secondaryLabel?: string;
  onSecondary?: () => void;
}

/** Descuento por porcentaje o monto, siempre con motivo. Quien no tiene el
 *  permiso necesita el PIN de un supervisor. */
export default function DiscountModal({
  isOpen,
  onClose,
  subtotal,
  requiresOverride,
  onApply,
  initialType,
  initialValue,
  primaryLabel,
  secondaryLabel,
  onSecondary,
}: DiscountModalProps) {
  const [type, setType] = useState<"percent" | "fixed">(initialType ?? "percent");
  const [valueStr, setValueStr] = useState(
    initialValue && initialValue > 0 ? String(initialValue) : ""
  );
  const [showOverride, setShowOverride] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");

  // Al abrir, prellenar con el descuento vigente del pedido (editable).
  // Diferido a microtask (ver impresoras): evita set-state-in-effect.
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setType(initialType ?? "percent");
      setValueStr(initialValue && initialValue > 0 ? String(initialValue) : "");
      setError("");
      setReason("");
    });
    return () => { cancelled = true; };
  }, [isOpen, initialType, initialValue]);

  const value = parseFloat(valueStr);
  // value >= 0: permitir 0 para QUITAR un descuento existente (editable).
  const valid = Number.isFinite(value) && value >= 0 &&
    (type === "percent" ? value <= 100 : value <= subtotal);

  const previewAmount = !valid ? 0 :
    type === "percent" ? subtotal * (value / 100) : value;
  const previewTotal = Math.max(0, subtotal - previewAmount);

  function reset() {
    setType("percent");
    setValueStr("");
    setError("");
  }

  function handlePrimary() {
    if (!valid) {
      setError(type === "percent"
        ? "Ingresa un porcentaje entre 0 y 100"
        : "Ingresa un monto entre 0 y el subtotal");
      return;
    }
    if (reason.trim().length < 5) { setError("Escribe el motivo del descuento (mínimo 5 caracteres)"); return; }
    if (requiresOverride) {
      setShowOverride(true);
      return;
    }
    onApply(type, value, reason.trim());
    reset();
    onClose();
  }

  const reasonOk = reason.trim().length >= 5;
  return (
    <>
      <BaseModal
        open={isOpen}
        onClose={onClose}
        top
        size="sm"
        title="Descuento"
        description={`Subtotal ${money(subtotal)}`}
        footer={
          <div className="flex flex-1 flex-col gap-2">
            <TouchButton size="lg" tone="primary" disabled={!valid || !reasonOk} onClick={handlePrimary}>
              {!valid ? "Escribe el descuento" : !reasonOk ? "Escribe el motivo" : requiresOverride ? "Pedir PIN de supervisor" : (primaryLabel ?? "Aplicar descuento")}
            </TouchButton>
            {secondaryLabel && onSecondary && (
              <TouchButton onClick={() => { onSecondary(); onClose(); }}>{secondaryLabel}</TouchButton>
            )}
          </div>
        }
      >
        <div role="group" aria-label="Tipo de descuento" className="grid grid-cols-2 gap-2">
          <TouchButton selected={type === "percent"} onClick={() => setType("percent")}>Porcentaje</TouchButton>
          <TouchButton selected={type === "fixed"} onClick={() => setType("fixed")}>Monto en pesos</TouchButton>
        </div>
        {type === "percent" && (
          <div role="group" aria-label="Porcentajes comunes" className="mt-2 grid grid-cols-4 gap-2">
            {[5, 10, 15, 20].map((pct) => (
              <TouchButton key={pct} selected={value === pct} onClick={() => { setValueStr(String(pct)); setError(""); }} className="tabular-nums">{pct}%</TouchButton>
            ))}
          </div>
        )}
        <label className="mt-3 block text-[14px] text-tx-sec">
          {type === "percent" ? "Porcentaje" : "Pesos"}
          <input
            type="number"
            inputMode="decimal"
            min={0}
            step={type === "percent" ? 1 : 0.01}
            value={valueStr}
            onChange={(e) => { setValueStr(e.target.value); setError(""); }}
            placeholder={type === "percent" ? "10" : "50.00"}
            className="mt-1 h-[52px] w-full rounded-md border border-bd-strong bg-surf-2 px-4 text-[22px] font-bold tabular-nums text-tx-pri outline-none placeholder:text-tx-sec focus:border-[var(--brand)]"
          />
        </label>
        {error && <p role="alert" className="mt-2 text-[14px] text-tx-pri">{error}</p>}
        <label className="mt-3 block text-[14px] text-tx-sec">
          Motivo del descuento
          <input
            aria-label="Motivo del descuento"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Mínimo 5 letras"
            className="mt-1 h-[48px] w-full rounded-md border border-bd-strong bg-surf-2 px-3 text-[16px] text-tx-pri outline-none placeholder:text-tx-sec focus:border-[var(--brand)]"
          />
        </label>
        <div className="mt-3 flex items-baseline justify-between text-[15px]">
          <span className="tabular-nums text-tx-sec">−{money(previewAmount)}</span>
          <span>Queda en <b className="text-[20px] tabular-nums">{money(previewTotal)}</b></span>
        </div>
      </BaseModal>

      <ManagerOverrideModal
        isOpen={showOverride}
        onClose={() => setShowOverride(false)}
        permission="apply_discount"
        onSuccess={() => {
          onApply(type, value, reason.trim());
          reset();
          setShowOverride(false);
          onClose();
        }}
      />
    </>
  );
}
