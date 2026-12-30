"use client";
import React, { useEffect, useRef, useState } from "react";
import { Menu } from "lucide-react";
import UserBadge from "@/components/UserBadge";
import { useModal } from "@/hooks/useModal";

export interface HomeMenuItem {
  label: string;
  icon: React.ElementType;
  onSelect: () => void;
  badge?: number;
}

export function CountBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="flex h-[20px] min-w-[20px] items-center justify-center rounded-full bg-[var(--brand)] px-1 text-[12px] font-bold leading-none text-[var(--brand-fg)]">
      {count > 99 ? "99+" : count}
    </span>
  );
}

/** Menú ☰ de la pantalla de inicio. */
export function HomeMenu({ items }: { items: HomeMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const pending = items.reduce((n, i) => n + (i.badge ?? 0), 0);
  useModal(open, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Menú"
        aria-expanded={open}
        className="relative flex h-[48px] w-[48px] items-center justify-center rounded-md border border-bd-strong bg-surf-1 active:bg-surf-hover"
      >
        <Menu size={22} aria-hidden />
        <span className="absolute -right-1.5 -top-1.5"><CountBadge count={pending} /></span>
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-2 max-h-[calc(100dvh-80px)] w-[260px] overflow-y-auto rounded-lg border border-bd-strong bg-surf-1 p-2 shadow-lg">
          <div className="border-b border-bd px-2 pb-2 sm:hidden"><UserBadge /></div>
          {items.map(({ label, icon: Icon, onSelect, badge = 0 }) => (
            <button
              key={label}
              type="button"
              onClick={() => { setOpen(false); onSelect(); }}
              className="flex h-[48px] w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-semibold active:bg-surf-hover"
            >
              <Icon size={20} className="shrink-0 text-tx-sec" aria-hidden />
              <span className="flex-1">{label}</span>
              {badge > 0 && <><CountBadge count={badge} /><span className="sr-only">pendientes</span></>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
