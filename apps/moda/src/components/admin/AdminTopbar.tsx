"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { Menu, Store } from "lucide-react";
import { btnQuiet, useDrawer } from "./atoms";

/** Título de la pantalla y sus acciones. `actions` va a la izquierda de "Abrir caja". */
export default function AdminTopbar({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  const drawer = useDrawer();
  return (
    <header className="mb-5 flex items-center gap-2.5">
      <button type="button" onClick={drawer.open} aria-label="Abrir menú" className={`${btnQuiet} w-11 !px-0 lg:hidden`}><Menu size={20} /></button>
      <div className="mr-auto min-w-0">
        <h1 className="truncate text-[22px] font-extrabold leading-tight tracking-tight text-[var(--tx-hi)] sm:text-[28px]" style={{ fontFamily: "var(--font-syne)" }}>{title}</h1>
        {/* En celular el subtítulo ocupaba dos renglones antes del contenido. */}
        {subtitle && <p className="mt-0.5 hidden text-[14px] leading-snug text-[var(--tx-mut)] sm:block">{subtitle}</p>}
      </div>
      {actions}
      <Link href="/" aria-label="Abrir caja" className={`${btnQuiet} w-11 !px-0 sm:w-auto sm:!px-4`}><Store size={18} /><span className="hidden sm:inline">Abrir caja</span></Link>
    </header>
  );
}
