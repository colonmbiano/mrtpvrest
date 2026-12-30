"use client";
import React, { useMemo, useState } from "react";
import { CheckSquare, Square } from "lucide-react";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";
import {
  printKitchenTickets,
  type PrinterRecord,
  type TicketItem,
  type KitchenTicketConfig,
  type ComboPart,
} from "@/lib/printer-tcp";
import { toast } from "sonner";
import { itemsLabel } from "@/lib/catalog-helpers";

export interface ReprintCandidateItem {
  id: string;
  name: string;
  quantity: number;
  notes?: string | null;
  /** Desglose de combo/promo para la comanda (sub-línea entre paréntesis). */
  kitchenDetail?: string | null;
  /** Partes de combo para explotar por estación al reimprimir. */
  comboParts?: ComboPart[] | null;
  printerGroupIds?: string[];
  modifiers?: { name: string; priceAdd?: number }[];
  seatNumber?: number | null;
}

interface ReprintKitchenModalProps {
  isOpen: boolean;
  onClose: () => void;
  printers: PrinterRecord[];
  orderNumber: string;
  orderType?: string | null;
  tableNumber?: string | null;
  customerName?: string | null;
  items: ReprintCandidateItem[];
  config?: KitchenTicketConfig | null;
}

const ReprintKitchenModal: React.FC<ReprintKitchenModalProps> = ({
  isOpen,
  onClose,
  printers,
  orderNumber,
  orderType,
  tableNumber,
  customerName,
  items,
  config,
}) => {
  // Por defecto todos los items vienen seleccionados — el caso común es
  // "perdí la comanda, vuélvanla a sacar entera". Si el usuario quiere
  // parcial los va deseleccionando.
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(items.map((it) => it.id))
  );
  const [submitting, setSubmitting] = useState(false);

  // Re-sync cuando cambian los items (cambio de orden o nuevo open).
  // Render-phase (ver CategoryModal): equivalente al efecto pero sin
  // set-state-in-effect.
  const [prevItems, setPrevItems] = useState(items);
  if (prevItems !== items) {
    setPrevItems(items);
    setSelected(new Set(items.map((it) => it.id)));
  }

  const allSelected = useMemo(
    () => items.length > 0 && selected.size === items.length,
    [items, selected]
  );

  const toggleAll = () => {
    if (allSelected) {
      setSelected(new Set());
    } else {
      setSelected(new Set(items.map((it) => it.id)));
    }
  };

  const toggleOne = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handlePrint = async () => {
    if (selected.size === 0) {
      toast.error("Elige al menos un producto");
      return;
    }
    setSubmitting(true);
    try {
      const chosen = items.filter((it) => selected.has(it.id));
      const ticketItems: TicketItem[] = chosen.map((it) => ({
        name: it.name,
        quantity: it.quantity,
        price: 0, // cocina no muestra precios
        notes: it.notes || null,
        kitchenDetail: it.kitchenDetail || null,
        comboParts: it.comboParts ?? null,
        modifiers: it.modifiers || [],
        printerGroupIds: it.printerGroupIds || [],
        seatNumber: it.seatNumber ?? null,
      }));

      const isPartial = selected.size < items.length;
      const res = await printKitchenTickets(printers, {
        orderNumber,
        orderType: orderType || null,
        tableNumber: tableNumber || null,
        customerName: customerName || null,
        items: ticketItems,
        isReprint: true,
        isPartial,
        config: config ?? undefined,
      });

      if (res.ok > 0 && res.failed.length === 0) {
        toast.success(
          `Reimpresión ${isPartial ? "parcial" : "total"} en ${res.ok} estación${
            res.ok > 1 ? "es" : ""
          }`
        );
        onClose();
      } else if (res.ok > 0) {
        toast.warning(`Comanda: ${res.ok} ok / ${res.failed.length} fallaron`);
        onClose();
      } else {
        toast.error(
          "No se pudo imprimir: " +
            (res.failed[0]?.error || "no hay impresoras de cocina o barra activas")
        );
      }
    } catch (err: any) {
      toast.error("Error al reimprimir: " + (err?.message || "fallo desconocido"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <BaseModal
      open={isOpen}
      busy={submitting}
      onClose={onClose}
      title={`Reimprimir comanda #${orderNumber}`}
      description="Sale marcada como reimpresión para que cocina no la prepare dos veces."
      footer={
        <TouchButton size="lg" tone="primary" disabled={submitting || selected.size === 0} onClick={handlePrint} className="flex-1">
          {submitting ? "Imprimiendo…" : selected.size === 0 ? "Elige productos" : allSelected ? "Reimprimir completa" : `Reimprimir ${itemsLabel(selected.size)}`}
        </TouchButton>
      }
    >
      {items.length === 0 ? (
        <p className="py-6 text-center text-[15px] text-tx-sec">No hay productos para reimprimir.</p>
      ) : (
        <>
          <TouchButton onClick={toggleAll} className="mb-2 px-4">{allSelected ? "Quitar todos" : "Elegir todos"}</TouchButton>
          <ul className="divide-y divide-bd">
            {items.map((it) => {
              const isOn = selected.has(it.id);
              const detail = [it.modifiers?.map((m) => m.name).join(", "), it.notes].filter(Boolean).join(" · ");
              return (
                <li key={it.id}>
                  <button type="button" role="checkbox" aria-checked={isOn} onClick={() => toggleOne(it.id)} className="flex min-h-[56px] w-full items-center gap-3 py-2 text-left active:bg-surf-hover">
                    {isOn ? <CheckSquare size={22} className="shrink-0" aria-hidden /> : <Square size={22} className="shrink-0 text-tx-sec" aria-hidden />}
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-[15px] font-semibold">{it.quantity} × {it.name}</span>
                      {detail && <span className="block break-words text-[14px] text-tx-sec">{detail}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </BaseModal>
  );
};

export default ReprintKitchenModal;
