"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutDashboard, Tag, Tags, TrendingUp, Download, Settings, LogOut, ChevronDown, Building2, Users, type LucideIcon } from "lucide-react";
import api from "@/lib/admin-api";
import { ADMIN_KEYS, getAdminUser, adminLogout } from "@/lib/admin-auth";
import { Mark } from "@/pos/shell";
import { Avatar } from "@/pos/ui";

type NavItem = { href: string; label: string; icon: LucideIcon };
const NAV: NavItem[] = [
  { href: "/admin", label: "Resumen", icon: LayoutDashboard },
  { href: "/admin/catalogo", label: "Catálogo", icon: Tag },
  { href: "/admin/listas", label: "Listas de precio", icon: Tags },
  { href: "/admin/ventas", label: "Ventas", icon: TrendingUp },
  { href: "/admin/clientes", label: "Clientes", icon: Users },
  { href: "/admin/descargas", label: "Descargar caja", icon: Download },
  { href: "/admin/configuracion", label: "Configuración", icon: Settings },
];

interface Loc { id: string; name: string }

export default function AdminSidebar({ onNavigate }: { onNavigate?: () => void }) {
  // El sitio usa diagonal final: "/admin/" nunca era igual a "/admin".
  const path = usePathname().replace(/\/$/, "");
  const [locations, setLocations] = useState<Loc[]>([]);
  const [activeLocationId, setActiveLocationId] = useState("");
  const user = getAdminUser();

  useEffect(() => {
    setActiveLocationId(localStorage.getItem(ADMIN_KEYS.locationId) || "");
    (async () => {
      try {
        const { data } = await api.get<Loc[]>("/api/admin/locations");
        const list = Array.isArray(data) ? data : [];
        setLocations(list);
        const saved = localStorage.getItem(ADMIN_KEYS.locationId);
        if ((!saved || !list.some((l) => l.id === saved)) && list[0]?.id) {
          localStorage.setItem(ADMIN_KEYS.locationId, list[0].id);
          localStorage.setItem(ADMIN_KEYS.locationName, list[0].name || "");
          setActiveLocationId(list[0].id);
        }
      } catch {
        setLocations([]);
      }
    })();
  }, []);

  function changeLocation(id: string) {
    const loc = locations.find((l) => l.id === id);
    localStorage.setItem(ADMIN_KEYS.locationId, id);
    if (loc) localStorage.setItem(ADMIN_KEYS.locationName, loc.name || "");
    setActiveLocationId(id);
    window.dispatchEvent(new Event("locationChanged"));
    window.location.reload();
  }

  return (
    <aside className="flex h-full w-[264px] flex-col" style={{ background: "var(--sidebar)", color: "#f1f5f9", borderRight: "1px solid var(--sidebar-bd)" }}>
      <div className="flex items-center gap-3 px-5 pb-4 pt-5">
        <Mark size={42} />
        <span className="font-display text-[19px] font-extrabold leading-5 text-white">MRTPV<span className="block text-[13px] font-semibold text-[#fdba74]">Retail</span></span>
      </div>

      <div className="px-4 pb-1 pt-2">
        <label htmlFor="sucursal" className="mb-1.5 block text-[13px] font-medium text-[#aab7cb]">Sucursal</label>
        <div className="relative">
          <Building2 size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#94a3b8]" />
          <select id="sucursal" value={activeLocationId} onChange={(e) => changeLocation(e.target.value)} className="w-full cursor-pointer appearance-none h-11 rounded-xl pl-9 pr-8 text-[14px] font-semibold text-[#f1f5f9] outline-none" style={{ background: "var(--sidebar-soft)", border: "1px solid var(--sidebar-bd)" }}>
            {locations.length === 0 && <option>Principal</option>}
            {locations.map((loc) => <option key={loc.id} value={loc.id} style={{ color: "#0f172a" }}>{loc.name}</option>)}
          </select>
          <ChevronDown size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[#94a3b8]" />
        </div>
      </div>

      <nav aria-label="Secciones" className="flex-1 space-y-1 overflow-y-auto p-3">
        {NAV.map(({ href, label, icon: Icon }) => {
          const active = href === "/admin" ? path === "/admin" : path.startsWith(href);
          return (
            <Link key={href} href={href} onClick={onNavigate} aria-current={active ? "page" : undefined}
              className={"flex h-12 items-center gap-3 rounded-xl px-3.5 text-[14px] transition duration-100 active:scale-[.98] " + (active ? "bg-[var(--brand-primary)] font-semibold text-white" : "font-medium text-[#aab7cb] hover:bg-white/10 hover:text-white")}>
              <Icon size={20} strokeWidth={2} />
              <span>{label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="flex items-center gap-2.5 p-3" style={{ borderTop: "1px solid var(--sidebar-bd)" }}>
        <Avatar name={user?.name || "Administrador"} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-semibold text-white">{user?.name || "Administrador"}</span>
          <span className="block truncate text-[12px] text-[#aab7cb]">{user?.email || ""}</span>
        </span>
        <button type="button" onClick={adminLogout} aria-label="Cerrar sesión" title="Cerrar sesión" className="grid h-11 w-11 shrink-0 place-items-center rounded-xl text-[#aab7cb] transition hover:bg-white/10 hover:text-white active:scale-95"><LogOut size={19} /></button>
      </div>
    </aside>
  );
}
