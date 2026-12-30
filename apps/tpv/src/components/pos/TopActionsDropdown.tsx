"use client";
import React, { useEffect, useRef, useState } from "react";
import {
  ArrowRightLeft, MoreVertical, Pencil, Printer, Receipt, RefreshCw, Repeat, SlidersHorizontal, SplitSquareHorizontal, Trash2, Wallet,
} from "lucide-react";
import { useModal } from "@/hooks/useModal";

interface Props {
  /** Las acciones de cuenta e impresión solo salen con una cuenta guardada. */
  hasActiveOrder: boolean;
  onRenameOrder: () => void;
  onChangeOrderType: () => void;
  onMoveOrder: () => void;
  onSplitOrder: () => void;
  onDeleteOrder: () => void;
  onReprintKitchen: () => void;
  onReprintReceipt: () => void;
  onOpenDrawer: () => void;
  onSync: () => void;
  onOpenCatalogSettings: () => void;
}

/** Menú ⋮ de la pantalla de venta. */
export default function TopActionsDropdown(props: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useModal(open, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);

  const groups = [
    ...(props.hasActiveOrder ? [
      {
        title: "Esta cuenta",
        items: [
          { label: "Cambiar nombre", icon: Pencil, run: props.onRenameOrder },
          { label: "Cambiar tipo de pedido", icon: Repeat, run: props.onChangeOrderType },
          { label: "Mover a otra mesa", icon: ArrowRightLeft, run: props.onMoveOrder },
          { label: "Dividir en dos cuentas", icon: SplitSquareHorizontal, run: props.onSplitOrder },
          { label: "Cancelar cuenta", icon: Trash2, run: props.onDeleteOrder, danger: true },
        ],
      },
      {
        title: "Imprimir",
        items: [
          { label: "Cuenta del cliente", icon: Receipt, run: props.onReprintReceipt },
          { label: "Comanda de cocina", icon: Printer, run: props.onReprintKitchen },
        ],
      },
    ] : []),
    {
      title: "Caja",
      items: [
        { label: "Abrir cajón", icon: Wallet, run: props.onOpenDrawer },
        { label: "Actualizar catálogo", icon: RefreshCw, run: props.onSync },
        { label: "Vista del catálogo", icon: SlidersHorizontal, run: props.onOpenCatalogSettings },
      ],
    },
  ] as { title: string; items: { label: string; icon: React.ElementType; run: () => void; danger?: boolean }[] }[];

  return (
    <div className="relative z-50" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Más acciones"
        aria-expanded={open}
        className="flex h-[48px] w-[48px] items-center justify-center rounded-md border border-bd-strong bg-surf-2 text-tx-pri active:bg-surf-hover"
      >
        <MoreVertical size={22} aria-hidden />
      </button>

      {open && (
        <div
          className={`absolute right-0 top-full mt-2 max-h-[calc(100dvh-80px)] overflow-y-auto rounded-lg border border-bd-strong bg-surf-1 p-2 text-tx-pri shadow-lg ${
            props.hasActiveOrder ? "w-[264px] sm:w-[520px] sm:columns-2 sm:gap-2" : "w-[264px]"
          }`}
        >
          {groups.map((group) => (
            <div key={group.title} role="group" aria-label={group.title} className="break-inside-avoid pb-1">
              <p className="px-3 pb-1 pt-2 text-[13px] text-tx-sec">{group.title}</p>
              {group.items.map(({ label, icon: Icon, run, danger }) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => { setOpen(false); run(); }}
                  className="flex h-[48px] w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-semibold active:bg-surf-hover"
                >
                  <Icon size={20} className={`shrink-0 ${danger ? "text-danger" : "text-tx-sec"}`} aria-hidden />
                  {label}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
