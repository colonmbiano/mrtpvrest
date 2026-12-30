"use client";
import React from "react";
import { Star, EyeOff, Eye } from "lucide-react";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";
import type { Product } from "@/store/ticketStore";

interface ItemOptionsSheetProps {
  product: Product;
  onClose: () => void;
  onToggleAvailable: (next: boolean) => void | Promise<void>;
  onToggleFavorite: (next: boolean) => void | Promise<void>;
}

/** Lo que el cajero cambia de un producto dejándolo presionado en el catálogo:
 *  marcarlo agotado o ponerlo entre los favoritos. */
export default function ItemOptionsSheet({
  product,
  onClose,
  onToggleAvailable,
  onToggleFavorite,
}: ItemOptionsSheetProps) {
  const available = product.isAvailable !== false;
  const favorite = !!product.isFavorite;

  const run = async (action: () => void | Promise<void>) => { await action(); onClose(); };
  return (
    <BaseModal open size="sm" onClose={onClose} title={product.name}>
      <div className="flex flex-col gap-2">
        <TouchButton size="lg" onClick={() => run(() => onToggleAvailable(!available))} className="flex items-center gap-3 px-4">
          {available ? <EyeOff size={20} aria-hidden /> : <Eye size={20} aria-hidden />}
          {available ? "Marcar agotado" : "Marcar disponible"}
        </TouchButton>
        <TouchButton size="lg" onClick={() => run(() => onToggleFavorite(!favorite))} className="flex items-center gap-3 px-4">
          <Star size={20} fill={favorite ? "currentColor" : "none"} aria-hidden />
          {favorite ? "Quitar de favoritos" : "Agregar a favoritos"}
        </TouchButton>
      </div>
    </BaseModal>
  );
}
