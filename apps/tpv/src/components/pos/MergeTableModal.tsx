"use client";
import { money } from "@/lib/format";
import { itemsLabel } from "@/lib/catalog-helpers";
import React, { useEffect, useMemo, useState } from "react";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";
import api from "@/lib/api";
import { toast } from "sonner";

interface OpenOrderLite {
  id: string;
  orderNumber: string;
  total: number;
  customerName?: string | null;
  table?: { id: string; name: string } | null;
  tableNumber?: number | null;
  itemsCount?: number;
}

interface MergeTableModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Orden origen (la que se va a vaciar/cerrar). */
  source: OpenOrderLite;
  /** Tras éxito, se invoca con la orden destino actualizada. */
  onSuccess: (mergedTargetId: string) => void;
}

/** Pasa todos los productos de una cuenta a otra; la de origen queda cancelada
 *  con su nota de auditoría. */
export default function MergeTableModal({
  isOpen,
  onClose,
  source,
  onSuccess,
}: MergeTableModalProps) {
  const [openOrders, setOpenOrders] = useState<OpenOrderLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [pickedTargetId, setPickedTargetId] = useState<string | null>(null);

  const ACTIVE = ["PENDING", "CONFIRMED", "PREPARING", "READY", "OPEN"];

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const { data } = await api.get("/api/orders/admin?scope=active");
        const list = (Array.isArray(data) ? data : [])
          .filter((o: any) => ACTIVE.includes(o.status) && o.id !== source.id)
          .map((o: any) => ({
            id: o.id as string,
            orderNumber: o.orderNumber || `#${String(o.id).slice(-6).toUpperCase()}`,
            total: Number(o.total ?? 0),
            customerName: o.customerName ?? o.user?.name ?? null,
            table: o.table ?? null,
            tableNumber: o.tableNumber ?? null,
            itemsCount: Array.isArray(o.items) ? o.items.length : 0,
          }));
        if (!cancelled) setOpenOrders(list);
      } catch {
        if (!cancelled) setOpenOrders([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [isOpen, source.id]);

  const target = useMemo(
    () => openOrders.find((o) => o.id === pickedTargetId) ?? null,
    [openOrders, pickedTargetId],
  );

  async function execute() {
    if (!pickedTargetId) return;
    setSubmitting(true);
    try {
      await api.post(`/api/orders/${source.id}/merge/${pickedTargetId}`);
      toast.success(`Cuentas juntas en ${target?.orderNumber}`);
      onSuccess(pickedTargetId);
      onClose();
    } catch (err: any) {
      toast.error(err?.response?.data?.error || err?.message || "No se pudieron juntar las cuentas");
    } finally {
      setSubmitting(false);
    }
  }

  const tableLabel = (o: OpenOrderLite) => o.table?.name || (o.tableNumber != null ? `Mesa ${o.tableNumber}` : "Sin mesa");
  const sourceLabel = source.table?.name || (source.tableNumber != null ? `Mesa ${source.tableNumber}` : source.orderNumber);

  return (
    <BaseModal
      open={isOpen}
      busy={submitting}
      onClose={onClose}
      title="Juntar con otra cuenta"
      description={`Todo lo de ${sourceLabel} pasa a la cuenta que elijas y esta se cierra.`}
      footer={
        <TouchButton size="lg" tone="primary" disabled={!target || submitting} onClick={execute} className="flex-1">
          {submitting ? "Juntando…" : target ? `Pasar todo a ${tableLabel(target)} · #${target.orderNumber}` : "Elige una cuenta"}
        </TouchButton>
      }
    >
      {loading ? (
        <p role="status" className="py-6 text-center text-[15px] text-tx-sec">Cargando cuentas…</p>
      ) : openOrders.length === 0 ? (
        <p className="py-6 text-center text-[15px] text-tx-sec">No hay otras cuentas abiertas.</p>
      ) : (
        <div role="group" aria-label="Cuenta destino" className="flex flex-col gap-2">
          {openOrders.map((o) => (
            <TouchButton key={o.id} size="lg" selected={pickedTargetId === o.id} onClick={() => setPickedTargetId(o.id)} className="flex items-center gap-3 px-4 text-left">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[16px]">{tableLabel(o)} · #{o.orderNumber}</span>
                <span className="block truncate text-[14px] font-normal">{o.customerName || "Público general"} · {itemsLabel(o.itemsCount ?? 0)}</span>
              </span>
              <span className="text-[17px] font-bold tabular-nums">{money(o.total)}</span>
            </TouchButton>
          ))}
        </div>
      )}
    </BaseModal>
  );
}
