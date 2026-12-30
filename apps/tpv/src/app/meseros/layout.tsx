"use client";
import React, { useEffect, useState } from "react";
import { Map, List, ShoppingBag, LogOut, Lock } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";
import api from "@/lib/api";
import { useTPVAuth } from "@/hooks/useTPVAuth";
import { useTicketStore } from "@/store/ticketStore";

export default function WaiterLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { currentEmployee, isLocked, logout } = useTPVAuth();

  // Turno laboral (EmployeeShift). Clock-in automático al entrar: el mesero
  // metió su PIN en el lock screen, no tiene que "iniciar turno" aparte.
  const [shiftStartAt, setShiftStartAt] = useState<string | null>(null);
  const [confirmEndShift, setConfirmEndShift] = useState(false);
  const [endingShift, setEndingShift] = useState(false);

  useEffect(() => {
    if (!currentEmployee || isLocked) return;
    let cancelled = false;
    (async () => {
      try {
        const { data } = await api.get("/api/employees/me/shift");
        if (cancelled) return;
        if (data?.startAt) {
          setShiftStartAt(data.startAt);
        } else {
          const started = await api.post("/api/employees/me/shift/start");
          if (!cancelled) setShiftStartAt(started.data?.startAt ?? new Date().toISOString());
        }
      } catch {
        // Sin red o sesión de User (no Employee): la pantalla sigue usable,
        // solo no se registra el clock-in.
      }
    })();
    return () => { cancelled = true; };
  }, [currentEmployee?.id, isLocked]); // eslint-disable-line react-hooks/exhaustive-deps

  // 🔒 Bloquear: limpia la sesión y regresa al lock screen. NO toca el
  // turno — al volver a meter el PIN el mesero sigue "trabajando".
  const handleLock = () => {
    logout();
    router.replace("/locked");
  };

  // Terminar turno: cierra el EmployeeShift y luego bloquea la terminal.
  const handleEndShift = async () => {
    if (endingShift) return;
    setEndingShift(true);
    try {
      await api.post("/api/employees/me/shift/end");
      toast.success("Turno cerrado");
    } catch {
      toast.error("No se pudo cerrar el turno (se cerrará la sesión igual)");
    } finally {
      setEndingShift(false);
      setConfirmEndShift(false);
      handleLock();
    }
  };

  const handleTakeout = () => {
    useTicketStore.getState().updateTicket({ type: "TAKEOUT" });
    router.push("/pos/menu");
  };

  useEffect(() => {
    if (currentEmployee && !isLocked) {
      const allowedRoles = ["WAITER", "OWNER", "ADMIN", "MANAGER"];
      if (!allowedRoles.includes(currentEmployee.role)) {
        console.warn(
          `[SECURITY] Acceso denegado a /(waiter): rol ${currentEmployee.role} no autorizado`
        );
        router.replace("/");
      }
    }
  }, [currentEmployee, isLocked, router]);

  const tabs = [
    { id: "salon",     icon: Map,  label: "Salón",     href: "/meseros" },
    { id: "mis-mesas", icon: List, label: "Mis mesas", href: "/meseros/mis-mesas" },
  ];

  return (
    <div
      className="relative flex flex-col h-[100dvh] w-full bg-[var(--bg)] text-white overflow-hidden"
    >
      {/* HEADER */}
      <header className="relative z-10 h-16 px-5 bg-white/5 backdrop-blur-md border-b border-white/10 flex items-center justify-between shrink-0">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surf-3 text-[13px] font-semibold text-tx-pri">
            {currentEmployee?.name?.substring(0, 1).toUpperCase() || "M"}
          </div>
          <div className="min-w-0 leading-tight">
            <p className="truncate text-[15px] font-semibold text-tx-pri">{currentEmployee?.name || "Mesero"}</p>
            {shiftStartAt && (
              <p className="truncate text-[12px] text-tx-sec">
                Turno desde{" "}
                {new Date(shiftStartAt).toLocaleTimeString("es-MX", { timeZone: "America/Mexico_City", hour: "2-digit", minute: "2-digit" })}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={handleLock}
            aria-label="Bloquear terminal"
            title="Bloquear (conserva tu turno)"
            className="w-11 h-11 min-h-[44px] rounded-full bg-white/5 border border-white/10 backdrop-blur-md flex items-center justify-center text-white/60 active:scale-95 transition-all hover:text-[var(--brand)] hover:border-[var(--brand)]"
          >
            <Lock size={16} strokeWidth={2.5} />
          </button>
          <button
            type="button"
            onClick={() => setConfirmEndShift(true)}
            aria-label="Terminar turno"
            title="Terminar turno"
            className="w-11 h-11 min-h-[44px] rounded-full bg-white/5 border border-white/10 backdrop-blur-md flex items-center justify-center text-white/60 active:scale-95 transition-all hover:text-danger hover:border-danger"
          >
            <LogOut size={16} strokeWidth={2.5} />
          </button>
        </div>
      </header>

      {/* CONFIRMACIÓN — terminar turno */}
      {confirmEndShift && (
        <div
          className="absolute inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-6"
          onClick={() => setConfirmEndShift(false)}
        >
          <div
            className="w-full max-w-sm bg-[var(--bg)] border border-white/10 rounded-3xl p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 className="text-[16px] font-black">¿Terminar turno?</h3>
              <p className="text-[13px] font-bold text-tx-sec">
                Tu turno quedará cerrado y la terminal se bloqueará. Si solo
                vas a descansar, usa Bloquear: el turno sigue corriendo.
              </p>
            </div>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setConfirmEndShift(false)}
                className="flex-1 h-12 min-h-[48px] rounded-2xl bg-white/5 border border-white/10 text-[12px] font-semibold text-white/70 active:scale-95 transition-transform"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleEndShift}
                disabled={endingShift}
                className="flex-1 h-12 min-h-[48px] rounded-2xl bg-red-500/90 text-white text-[12px] font-black active:scale-95 transition-transform disabled:opacity-50"
              >
                {endingShift ? "Cerrando…" : "Terminar turno"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CONTENT */}
      <main className="relative z-10 flex-1 overflow-hidden">
        {children}
      </main>

      {/* BOTTOM NAV */}
      <nav className="relative z-10 h-[72px] bg-white/5 backdrop-blur-md border-t border-white/10 flex items-stretch p-1.5 shrink-0">
        {tabs.map((tab) => {
          const isActive = pathname === tab.href;
          const Icon = tab.icon;

          return (
            <Link
              key={tab.id}
              href={tab.href}
              prefetch={false}
              className={`flex-1 flex flex-col items-center justify-center gap-1 rounded-2xl active:scale-95 transition-transform ${
                isActive
                  ? "text-[var(--brand)] bg-[var(--brand-soft)] border border-[var(--brand)]"
                  : "text-tx-sec"
              }`}
            >
              <Icon size={20} />
              <span className="text-[12px] font-semibold">{tab.label}</span>
            </Link>
          );
        })}

        <button
          type="button"
          onClick={handleTakeout}
          className="flex-1 flex items-center justify-center gap-2 bg-[var(--brand)] text-[var(--brand-fg)] rounded-2xl mx-1 font-black text-[12px] active:scale-95 transition-transform"
        >
          <ShoppingBag size={16} strokeWidth={2.5} />
          Llevar
        </button>
      </nav>
    </div>
  );
}
