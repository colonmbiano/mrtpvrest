// Formato único de dinero y tiempo del TPV. Cada pantalla tenía el suyo y el
// mismo total se veía "$1045.00", "$1,045.00" o "$1045" según dónde se mirara.

const pesos = new Intl.NumberFormat("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Dinero con comas y centavos: $1,045.00. Los negativos salen -$50.00. */
export function money(value: number | string | null | undefined): string {
  const n = Number(value ?? 0);
  const safe = Number.isFinite(n) ? n : 0;
  return `${safe < 0 ? "-" : ""}$${pesos.format(Math.abs(safe))}`;
}

/** Para billetes y precios de catálogo: sin centavos cuando son cero. */
export function bill(value: number | string | null | undefined): string {
  const n = Number(value ?? 0);
  return Number.isInteger(n) ? `$${n.toLocaleString("es-MX")}` : money(n);
}

const MX = "America/Mexico_City";

/** Hora (14:05) y día corto (28 dic) en el horario del negocio. */
export function clock(iso?: string | null): { time: string; date: string } {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return { time: "--:--", date: "" };
  return {
    time: d.toLocaleTimeString("es-MX", { timeZone: MX, hour: "2-digit", minute: "2-digit", hour12: false }),
    date: d.toLocaleDateString("es-MX", { timeZone: MX, day: "numeric", month: "short" }),
  };
}

/** Tiempo transcurrido corto: "ahora", "24 min", "1 h 05", "2 días". */
export function elapsed(iso: string | null | undefined, now: number): string {
  const from = Date.parse(iso || "");
  if (!Number.isFinite(from)) return "";
  const min = Math.max(0, Math.floor((now - from) / 60_000));
  if (min < 1) return "ahora";
  if (min < 60) return `${min} min`;
  if (min < 1440) return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
  const days = Math.floor(min / 1440);
  return `${days} ${days === 1 ? "día" : "días"}`;
}
