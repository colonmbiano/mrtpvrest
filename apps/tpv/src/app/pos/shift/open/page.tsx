"use client";
import { toast } from "sonner";
import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTPVAuth } from "@/hooks/useTPVAuth";
import { usePrinters } from "@/hooks/usePrinters";
import { openCashDrawer } from "@/lib/printer-tcp";
import api from "@/lib/api";
import { apiOrQueue } from "@/lib/offline";
import { ArrowLeft, Users } from "lucide-react";
import { TouchButton } from "@/components/ui/TouchButton";

const ShiftOpenPage = () => {
  const router = useRouter();
  const { currentEmployee, isLocked, logout } = useTPVAuth();
  const { printers } = usePrinters();
  const [openingFloat, setOpeningFloat] = useState("");
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let cancelled = false;
    // Cuerpo diferido a microtask (ver impresoras): evita
    // set-state-in-effect. Comportamiento idéntico.
    queueMicrotask(() => {
      if (cancelled) return;
      // No consultar el turno si todavía no hay empleado logueado o si la
      // sesión está bloqueada. Sin token la petición devuelve 401 y mete
      // ruido rojo en la consola sin que el cajero pueda accionar nada.
      if (isLocked || !currentEmployee) {
        setChecking(false);
        return;
      }

      const checkShift = async () => {
        try {
          const { data } = await api.get("/api/shifts/active");
          if (!cancelled && (data?.isOpen || data?.id)) {
            localStorage.setItem("tpv-shift-open", "true");
            router.replace("/pos/order-type");
          } else if (!cancelled) {
            localStorage.setItem("tpv-shift-open", "false");
          }
        } catch (err: any) {
          // 401 acá indica token expirado entre render y request;
          // useTPVAuth ya redirige a /locked. Silenciamos para no alarmar.
          if (err?.response?.status !== 401) {
            console.error("Error checking shift:", err);
          }
        } finally {
          if (!cancelled) setChecking(false);
        }
      };
      checkShift();
    });
    return () => { cancelled = true; };
  }, [router, isLocked, currentEmployee]);

  const handleOpenShift = async () => {
    if (!openingFloat) {
      toast.error("Escribe con cuánto efectivo abres la caja");
      return;
    }
    if (!currentEmployee) return;

    setLoading(true);
    try {
      // apiOrQueue: si hay red abre el turno normal; si no (o cold-start /
      // error de red) lo ENCOLA con Idempotency-Key y entramos optimistamente
      // al POS. El backend asigna req.shiftId a las órdenes al sincronizar, y
      // la idempotencia global garantiza que el replay no cree turnos dobles.
      // Solo los 4xx legítimos (permisos/plan/validación) bloquean la entrada.
      const res = await apiOrQueue("shift", "POST", "/api/shifts/open", {
        openingFloat: Number(openingFloat),
        employeeId: currentEmployee.id,
        employeeName: currentEmployee.name,
      });

      if (res.ok) {
        localStorage.setItem("tpv-shift-open", "true");
        // Abrir el cajón para colocar el fondo de caja. Best-effort: se dispara
        // antes de navegar y no bloquea la entrada al POS si no hay CASHIER.
        void openCashDrawer(printers).catch(() => {});
        router.replace("/pos/order-type");
        return;
      }

      // Error legítimo del servidor (no se encoló). Mensaje diferenciado para
      // que el cajero sepa si es permisos vs. otra cosa, en vez de la alerta
      // genérica de antes.
      if (res.status === 403) {
        toast.error(res.error || "No tienes permisos para abrir turno en esta sucursal.");
      } else if (res.status === 400) {
        toast.error(res.error || "Datos inválidos para abrir el turno.");
      } else {
        toast.error(res.error || "Error al abrir el turno");
      }
    } finally {
      setLoading(false);
    }
  };

  // Volver al teclado de PIN para que entre otro empleado. Mantiene la
  // responsabilidad: cada cajero abre/maneja su turno con su propio PIN
  // (logout NO borra el cache offline de empleados, así que el siguiente
  // login local sigue funcionando sin red). El nuevo empleado aterriza en
  // /hub tras el PIN y desde ahí vuelve a esta pantalla a abrir su turno.
  const handleSwitchEmployee = () => {
    logout();
    router.replace("/locked");
  };

  if (isLocked) {
    return null; // El hook useTPVAuth debería manejar el redirect a /locked
  }

  if (checking) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-surf-0">
        <div className="text-[15px] text-tx-sec">
          Verificando turno...
        </div>
      </div>
    );
  }

  // El botón va justo debajo del monto: en la tablet acostada el teclado tapa la
  // mitad de abajo de la pantalla. Es un form para que la tecla ✓ también abra.
  return (
    <div className="flex min-h-[100dvh] flex-col bg-surf-0 text-tx-pri">
      <header className="flex items-center justify-between gap-3 px-4 py-3">
        <TouchButton size="md" className="flex items-center gap-2 px-4" onClick={() => router.replace("/hub")}>
          <ArrowLeft size={18} aria-hidden /> Volver
        </TouchButton>
        <div className="flex min-w-0 items-center gap-3">
          <div className="min-w-0 text-right leading-tight">
            <div className="truncate text-[14px] font-semibold">{currentEmployee?.name}</div>
            <div className="text-[13px] text-tx-sec">Abre la caja</div>
          </div>
          <TouchButton size="md" className="flex shrink-0 items-center gap-2 px-4" onClick={handleSwitchEmployee}>
            <Users size={18} aria-hidden /> Cambiar
          </TouchButton>
        </div>
      </header>

      <main className="flex flex-1 items-start justify-center px-4 pb-6 pt-2 sm:items-center sm:pt-0">
        <form
          className="w-full max-w-md"
          onSubmit={(e) => {
            e.preventDefault();
            if (!loading) void handleOpenShift();
          }}
        >
          <h1 className="text-[28px] font-bold leading-tight">Abrir turno</h1>
          <label htmlFor="opening-float" className="mt-1 block text-[15px] text-tx-sec">
            ¿Con cuánto efectivo empieza la caja?
          </label>
          <div className="relative mt-3">
            <span className="absolute left-5 top-1/2 -translate-y-1/2 text-[28px] font-bold text-tx-sec" aria-hidden>$</span>
            <input
              id="opening-float"
              type="number"
              inputMode="decimal"
              enterKeyHint="go"
              min="0"
              step="0.01"
              value={openingFloat}
              onChange={(e) => setOpeningFloat(e.target.value)}
              placeholder="0.00"
              className="tnum h-[72px] w-full rounded-md border border-bd-strong bg-surf-1 pl-14 pr-5 text-[32px] font-bold text-tx-pri placeholder:text-tx-dis focus:border-[var(--brand)] focus:outline-none"
            />
          </div>
          <TouchButton type="submit" size="xl" tone="primary" className="mt-3 w-full !text-[18px]" disabled={loading || !openingFloat}>
            {loading ? "Abriendo..." : "Abrir turno"}
          </TouchButton>
        </form>
      </main>
    </div>
  );
};

export default ShiftOpenPage;
