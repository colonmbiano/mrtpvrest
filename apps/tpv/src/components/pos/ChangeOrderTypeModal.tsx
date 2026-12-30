"use client";
import React, { useState } from "react";
import { Armchair, ShoppingBag, Bike } from "lucide-react";
import { toast } from "sonner";
import api from "@/lib/api";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";
import { ORDER_TYPE_SHORT } from "@/lib/orderTypes";

/** Cambia una cuenta abierta entre mesa, llevar y domicilio. El servidor limpia
 *  la mesa o la dirección que ya no aplique. */

export type OrderType = "DINE_IN" | "TAKEOUT" | "DELIVERY";

interface ChangeOrderTypeModalProps {
  isOpen: boolean;
  onClose: () => void;
  orderId: string;
  /** Tipo actual de la orden (valor crudo del backend). */
  currentType: OrderType | string | null;
  /** Dirección actual (si la orden ya era DELIVERY) para precargar el input. */
  currentAddress?: string | null;
  /** Se invoca tras un cambio exitoso para que el padre refresque + cierre. */
  onSuccess: () => void;
}

const TYPES: { id: OrderType; label: string; Icon: typeof Armchair }[] = [
  { id: "DINE_IN", label: ORDER_TYPE_SHORT.DINE_IN, Icon: Armchair },
  { id: "TAKEOUT", label: ORDER_TYPE_SHORT.TAKEOUT, Icon: ShoppingBag },
  { id: "DELIVERY", label: ORDER_TYPE_SHORT.DELIVERY, Icon: Bike },
];

const ChangeOrderTypeModal: React.FC<ChangeOrderTypeModalProps> = ({
  isOpen,
  onClose,
  orderId,
  currentType,
  currentAddress,
  onSuccess,
}) => {
  const normalizedCurrent = (currentType || "").toString().toUpperCase() as OrderType;
  const [target, setTarget] = useState<OrderType>(
    normalizedCurrent === "DINE_IN" ? "TAKEOUT" : (normalizedCurrent as OrderType) || "TAKEOUT"
  );
  const [address, setAddress] = useState(currentAddress ?? "");
  const [saving, setSaving] = useState(false);

  // Sincronización en fase de render (patrón del repo, ver CategoryModal):
  // al (re)abrir con otra orden reseteamos la selección sin set-state-in-effect.
  const [prevSync, setPrevSync] = useState({ isOpen, orderId });
  if (prevSync.isOpen !== isOpen || prevSync.orderId !== orderId) {
    setPrevSync({ isOpen, orderId });
    if (isOpen) {
      setTarget(normalizedCurrent === "DINE_IN" ? "TAKEOUT" : (normalizedCurrent as OrderType) || "TAKEOUT");
      setAddress(currentAddress ?? "");
      setSaving(false);
    }
  }

  const isSame = target === normalizedCurrent;
  const needsAddress = target === "DELIVERY";
  const canSave = !saving && !isSame && (!needsAddress || address.trim().length > 0);

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      await api.patch(`/api/orders/${orderId}/type`, {
        type: target,
        ...(target === "DELIVERY" ? { deliveryAddress: address.trim() } : {}),
      });
      toast.success(`Tipo cambiado a ${TYPES.find((t) => t.id === target)?.label}`);
      onSuccess();
    } catch (err: any) {
      toast.error(
        "No se pudo cambiar el tipo: " +
          (err?.response?.data?.error || err?.message || "error desconocido")
      );
      setSaving(false);
    }
  };

  return (
    <BaseModal
      open={isOpen}
      busy={saving}
      onClose={onClose}
      size="sm"
      title="Cambiar tipo de orden"
      footer={
        <TouchButton size="lg" tone="primary" disabled={!canSave} onClick={handleSave} className="flex-1">
          {saving ? "Guardando…" : isSame ? "Elige otro tipo" : needsAddress && !address.trim() ? "Escribe la dirección" : "Guardar"}
        </TouchButton>
      }
    >
      <div role="group" aria-label="Tipo de orden" className="grid grid-cols-3 gap-2">
        {TYPES.map(({ id, label, Icon }) => (
          <TouchButton key={id} size="xl" selected={target === id} onClick={() => setTarget(id)} className="flex flex-col items-center justify-center gap-1">
            <Icon size={20} aria-hidden />
            {label}
          </TouchButton>
        ))}
      </div>
      {needsAddress && (
        <label className="mt-4 block text-[14px] text-tx-sec">
          Dirección de entrega
          <input
            autoFocus
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="Calle, número, colonia"
            className="mt-1 h-[52px] w-full rounded-md border border-bd-strong bg-surf-2 px-3 text-[16px] text-tx-pri outline-none placeholder:text-tx-sec focus:border-[var(--brand)]"
          />
        </label>
      )}
    </BaseModal>
  );
};

export default ChangeOrderTypeModal;
