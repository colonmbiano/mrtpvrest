"use client";
import React from "react";
import { LayoutGrid, List } from "lucide-react";
import { useCatalogPrefs, type CatalogDensity } from "@/store/catalogPrefsStore";
import BaseModal from "@/components/ui/BaseModal";
import { TouchButton } from "@/components/ui/TouchButton";

/** Cómo se ve el catálogo en esta tablet. */
export default function CatalogSettingsSheet({ onClose }: { onClose: () => void }) {
  const { viewMode, density, setViewMode, setDensity } = useCatalogPrefs();
  return (
    <BaseModal open size="sm" onClose={onClose} title="Vista del catálogo">
      <div role="group" aria-label="Al abrir">
        <p className="mb-1.5 text-[14px] text-tx-sec">Al abrir</p>
        <div className="grid grid-cols-2 gap-2">
          <TouchButton size="lg" selected={viewMode === "drilldown"} onClick={() => setViewMode("drilldown")} className="flex items-center justify-center gap-2">
            <LayoutGrid size={18} aria-hidden /> Categorías
          </TouchButton>
          <TouchButton size="lg" selected={viewMode === "flat"} onClick={() => setViewMode("flat")} className="flex items-center justify-center gap-2">
            <List size={18} aria-hidden /> Productos
          </TouchButton>
        </div>
      </div>
      <div role="group" aria-label="Columnas" className="mt-4">
        <p className="mb-1.5 text-[14px] text-tx-sec">Columnas en tablet (en celular siempre son 2)</p>
        <div className="grid grid-cols-3 gap-2">
          {([3, 4, 6] as CatalogDensity[]).map((d) => (
            <TouchButton key={d} size="lg" selected={density === d} onClick={() => setDensity(d)} className="text-[17px] tabular-nums">{d}</TouchButton>
          ))}
        </div>
      </div>
    </BaseModal>
  );
}
