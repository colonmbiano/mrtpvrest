"use client";
import { roleLabel } from "@/lib/roles";
import React, { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuthStore } from "@/store/authStore";
import { useHydrated } from "@/hooks/useClientValue";
import Link from "next/link";
import { ArrowLeft, LayoutGrid, LogOut } from "lucide-react";
import { ADMIN_SECTIONS } from "@/lib/admin-sections";
import { useModal } from "@/hooks/useModal";
import { useFinanceEnabled } from "@/hooks/useFinanceEnabled";

const ADMIN_ROLES = ["OWNER", "ADMIN", "MANAGER"] as const;

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const employee = useAuthStore(s => s.employee);
  const isAuthenticated = useAuthStore(s => s.isAuthenticated);
  const hydrateFromStorage = useAuthStore(s => s.hydrateFromStorage);
  const logout = useAuthStore(s => s.logout);
  const hydrated = useHydrated();
  const pathname = (usePathname() || "").replace(/\/$/, "");
  const [avatarOpen, setAvatarOpen] = useState(false);
  useModal(avatarOpen, () => setAvatarOpen(false));
  const financeEnabled = useFinanceEnabled();

  // Esperar a que Zustand hidrate desde storage antes de validar el rol.
  // Sin este gate el employee queda null en el primer render, el guard
  // dispara router.replace('/') y se forma un loop con / → /hub → /pos/order-type.
  useEffect(() => {
    if (!isAuthenticated) hydrateFromStorage();
  }, [isAuthenticated, hydrateFromStorage]);

  useEffect(() => {
    if (!hydrated) return;
    if (!employee) return; // todavía sin employee tras hidratar — esperar
    if (!ADMIN_ROLES.includes(employee.role as typeof ADMIN_ROLES[number])) {
      router.replace("/");
    }
  }, [hydrated, employee, router]);

  // Loader mientras hidrata o mientras llega el employee.
  if (!hydrated || !employee) {
    return (
      <div className="h-[100dvh] w-full flex flex-col items-center justify-center bg-[var(--bg)] text-white">
        <div className="w-12 h-12 border-4 border-[var(--brand-soft)] border-t-[var(--brand)] rounded-full animate-spin mb-4" />
        <span className="text-[15px] text-tx-sec">Cargando…</span>
      </div>
    );
  }

  // Rol no autorizado tras hidratar — el effect ya lanzó replace; mostrar loader.
  if (!ADMIN_ROLES.includes(employee.role as typeof ADMIN_ROLES[number])) {
    return (
      <div className="h-[100dvh] w-full flex flex-col items-center justify-center bg-[var(--bg)] text-white">
        <div className="w-12 h-12 border-4 border-[var(--brand-soft)] border-t-[var(--brand)] rounded-full animate-spin mb-4" />
        <span className="text-[15px] text-tx-sec">Cargando…</span>
      </div>
    );
  }

  const navItems = [
    { href: "/admin", short: "Inicio", icon: LayoutGrid },
    ...ADMIN_SECTIONS.filter((section) => !section.finance || financeEnabled),
  ];

  return (
    <div
      className="flex h-[100dvh] w-full select-none font-sans"
      style={{ background: "var(--bg)" }}
    >
      {/* Menú lateral. En celular no cabe: ahí se navega desde la portada. */}
      <aside className="relative z-30 hidden w-[92px] shrink-0 flex-col border-r border-bd bg-surf-1 md:flex">
        <Link href="/" prefetch={false} className="flex h-[60px] shrink-0 flex-col items-center justify-center gap-1 border-b border-bd text-[13px] font-semibold text-tx-pri active:bg-surf-hover">
          <ArrowLeft size={20} aria-hidden />
          Caja
        </Link>
        <nav aria-label="Ajustes" className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-1.5">
          {navItems.map(({ href, short, icon: Icon }) => {
            const active = pathname === href;
            return (
              <Link
                key={href}
                href={href}
                prefetch={false}
                aria-current={active ? "page" : undefined}
                className={`flex h-[54px] shrink-0 flex-col items-center justify-center gap-1 rounded-md text-[13px] font-semibold ${active ? "bg-tx-pri text-surf-0" : "text-tx-sec active:bg-surf-hover"}`}
              >
                <Icon size={20} aria-hidden />
                {short}
              </Link>
            );
          })}
        </nav>
        <div className="relative shrink-0 border-t border-bd p-1.5">
          <button
            type="button"
            onClick={() => setAvatarOpen((v) => !v)}
            aria-label={`Sesión de ${employee.name}`}
            aria-expanded={avatarOpen}
            className="flex h-[48px] w-full items-center justify-center rounded-md border border-bd-strong bg-surf-2 text-[16px] font-bold text-tx-pri active:bg-surf-hover"
          >
            {employee.name.charAt(0).toUpperCase()}
          </button>
          {avatarOpen && (
            <>
              <button type="button" aria-label="Cerrar menú de sesión" onClick={() => setAvatarOpen(false)} className="fixed inset-0 z-40 cursor-default bg-transparent" />
              <div className="absolute bottom-1.5 left-full z-50 ml-2 w-[240px] rounded-lg border border-bd-strong bg-surf-1 p-3 text-tx-pri shadow-lg">
                <p className="truncate text-[16px] font-semibold">{employee.name}</p>
                <p className="mb-3 text-[14px] text-tx-sec">{roleLabel(employee.role)}</p>
                <button
                  type="button"
                  onClick={() => {
                    setAvatarOpen(false);
                    logout();
                    router.replace("/locked");
                  }}
                  className="flex h-[48px] w-full items-center justify-center gap-2 rounded-md border border-bd-strong bg-surf-2 text-[15px] font-semibold active:bg-surf-hover"
                >
                  <LogOut size={18} aria-hidden />
                  Cerrar sesión
                </button>
              </div>
            </>
          )}
        </div>
      </aside>

      {/* MAIN CONTENT - DISEÑO OPERATIVO */}
      <main className="flex-1 overflow-y-auto relative">
        <div className="relative z-10 min-h-full">
           {children}
        </div>
      </main>
    </div>
  );
}
