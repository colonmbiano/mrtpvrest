"use client";

/** Elegir mesa. Una ocupada también se puede tocar: el servidor agrega la ronda
 *  a su cuenta abierta en vez de duplicarla. */

import { useEffect, useState } from "react";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";
import api from "@/lib/api";
import { elapsed, money } from "@/lib/format";
import { get, set } from 'idb-keyval';

export interface TableLite {
  id: string;
  name: string;
  capacity?: number | null;
  status?: "AVAILABLE" | "OCCUPIED" | "DIRTY" | string;
  zone?: { id: string; name: string } | null;
  activeOrder?: { total?: number | string | null; createdAt?: string | null } | null;
}

// Caché local de mesas (stale-while-revalidate): se pintan al instante las
// últimas conocidas y se revalida en segundo plano. El estado libre/ocupado
// puede venir un momento desfasado, pero el backend lo autocorrige al cobrar
// (mesa ocupada → une la ronda al ticket existente).
const TABLES_CACHE_KEY = "tpv-tables-cache-lite-v2";

async function readTablesCache(): Promise<TableLite[] | null> {
  if (typeof window === "undefined") return null;
  try {
    const data = await get(TABLES_CACHE_KEY);
    if (!data || !Array.isArray(data)) return null;
    return data as TableLite[];
  } catch {
    return null;
  }
}

async function writeTablesCache(data: TableLite[]): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    await set(TABLES_CACHE_KEY, data);
  } catch {
    /* best-effort */
  }
}

interface TablePickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onPick: (table: TableLite) => void;
  /** Empieza mostrando todas (incluye OCUPADAS). Por defecto true. */
  initialShowOccupied?: boolean;
}

export default function TablePickerModal({
  isOpen,
  onClose,
  onPick,
  initialShowOccupied = true,
}: TablePickerModalProps) {
  const [tables, setTables]   = useState<TableLite[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState("");
  const [now, setNow] = useState(0);
  const [showOccupied, setShowOccupied] = useState(initialShowOccupied);

  async function fetchTables(hasCache: boolean) {
    // Si ya pintamos desde caché, no mostramos spinner: revalidamos callado.
    if (!hasCache) setLoading(true);
    setError("");
    try {
      const { data } = await api.get<TableLite[]>("/api/tables");
      const list = Array.isArray(data) ? data : [];
      setTables(list);
      setNow(Date.now());
      writeTablesCache(list);
    } catch (err) {
      const e = err as { response?: { data?: { error?: string } } };
      // Con caché en pantalla no rompemos la UI por un fallo de revalidación.
      if (!hasCache) setError(e.response?.data?.error || "No pudimos cargar las mesas");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    // Pinta al instante las mesas cacheadas (sin spinner) y revalida detrás.
    readTablesCache().then((cached) => {
      if (cancelled) return;
      if (cached) {
        setTables(cached);
        setNow(Date.now());
        setLoading(false);
      }
      fetchTables(!!cached);
    });
    return () => { cancelled = true; };
  }, [isOpen]);

  const visible = showOccupied ? tables : tables.filter((t) => t.status !== "OCCUPIED");
  const grouped = visible.reduce<Record<string, TableLite[]>>((acc, t) => {
    const key = t.zone?.name || "Sin zona";
    (acc[key] ||= []).push(t);
    return acc;
  }, {});
  // Orden natural por nombre dentro de cada zona: "Mesa 2" antes que "Mesa 10"
  // (el orden lexicográfico ponía Mesa 10/11/12 antes que Mesa 2).
  for (const key of Object.keys(grouped)) {
    grouped[key]!.sort((a, b) =>
      String(a.name).localeCompare(String(b.name), "es-MX", { numeric: true, sensitivity: "base" }),
    );
  }

  const occupiedCount = tables.filter((t) => t.status === "OCCUPIED").length;

  return (
    <BaseModal
      open={isOpen}
      onClose={onClose}
      size="xl"
      title="Elige mesa"
      description={occupiedCount > 0 ? "Si tocas una ocupada, lo nuevo se agrega a su cuenta." : undefined}
    >
      {occupiedCount > 0 && (
        <TouchButton selected={!showOccupied} onClick={() => setShowOccupied((v) => !v)} className="mb-3 px-4">Solo libres</TouchButton>
      )}
      {loading ? (
        <p role="status" className="py-8 text-center text-[15px] text-tx-sec">Cargando mesas…</p>
      ) : error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-[15px]">
          {error}
          <TouchButton onClick={() => fetchTables(false)} className="px-4">Reintentar</TouchButton>
        </div>
      ) : visible.length === 0 ? (
        <p className="py-8 text-center text-[15px] text-tx-sec">
          {tables.length === 0 ? "Todavía no hay mesas. Se crean en Ajustes, Mesas y zonas." : "Todas las mesas están ocupadas."}
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {Object.entries(grouped).map(([zone, list]) => (
            <section key={zone} aria-label={zone}>
              {Object.keys(grouped).length > 1 && <h3 className="mb-1.5 text-[14px] text-tx-sec">{zone}</h3>}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                {list.map((t) => {
                  const occupied = t.status === "OCCUPIED";
                  const state = occupied ? "Ocupada" : t.status === "DIRTY" ? "Por limpiar" : "Libre";
                  return (
                    <TouchButton key={t.id} size="xl" onClick={() => onPick(t)} className={`px-3 text-left ${occupied ? "!border-[var(--warning)] !bg-warning-soft" : ""}`}>
                      <span className="block truncate text-[16px]">{t.name}</span>
                      <span className="block truncate text-[14px] font-normal tabular-nums text-tx-sec">
                        {occupied && t.activeOrder
                          ? `${money(t.activeOrder.total)} · ${elapsed(t.activeOrder.createdAt, now)}`
                          : `${state}${t.capacity ? ` · ${t.capacity} personas` : ""}`}
                      </span>
                    </TouchButton>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </BaseModal>
  );
}
