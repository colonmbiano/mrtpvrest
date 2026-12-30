"use client";
import { useEffect, useState } from "react";
import api from "@/lib/api";
import { paidOrderToAccount, type OpenAccount } from "./account";

export type DatePreset = "31d" | "today" | "7d" | "thisMonth" | "lastMonth" | "custom";

export const DATE_PRESETS: { key: DatePreset; label: string }[] = [
  { key: "31d", label: "Últimos 31 días" },
  { key: "today", label: "Hoy" },
  { key: "7d", label: "7 días" },
  { key: "thisMonth", label: "Este mes" },
  { key: "lastMonth", label: "Mes pasado" },
  { key: "custom", label: "Elegir fechas" },
];

export interface DateRange { preset: DatePreset; from: string; to: string }
export const DEFAULT_RANGE: DateRange = { preset: "31d", from: "", to: "" };

const mxDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit",
});

export function rangeFor(preset: DatePreset, now = new Date()): DateRange {
  const today = mxDay.format(now);
  const month = today.slice(0, 7);
  if (preset === "today") return { preset, from: today, to: today };
  if (preset === "7d") return { preset, from: mxDay.format(new Date(now.getTime() - 6 * 86_400_000)), to: today };
  if (preset === "thisMonth" || preset === "custom") return { preset, from: `${month}-01`, to: today };
  if (preset === "lastMonth") {
    // Día 0 de este mes = último día del anterior.
    const last = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, 0));
    const to = last.toISOString().slice(0, 10);
    return { preset, from: `${to.slice(0, 7)}-01`, to };
  }
  return DEFAULT_RANGE;
}

/** Búsqueda de cobradas en el servidor cuando hay texto o fechas. Devuelve null
 *  mientras no aplique (o sin red) y la lista usa lo que ya está en la tablet. */
export function usePaidHistory(enabled: boolean, search: string, { from, to }: DateRange) {
  const q = search.trim();
  const query = enabled && (q.length >= 2 || from || to)
    ? new URLSearchParams({ scope: "paid", includeItems: "1", ...(q && { q }), ...(from && { from }), ...(to && { to }) }).toString()
    : null;
  const [result, setResult] = useState<{ query: string; accounts: OpenAccount[] | null } | null>(null);

  useEffect(() => {
    if (!query) return;
    let cancelled = false;
    const finish = (accounts: OpenAccount[] | null) => { if (!cancelled) setResult({ query, accounts }); };
    const timer = setTimeout(() => {
      api.get(`/api/orders/admin?${query}`)
        .then(({ data }) => finish(Array.isArray(data) ? data.map(paidOrderToAccount) : null))
        .catch(() => finish(null));
    }, 260);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [query]);

  const current = query && result?.query === query ? result : null;
  return { accounts: current?.accounts ?? null, searching: Boolean(query) && !current };
}
