"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import api from "@/lib/api";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";
import { reassignOrderTable } from "@/lib/order-repository";

interface DestinationTable {
  id: string;
  name: string;
  status: string;
  zone?: { name: string } | null;
  activeOrder?: { id: string } | null;
}

interface MoveTableModalProps {
  source: { id: string; orderNumber: string; table: { id: string; name: string } };
  onClose: () => void;
  onSuccess: (tableId: string) => void;
}

export default function MoveTableModal({ source, onClose, onSuccess }: MoveTableModalProps) {
  const [tables, setTables] = useState<DestinationTable[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [revision, setRevision] = useState(0);
  const submittingRef = useRef(false);
  const selected = tables.find(table => table.id === selectedId);
  const available = (table: DestinationTable) => table.status === "AVAILABLE" && !table.activeOrder;

  useEffect(() => {
    let cancelled = false;
    async function loadTables() {
      setLoading(true);
      setError("");
      setSelectedId("");
      try {
        const { data } = await api.get<DestinationTable[]>("/api/tables");
        if (!Array.isArray(data)) throw new Error("Respuesta de mesas inválida");
        if (!cancelled) setTables(data.filter(table => table.id !== source.table.id));
      } catch {
        if (!cancelled) setError("No pudimos consultar las mesas. Revisa tu conexión e inténtalo de nuevo.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadTables();
    return () => { cancelled = true; };
  }, [source.table.id, revision]);

  async function confirmMove() {
    if (!selected || !available(selected) || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError("");
    try {
      await reassignOrderTable(source.id, source.table.id, selected.id);
    } catch (err) {
      const failure = err as { response?: { status?: number; data?: { error?: string } }; message?: string };
      setError(failure.response?.data?.error || failure.message || "No se pudo cambiar la cuenta de mesa");
      // Un destino puede haberse ocupado después de abrir el selector.
      if (failure.response?.status === 409) {
        setTables(current => current.map(table => table.id === selected.id ? { ...table, status: "OCCUPIED" } : table));
        setSelectedId("");
      }
      submittingRef.current = false;
      setSubmitting(false);
      return;
    }
    submittingRef.current = false;
    setSubmitting(false);
    toast.success(`Cuenta trasladada de ${source.table.name} a ${selected.name}`);
    onSuccess(selected.id);
  }

  return (
    <BaseModal
      open
      busy={submitting}
      onClose={onClose}
      title="Cambiar mesa"
      description={`${source.table.name} · #${source.orderNumber}. La cuenta conserva sus productos y total.`}
      footer={
        <>
          <TouchButton size="lg" disabled={submitting} onClick={onClose} className="px-5">Cancelar</TouchButton>
          <TouchButton size="lg" tone="primary" disabled={!selected || loading || submitting} onClick={confirmMove} className="flex-1">
            {submitting ? "Cambiando mesa…" : selected ? `Mover a ${selected.name}` : "Selecciona una mesa"}
          </TouchButton>
        </>
      }
    >
      {error && <p role="alert" className="mb-3 rounded-md border border-[var(--danger)] bg-danger-soft px-3 py-2.5 text-[15px]">{error}</p>}
      {loading ? <p role="status" className="py-6 text-center text-[15px] text-tx-sec">Consultando mesas…</p> : (
        <div role="group" aria-label="Mesa destino" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {tables.map(table => (
            <TouchButton key={table.id} size="lg" disabled={!available(table) || submitting}
              selected={selectedId === table.id} onClick={() => setSelectedId(table.id)} className="px-3 text-left">
              <span className="block truncate text-[16px]">{table.name}</span>
              <span className="block truncate text-[13px] font-normal">
                {table.zone?.name ? `${table.zone.name} · ` : ""}
                {available(table) ? "Libre" : table.status === "DIRTY" ? "Sucia" : "Ocupada"}
              </span>
            </TouchButton>
          ))}
        </div>
      )}
      {!loading && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-[15px] text-tx-sec">
          <TouchButton disabled={submitting} onClick={() => setRevision(value => value + 1)} className="px-4">Actualizar mesas</TouchButton>
          {!tables.some(available) && "No hay mesas libres para cambiar la cuenta."}
        </div>
      )}
    </BaseModal>
  );
}
