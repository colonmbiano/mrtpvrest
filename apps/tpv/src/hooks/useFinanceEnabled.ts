"use client";
import { useEffect, useState } from "react";
import api from "@/lib/api";
import { useAuthStore } from "@/store/authStore";

/** ¿El negocio tiene activo el módulo de finanzas? Si no se puede saber, no se
 *  ofrece: lo demás de Ajustes sigue funcionando. */
export function useFinanceEnabled(): boolean {
  const ready = useAuthStore((s) => Boolean(s.employee));
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    api.get("/api/modules").then(({ data }) => {
      const finance = (data?.modules ?? []).find((m: { key: string }) => m.key === "FINANCE");
      if (!cancelled) setEnabled(Boolean(finance?.enabled && finance?.allowedByPlan));
    }).catch(() => { /* sin red: se queda oculto */ });
    return () => { cancelled = true; };
  }, [ready]);
  return enabled;
}
