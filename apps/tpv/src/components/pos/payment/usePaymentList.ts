import { useEffect, useState } from "react";
import api from "@/lib/api";

export interface PaymentPerson {
  id: string;
  name: string;
  isAvailable?: boolean;
}

/** Lista de personas activas (repartidores o empleados) que se pide solo cuando
 *  hace falta, con reintento si falla la red. */
export function usePaymentList(url: string, enabled: boolean) {
  const [list, setList] = useState<PaymentPerson[]>([]);
  const [status, setStatus] = useState<"loading" | "error" | "ready">("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    api.get(url)
      .then(({ data }) => {
        if (cancelled) return;
        const rows: any[] = Array.isArray(data) ? data : [];
        setList(
          rows
            .filter((p) => p && p.isActive !== false)
            .map((p) => ({ id: String(p.id), name: p.name, isAvailable: p.isAvailable })),
        );
        setStatus("ready");
      })
      .catch(() => { if (!cancelled) setStatus("error"); });
    return () => { cancelled = true; };
  }, [url, enabled, attempt]);

  return { list, status, retry: () => { setStatus("loading"); setAttempt((n) => n + 1); } };
}
