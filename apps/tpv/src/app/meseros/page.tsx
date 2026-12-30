"use client";
import { bill } from "@/lib/format";
import React, { useState, useEffect, useMemo, useCallback } from "react";
import { LayoutGrid, Sparkles, Clock, Banknote, Brush, RefreshCw, AlertTriangle, Utensils } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import api from "@/lib/api";
import { useWaiterRealtime } from "@/hooks/useWaiterRealtime";
import { useTPVAuth } from "@/hooks/useTPVAuth";
import {
  readTablesCache,
  writeTablesCache,
  type TableRow,
  type Zone,
} from "@/lib/tables-cache";

const NO_ZONE = "__none__";

// FASE 9 · TABLE PHASE — derivación local del estado visible
//
// El backend tiene 3 estados (AVAILABLE/OCCUPIED/DIRTY) pero la sala
// necesita 4 colores: añadimos "cobrando" cuando la cocina ya entregó
// pero el cliente aún no paga. Esto desbloquea visualmente la mesa
// "lista para cerrar cuenta" sin esperar a que cambie el status del
// table en backend.
type TablePhase = "libre" | "ocupada" | "cobrando" | "sucia";

function derivePhase(t: TableRow): TablePhase {
  if (t.status === "DIRTY") return "sucia";
  if (t.status === "AVAILABLE") return "libre";
  // OCCUPIED a partir de aquí. Marcamos "Cobrando" cuando la cocina ya
  // entregó (OrderStatus.READY) o el pago empezó (paymentStatus PAID).
  const o = t.activeOrder;
  if (o) {
    const s = (o.status || "").toUpperCase();
    const ps = (o.paymentStatus || "").toUpperCase();
    if (s === "READY" || ps === "PAID") return "cobrando";
  }
  return "ocupada";
}

const PHASE_COPY: Record<TablePhase, string> = {
  libre: "Libre",
  ocupada: "Ocupada",
  cobrando: "Cobrando",
  sucia: "Limpieza",
};

interface PhaseTone {
  ring: string;
  bg: string;
  fg: string;
  accent: string; // hex string for inline styles (glow, dot)
  dot: string;   // tailwind bg- class
  pulse: boolean;
  Icon: React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
}

const PHASE_TONE: Record<TablePhase, PhaseTone> = {
  libre: {
    ring: "border-white/10",
    bg: "bg-white/5",
    fg: "text-white/80",
    accent: "rgba(255,255,255,0.4)",
    dot: "bg-white/40",
    pulse: false,
    Icon: Sparkles,
  },
  ocupada: {
    ring: "border-[var(--brand)]",
    bg: "bg-[var(--brand-soft)]",
    fg: "text-[var(--brand)]",
    accent: "var(--brand-glow)",
    dot: "bg-[var(--brand)]",
    pulse: true,
    Icon: Clock,
  },
  cobrando: {
    ring: "border-[var(--success)]",
    bg: "bg-[var(--success-soft)]",
    fg: "text-[var(--success)]",
    accent: "var(--success-soft)",
    dot: "bg-[var(--success)]",
    pulse: true,
    Icon: Banknote,
  },
  sucia: {
    ring: "border-[var(--danger)]",
    bg: "bg-[var(--danger-soft)]",
    fg: "text-[var(--danger)]",
    accent: "var(--danger-soft)",
    dot: "bg-[var(--danger)]",
    pulse: false,
    Icon: Brush,
  },
};

function elapsedMin(iso: string | null | undefined, now: number) {
  if (!iso) return null;
  const ms = now - new Date(iso).getTime();
  return Math.max(0, Math.floor(ms / 60000));
}

export default function WaiterFloorPlanPage() {
  const [tables, setTables] = useState<TableRow[]>([]);
  const [zones, setZones] = useState<Zone[]>([]);
  const [activeZone, setActiveZone] = useState<string>("all");
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // Cargador centralizado: silent=true para auto-refresh (no toca el
  // spinner full-screen ni borra lo que ya hay si la red flaquea).
  const loadTables = useCallback(async (silent = false) => {
    if (!silent) setIsRefreshing(true);
    try {
      const [t, z] = await Promise.all([
        api.get<TableRow[]>("/api/tables"),
        api.get<Zone[]>("/api/zones").catch(() => ({ data: [] as Zone[] })),
      ]);
      const fetchedTables = Array.isArray(t.data) ? t.data : [];
      const fetchedZones = Array.isArray(z.data) ? z.data : [];
      setTables(fetchedTables);
      setZones(fetchedZones);
      writeTablesCache(fetchedTables, fetchedZones);
      setErrorMsg(null);
    } catch (error: any) {
      // Si la red falla pero tenemos datos cacheados, preservamos la sala
      // sin mostrar pantalla de error bloqueante.
      const cached = await readTablesCache();
      if (cached && cached.tables.length > 0) {
        setTables(cached.tables);
        setZones(cached.zones);
        setErrorMsg(null);
      } else if (!silent) {
        setErrorMsg(error?.response?.data?.error || "No se pudieron cargar las mesas");
      }
      console.error("Error loading tables:", error);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    readTablesCache().then(cached => {
      if (cancelled) return;
      if (cached) {
        setTables(cached.tables);
        setZones(cached.zones);
        if (cached.tables.length > 0) setIsLoading(false);
      }
      loadTables(!!cached);
    });
    return () => { cancelled = true; };
  }, [loadTables]);

  // Tiempo real: cualquier cambio de órdenes en la sucursal refresca la
  // sala al instante. Si la orden del mesero pasa a READY, vibra y avisa.
  const { currentEmployee } = useTPVAuth();
  useWaiterRealtime({
    onChange: () => loadTables(true),
    onOrderReady: (order) => {
      const isMine = order?.createdById && order.createdById === currentEmployee?.id;
      const isDineIn = (order?.orderType || "").toUpperCase() === "DINE_IN";
      if (!isMine && !isDineIn) return;
      if (typeof navigator !== "undefined") navigator.vibrate?.([180, 80, 180]);
      const mesa = order?.table?.name ? ` · ${order.table.name}` : "";
      toast.success(`🍳 Orden lista${mesa} (#${order?.orderNumber ?? ""})`);
    },
  });

  // Polling de respaldo cada 60s — el socket puede caerse en la red del
  // restaurante; esto garantiza que la sala nunca quede congelada.
  useEffect(() => {
    const id = setInterval(() => loadTables(true), 60_000);
    return () => clearInterval(id);
  }, [loadTables]);

  // Tick local cada 30s para que el "X min" suba en pantalla sin
  // depender del fetch. No pega al backend.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const hasOrphans = useMemo(
    () => tables.some((t) => !t.zoneId),
    [tables]
  );

  const filteredTables = useMemo(() => {
    if (activeZone === "all") return tables;
    if (activeZone === NO_ZONE) return tables.filter((t) => !t.zoneId);
    return tables.filter((t) => t.zoneId === activeZone);
  }, [tables, activeZone]);

  // Counters por phase para la leyenda — muestra "8 ocupadas · 3 cobrando"
  // con números reales de la planta entera (no del filtro de zona).
  const phaseCounts = useMemo(() => {
    const acc: Record<TablePhase, number> = {
      libre: 0,
      ocupada: 0,
      cobrando: 0,
      sucia: 0,
    };
    for (const t of tables) acc[derivePhase(t)] += 1;
    return acc;
  }, [tables]);

  return (
    <div
      className="h-full flex flex-col bg-[var(--bg)] text-white"
    >
      {/* HEADER */}
      <div className="p-4 sm:p-5 border-b border-bd bg-[var(--bg)] flex flex-col gap-4 shrink-0 relative overflow-hidden">
        <div className="relative z-10 flex justify-between items-start gap-4">
          <div className="space-y-1.5 min-w-0">
            <h1 className="text-[clamp(1.75rem,5vw,2.5rem)] font-black tracking-tight text-white truncate leading-none">
              {activeZone === "all"
                ? "Todas las mesas"
                : activeZone === NO_ZONE
                  ? "Sin zona"
                  : zones.find((z) => z.id === activeZone)?.name || "Salón"}
            </h1>
          </div>
          <button
            type="button"
            onClick={() => loadTables(false)}
            disabled={isRefreshing}
            aria-label="Refrescar mesas"
            className="shrink-0 w-12 h-12 min-h-[48px] rounded-2xl bg-white/5 border border-white/10 backdrop-blur-md flex items-center justify-center text-white/70 active:scale-95 transition-all disabled:opacity-50"
          >
            <RefreshCw size={18} className={isRefreshing ? "animate-spin" : ""} />
          </button>
        </div>

        {/* LEGEND COLOR-CODED — fase 9 */}
        <div className="relative z-10 flex items-center gap-2 sm:gap-3 overflow-x-auto scrollbar-hide -mx-1 px-1">
          {(["libre", "ocupada", "cobrando", "sucia"] as TablePhase[]).map(
            (p) => {
              const tone = PHASE_TONE[p];
              const count = phaseCounts[p];
              return (
                <div
                  key={p}
                  className={`shrink-0 inline-flex items-center gap-2 h-10 px-4 rounded-full border ${tone.ring} ${tone.bg}`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${tone.dot} ${tone.pulse ? "animate-pulse" : ""
                      }`}
                  />
                  <span className={`text-[12px] font-semibold ${tone.fg}`}>
                    {PHASE_COPY[p]}
                  </span>
                  <span className="text-[12px] font-semibold tabular-nums text-tx-sec">
                    · {count}
                  </span>
                </div>
              );
            }
          )}
        </div>

        {/* ZONE FILTERS */}
        {(zones.length > 0 || hasOrphans) && (
          <div className="relative z-10 flex items-center gap-2 overflow-x-auto scrollbar-hide -mx-1 px-1">
            <button
              onClick={() => setActiveZone("all")}
              className={`shrink-0 h-12 min-h-[48px] px-5 rounded-2xl border text-[12px] font-semibold active:scale-95 transition-all ${activeZone === "all"
                  ? "bg-tx-pri border-tx-pri text-[var(--bg)]"
                  : "bg-white/5 border-white/10 text-tx-sec"
                }`}
            >
              Todas · {tables.length}
            </button>
            {zones.map((z) => {
              const count = tables.filter((t) => t.zoneId === z.id).length;
              const isActive = activeZone === z.id;
              return (
                <button
                  key={z.id}
                  onClick={() => setActiveZone(z.id)}
                  className={`shrink-0 h-12 min-h-[48px] px-5 rounded-2xl border text-[12px] font-semibold active:scale-95 transition-all flex items-center gap-2 ${isActive
                      ? "bg-tx-pri border-tx-pri text-[var(--bg)]"
                      : "bg-white/5 border-white/10 text-tx-sec"
                    }`}
                >
                  {z.icon && <span className="text-sm">{z.icon}</span>}
                  <span>{z.name}</span>
                  <span>· {count}</span>
                </button>
              );
            })}
            {hasOrphans && (
              <button
                onClick={() => setActiveZone(NO_ZONE)}
                className={`shrink-0 h-12 min-h-[48px] px-5 rounded-2xl border text-[12px] font-semibold active:scale-95 transition-all ${activeZone === NO_ZONE
                    ? "bg-tx-pri border-tx-pri text-[var(--bg)]"
                    : "bg-white/5 border-white/10 text-tx-sec"
                  }`}
              >
                Sin zona · {tables.filter((t) => !t.zoneId).length}
              </button>
            )}
          </div>
        )}
      </div>

      {/* GIANT TILES GRID */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-6 scrollbar-hide bg-[var(--bg)]">
        {errorMsg && !isLoading && tables.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center gap-5 py-20 text-center">
            <div className="w-20 h-20 rounded-3xl bg-danger-soft border-2 border-danger flex items-center justify-center">
              <AlertTriangle size={36} className="text-danger" />
            </div>
            <div className="space-y-1.5 max-w-xs">
              <p className="text-[12px] font-semibold text-danger">
                Sin conexión
              </p>
              <p className="text-[13px] font-bold text-tx-sec">
                {errorMsg}
              </p>
            </div>
            <button
              type="button"
              onClick={() => loadTables(false)}
              disabled={isRefreshing}
              className="h-12 min-h-[48px] px-6 rounded-2xl bg-[var(--brand)] text-[var(--brand-fg)] text-[12px] font-semibold flex items-center gap-2 active:scale-95 transition-transform disabled:opacity-50"
            >
              <RefreshCw size={16} strokeWidth={2.5} className={isRefreshing ? "animate-spin" : ""} />
              Reintentar
            </button>
          </div>
        ) : isLoading ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(170px,1fr))] lg:grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-4 sm:gap-5">
            {[...Array(10)].map((_, i) => (
              <div
                key={i}
                className="aspect-square bg-white/5 animate-pulse rounded-3xl border border-white/10"
              />
            ))}
          </div>
        ) : filteredTables.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center gap-4 py-20 text-center">
            <LayoutGrid size={80} className="text-tx-sec" />
            <p className="text-[12px] font-semibold text-tx-sec">
              Zona sin mesas configuradas
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(170px,1fr))] lg:grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-4 sm:gap-5 pb-32">
            {filteredTables.map((table) => {
              const phase = derivePhase(table);
              const tone = PHASE_TONE[phase];
              const PhaseIcon = tone.Icon;
              const order = table.activeOrder;
              const elapsed = order?.createdAt ? elapsedMin(order.createdAt, now) : null;
              const itemsCount = order?._count?.items ?? 0;

              return (
                <Link
                  key={table.id}
                  href={`/meseros/detalle/?id=${table.id}`}
                  prefetch={false}
                  className={`group relative aspect-square min-h-[160px] rounded-[2rem] sm:rounded-[2.5rem] p-4 sm:p-5 flex flex-col items-stretch justify-between border-2 ${tone.ring} ${tone.bg} backdrop-blur-md overflow-hidden active:scale-[0.97] transition-transform`}
                >
                  {/* TOP — name + dot */}
                  <div className="relative z-10 flex justify-between items-start w-full gap-2">
                    <span
                      className={`text-[clamp(2rem,5vw,3rem)] font-black tracking-tighter leading-none ${tone.fg}`}
                    >
                      {table.name.replace(/^Mesa\s+/i, "M")}
                    </span>
                    <span
                      className={`shrink-0 w-3 h-3 rounded-full ${tone.dot} shadow-lg ${tone.pulse ? "animate-pulse" : ""
                        }`}
                    />
                  </div>

                  {/* CENTER — total destacado cuando hay orden */}
                  {order && phase !== "sucia" && (
                    <div className="relative z-10 flex flex-col items-center justify-center flex-1">
                      <div
                        className={`tabular-nums text-[clamp(1.5rem,4vw,2.25rem)] font-black tracking-tight ${tone.fg}`}
                      >
                        {bill(Number(order.total))}
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 text-[12px] font-bold text-tx-sec tabular-nums">
                        {itemsCount > 0 && (
                          <span className="inline-flex items-center gap-1">
                            <Utensils size={10} strokeWidth={2.5} />
                            {itemsCount}
                          </span>
                        )}
                        {itemsCount > 0 && elapsed != null && (
                          <span className="text-tx-sec">·</span>
                        )}
                        {elapsed != null && <span>{elapsed} min</span>}
                      </div>
                    </div>
                  )}

                  {/* BOTTOM — status pill */}
                  <div className="relative z-10 flex items-center gap-2 min-w-0">
                    <PhaseIcon
                      size={14}
                      strokeWidth={2.5}
                      className={`shrink-0 ${tone.fg}`}
                    />
                    <span
                      className={`text-[12px] font-semibold truncate ${tone.fg}`}
                    >
                      {PHASE_COPY[phase]}
                    </span>
                    {table.zone && (
                      <>
                        <span className="text-tx-sec shrink-0">·</span>
                        <span className="text-[12px] font-bold text-tx-sec truncate">
                          {table.zone.name}
                        </span>
                      </>
                    )}
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
