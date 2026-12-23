"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, ChevronLeft, ChevronRight, RefreshCw, TrendingDown, TrendingUp, WifiOff, type LucideIcon } from "lucide-react";
import { money } from "@/lib/admin-format";

export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(" ");

// ── Contexto del drawer (sidebar móvil) ──────────────────────────────────────
export const DrawerContext = createContext<{ open: () => void }>({ open: () => {} });
export const useDrawer = () => useContext(DrawerContext);

type Tone = "green" | "orange" | "blue" | "purple" | "red";
const toneStyle: Record<Tone, { bg: string; fg: string }> = {
  green: { bg: "var(--iris-soft)", fg: "var(--brand-dark)" },
  orange: { bg: "var(--warn-soft)", fg: "var(--warn)" },
  blue: { bg: "var(--info-soft)", fg: "var(--info)" },
  purple: { bg: "var(--purple-soft)", fg: "var(--purple)" },
  red: { bg: "var(--err-soft)", fg: "var(--err)" },
};
const line = { borderColor: "var(--bd-1)" };

// ── Botones ──────────────────────────────────────────────────────────────────
const btnBase = "inline-flex h-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 text-[14px] font-semibold transition duration-100 active:scale-[.97] disabled:opacity-50 disabled:active:scale-100";
export const btnPrimary = `${btnBase} bg-[var(--brand-primary)] text-white hover:bg-[var(--brand-dark)]`;
export const btnQuiet = `${btnBase} border border-[var(--bd-1)] bg-[var(--surf-1)] text-[var(--tx-hi)] hover:bg-[var(--surf-2)]`;

export function RefreshButton({ onClick, loading }: { onClick: () => void; loading: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={loading} aria-label="Actualizar" title="Actualizar" className={cx(btnQuiet, "w-11 !px-0 sm:w-auto sm:!px-4")}>
      <RefreshCw size={17} className={loading ? "animate-spin" : ""} /><span className="hidden sm:inline">Actualizar</span>
    </button>
  );
}

// ── Aviso de carga fallida: sin él, un corte de red se leía como "$0.00" ─────
export function LoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl px-4 py-3" style={{ background: "var(--err-soft)", color: "var(--err)" }}>
      <WifiOff size={20} className="shrink-0" />
      <p className="min-w-[200px] flex-1 text-[14px] font-medium">No se pudieron cargar los datos. Revisa tu conexión.</p>
      <button type="button" onClick={onRetry} className={btnQuiet}>Reintentar</button>
    </div>
  );
}

// ── Barras en el tiempo (ventas por hora o por día) ──────────────────────────
/** Marcas redondas del eje: 0, 500, 1,000… según el máximo. */
export function niceTicks(max: number, count = 4): number[] {
  const raw = Math.max(max, 1) / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * pow >= raw) || 10) * pow;
  return Array.from({ length: Math.ceil(Math.max(max, 1) / step) + 1 }, (_, i) => i * step);
}

export type BarPoint = { label: string; value: number; hint?: string };

export function SalesBars({ data, height = 220 }: { data: BarPoint[]; height?: number }) {
  const [on, setOn] = useState<number | null>(null);
  const ticks = niceTicks(Math.max(...data.map((d) => d.value), 0));
  const top = ticks[ticks.length - 1];
  const compact = top >= 10000;
  const tick = (v: number) => `$${compact && v ? `${v / 1000}K` : v.toLocaleString("es-MX")}`;
  const every = Math.ceil(data.length / 6);
  const best = data.reduce((b, d, i) => (d.value > data[b].value ? i : b), 0);
  const shown = on ?? (data[best]?.value > 0 ? best : null);
  const pct = (v: number) => (Math.max(v, 0) / top) * 100;
  return (
    <div className="flex gap-2" style={{ height }} onPointerLeave={() => setOn(null)}>
      <div className="relative mb-6 mt-9 w-11 shrink-0 text-right text-[12px] text-[var(--tx-mut)]" aria-hidden="true">
        {ticks.map((t) => <span key={t} className="tnum absolute right-0 translate-y-1/2 leading-none" style={{ bottom: `${pct(t)}%` }}>{tick(t)}</span>)}
      </div>
      <div className="relative mb-6 mt-9 min-w-0 flex-1">
        {ticks.map((t) => <span key={t} aria-hidden="true" className="absolute inset-x-0 h-px" style={{ bottom: `${pct(t)}%`, background: t ? "var(--bd-1)" : "var(--bd-2)" }} />)}
        <div className="absolute inset-0 flex">
          {data.map((d, i) => (
            <button key={d.label} type="button" aria-label={`${d.hint || d.label}: ${money(d.value)}`} onPointerEnter={() => setOn(i)} onFocus={() => setOn(i)} onBlur={() => setOn(null)} onClick={() => setOn(i)}
              className="bar relative flex h-full min-w-0 flex-1 cursor-default items-end justify-center px-px focus-visible:outline-offset-0">
              <span className="a-grow block w-full max-w-[24px] rounded-t-[4px] transition-colors duration-100" style={{ height: `${pct(d.value)}%`, background: "var(--brand-vivid)", opacity: shown === null || shown === i ? 1 : 0.42 }} />
              {i % every === 0 && <span aria-hidden="true" className="absolute top-full mt-1.5 whitespace-nowrap text-[12px] leading-4 text-[var(--tx-mut)]">{d.label}</span>}
            </button>
          ))}
        </div>
        {/* La cifra de la barra señalada; sin señalar ninguna, la mejor. */}
        {shown !== null && (() => {
          const at = ((shown + 0.5) / data.length) * 100;
          return (
            <div aria-hidden="true" className="pointer-events-none absolute z-10 whitespace-nowrap rounded-lg px-2.5 py-1 text-[12px] leading-4" style={{ background: "var(--sidebar)", color: "#cbd5e1", bottom: `calc(${pct(data[shown].value)}% + 6px)`, left: `${at}%`, transform: `translateX(-${at < 15 ? 12 : at > 85 ? 88 : 50}%)` }}>
              <b className="tnum text-[13px] text-white">{money(data[shown].value)}</b> · {data[shown].hint || data[shown].label}
            </div>
          );
        })()}
      </div>
    </div>
  );
}

// ── Reparto en barras: se comparan de un vistazo, sin leyenda de colores ─────
export function ShareBars({ rows, empty = "Sin datos en el periodo." }: { rows: Array<{ label: string; value: number; text?: string; color?: string; icon?: LucideIcon }>; empty?: string }) {
  const total = rows.reduce((n, r) => n + r.value, 0);
  if (!rows.length || total <= 0) return <p className="py-8 text-center text-[14px] text-[var(--tx-mut)]">{empty}</p>;
  return (
    <ul className="space-y-3.5">
      {rows.map(({ label, value, text, color, icon: Icon }) => {
        const share = (value / total) * 100;
        return (
          <li key={label}>
            <div className="flex items-baseline justify-between gap-3 text-[14px]">
              <span className="flex min-w-0 items-center gap-2 font-medium text-[var(--tx-hi)]">{Icon && <Icon size={16} className="shrink-0 self-center text-[var(--tx-mut)]" />}<span className="truncate">{label}</span></span>
              <span className="tnum shrink-0 font-semibold text-[var(--tx-hi)]">{text ?? money(value)} <span className="inline-block w-[46px] text-right text-[13px] font-normal text-[var(--tx-mut)]">{share > 0 && share < 1 ? "<1" : Math.round(share)}%</span></span>
            </div>
            <div className="mt-1.5 h-2 overflow-hidden rounded-full" style={{ background: "var(--surf-2)" }}>
              <div className="h-full rounded-full" style={{ width: `${share}%`, minWidth: value > 0 ? 6 : 0, background: color || "var(--brand-vivid)" }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

// ── StatCard (KPI). `strong` = el visor oscuro de la caja, uno por pantalla ──
export function StatCard({ title, value, icon: Icon, tone = "green", trend, trendTone = "up", trendLabel, href, strong, loading }: {
  title: string; value: string; icon: LucideIcon; tone?: Tone;
  trend?: string; trendTone?: "up" | "down" | "warn"; trendLabel?: string;
  href?: string; strong?: boolean; loading?: boolean;
}) {
  const ts = strong ? { bg: "rgba(255,255,255,.1)", fg: "#fdba74" } : toneStyle[tone];
  const TrendIcon = trendTone === "warn" ? AlertTriangle : trendTone === "down" ? TrendingDown : TrendingUp;
  const trendColor = trendTone === "warn" ? "var(--warn)" : trendTone === "down" ? "var(--err)" : "var(--ok)";
  const cls = "block h-full min-w-0 rounded-[18px] border p-4";
  const style = strong ? { background: "var(--sidebar)", borderColor: "var(--sidebar)", color: "#fff" } : { ...line, background: "var(--surf-1)", boxShadow: "var(--shadow-soft)" };
  const inner = (
    <>
      <span className="flex items-center justify-between gap-2">
        <span className={cx("text-[14px] font-medium", !strong && "text-[var(--tx-mut)]")} style={strong ? { color: "#b6c2d4" } : undefined}>{title}</span>
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl" style={{ background: ts.bg, color: ts.fg }}><Icon size={18} strokeWidth={2} /></span>
      </span>
      {loading
        ? <span className="skel mt-2 block h-8 w-32" style={strong ? { opacity: 0.25 } : undefined} />
        : <span className={cx("fig mt-1.5 block leading-9", value.length > 11 ? "text-[17px] sm:text-[22px]" : value.length > 9 ? "text-[20px] sm:text-[25px]" : "text-[26px]")}>{value}</span>}
      {trend && !loading && (
        <span className="mt-1 flex items-center gap-1.5 text-[13px] font-medium" style={{ color: strong ? "#b6c2d4" : trendColor }}>
          <TrendIcon size={14} className="shrink-0" />{trend}{trendLabel && <span className="font-normal text-[var(--tx-mut)]">{trendLabel}</span>}
        </span>
      )}
    </>
  );
  if (href) return <Link href={href} className={cx(cls, "transition hover:border-[var(--bd-2)] active:scale-[.99]")} style={style}>{inner}</Link>;
  return <div className={cls} style={style}>{inner}</div>;
}

// ── StatusBadge ──────────────────────────────────────────────────────────────
const statusStyles: Record<string, { bg: string; fg: string; dot?: boolean }> = {
  disponible: { bg: "var(--ok-soft)", fg: "var(--ok)", dot: true },
  stock_bajo: { bg: "var(--warn-soft)", fg: "var(--warn)", dot: true },
  sin_stock: { bg: "var(--err-soft)", fg: "var(--err)", dot: true },
  completado: { bg: "var(--ok-soft)", fg: "var(--ok)" },
  en_proceso: { bg: "var(--warn-soft)", fg: "var(--warn)" },
  devolución_parcial: { bg: "var(--warn-soft)", fg: "var(--warn)" },
  cancelado: { bg: "var(--err-soft)", fg: "var(--err)" },
  devuelto: { bg: "var(--purple-soft)", fg: "var(--purple)" },
  activo: { bg: "transparent", fg: "var(--ok)", dot: true },
  inactivo: { bg: "transparent", fg: "var(--tx-dim)", dot: true },
  vip: { bg: "var(--warn-soft)", fg: "var(--warn)" },
  frecuente: { bg: "var(--info-soft)", fg: "var(--info)" },
  nuevo: { bg: "var(--purple-soft)", fg: "var(--purple)" },
  administrador: { bg: "var(--ok-soft)", fg: "var(--ok)" },
  gerente: { bg: "var(--purple-soft)", fg: "var(--purple)" },
  cajero: { bg: "var(--info-soft)", fg: "var(--info)" },
};
export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const key = status.toLowerCase().replace(/\s+/g, "_");
  const s = statusStyles[key] || { bg: "var(--surf-2)", fg: "var(--tx-mut)" };
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1 text-[12px] font-semibold leading-4" style={{ background: s.bg, color: s.fg }}>
      {s.dot && <span className="h-2 w-2 rounded-full" style={{ background: s.fg }} />}
      {label || status}
    </span>
  );
}

// ── DataCard ─────────────────────────────────────────────────────────────────
export function DataCard({ title, action, children, className = "" }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("min-w-0 rounded-[18px] border bg-[var(--surf-1)]", className)} style={{ ...line, boxShadow: "var(--shadow-soft)" }}>
      <div className="flex min-h-[44px] flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 pt-3 sm:px-5">
        <h2 className="text-[17px] font-bold text-[var(--tx-hi)]" style={{ fontFamily: "var(--font-syne)" }}>{title}</h2>
        {action}
      </div>
      <div className="p-4 pt-3 sm:p-5 sm:pt-3">{children}</div>
    </section>
  );
}

/** Liga chica al pie o al lado de un título. */
export const CardLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <Link href={href} className="-mr-2 inline-flex h-11 items-center gap-1 rounded-lg px-2 text-[14px] font-semibold text-[var(--brand-dark)] hover:bg-[var(--iris-soft)]">{children}<ChevronRight size={16} /></Link>
);

// ── ActionTile ───────────────────────────────────────────────────────────────
export function ActionTile({ icon: Icon, title, subtitle, onClick, href }: { icon: LucideIcon; title: string; subtitle?: string; onClick?: () => void; href?: string }) {
  const inner = (
    <>
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl" style={{ background: "var(--iris-soft)", color: "var(--brand-dark)" }}><Icon size={19} /></span>
      <span className="min-w-0">
        <span className="block text-[14px] font-semibold text-[var(--tx-hi)]">{title}</span>
        {subtitle && <span className="block text-[13px] leading-snug text-[var(--tx-mut)]">{subtitle}</span>}
      </span>
    </>
  );
  const cls = "flex items-center gap-3 rounded-[16px] border bg-[var(--surf-1)] p-3 text-left transition duration-100 hover:border-[var(--bd-2)] hover:bg-[var(--surf-2)] active:scale-[.98]";
  if (href) return <Link href={href} className={cls} style={line}>{inner}</Link>;
  return <button type="button" onClick={onClick} className={cls} style={line}>{inner}</button>;
}

// ── TablePagination ──────────────────────────────────────────────────────────
export function TablePagination({ info, page = 1, totalPages = 1, onPage }: { info?: string; page?: number; totalPages?: number; onPage?: (p: number) => void }) {
  const arrow = "grid h-11 w-11 place-items-center rounded-xl border text-[var(--tx-hi)] hover:bg-[var(--surf-2)] disabled:opacity-40 disabled:hover:bg-transparent";
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-3 text-[13px] text-[var(--tx-mut)]">
      <span>{info}</span>
      {totalPages > 1 && (
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => onPage?.(page - 1)} disabled={page <= 1} className={arrow} style={line} aria-label="Página anterior"><ChevronLeft size={18} /></button>
          <span className="tnum min-w-[92px] text-center font-medium text-[var(--tx-hi)]" aria-live="polite">Página {page} de {totalPages}</span>
          <button type="button" onClick={() => onPage?.(page + 1)} disabled={page >= totalPages} className={arrow} style={line} aria-label="Página siguiente"><ChevronRight size={18} /></button>
        </div>
      )}
    </div>
  );
}

// ── ToggleSwitch ─────────────────────────────────────────────────────────────
export function ToggleSwitch({ on, onChange, label }: { on: boolean; onChange?: (v: boolean) => void; label?: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange?.(!on)} className="inline-flex min-h-[44px] min-w-[48px] shrink-0 items-center justify-center rounded-xl">
      <span className="relative block h-7 w-12 rounded-full transition-colors" style={{ background: on ? "var(--brand-primary)" : "var(--tx-dim)" }}>
        <span className="absolute left-1 top-1 h-5 w-5 rounded-full bg-white shadow transition-transform" style={{ transform: on ? "translateX(20px)" : "none" }} />
      </span>
    </button>
  );
}

// ── SectionTabs ──────────────────────────────────────────────────────────────
export function SectionTabs({ tabs, active, onChange }: { tabs: Array<{ key: string; label: string; sub?: string; icon: LucideIcon }>; active: string; onChange: (k: string) => void }) {
  return (
    <div className="flex gap-1 rounded-2xl border p-1 sm:inline-flex" style={{ ...line, background: "var(--surf-2)" }}>
      {tabs.map(({ key, label, icon: Icon }) => {
        const a = key === active;
        return (
          <button key={key} type="button" aria-pressed={a} onClick={() => onChange(key)} className="flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl px-4 text-[14px] font-semibold transition duration-100 active:scale-[.98] sm:flex-none"
            style={{ background: a ? "var(--surf-1)" : "transparent", color: a ? "var(--brand-dark)" : "var(--tx-mut)", boxShadow: a ? "var(--shadow-soft)" : "none" }}>
            <Icon size={17} className="shrink-0" /><span className="truncate">{label}</span>
          </button>
        );
      })}
    </div>
  );
}

// ── EmptyState ───────────────────────────────────────────────────────────────
export function EmptyState({ icon: Icon, title, hint, children }: { icon: LucideIcon; title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
      <span className="grid h-14 w-14 place-items-center rounded-2xl" style={{ background: "var(--iris-soft)", color: "var(--brand-dark)" }}><Icon size={26} /></span>
      <div className="mt-3 text-[16px] font-bold text-[var(--tx-hi)]">{title}</div>
      {hint && <p className="mt-1 max-w-sm text-[14px] text-[var(--tx-mut)]">{hint}</p>}
      {children && <div className="mt-4">{children}</div>}
    </div>
  );
}

/** Renglones grises mientras llega la información, para que nada brinque. */
export const RowsLoading = ({ rows = 4 }: { rows?: number }) => (
  <div role="status" className="space-y-3 py-1"><span className="sr-only">Cargando…</span>
    {Array.from({ length: rows }, (_, i) => (
      <div key={i} className="flex items-center gap-3"><span className="skel h-10 w-10 shrink-0" /><span className="flex-1 space-y-2"><span className="skel block h-3.5 w-1/2" /><span className="skel block h-3 w-1/3" /></span><span className="skel h-4 w-16" /></div>
    ))}
  </div>
);
