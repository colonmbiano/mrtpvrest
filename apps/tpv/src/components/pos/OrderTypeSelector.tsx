"use client";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight, Bell, Bike, Coins, Globe, LayoutGrid, ListChecks, Loader2, Search, Settings, ShoppingCart, SlidersHorizontal,
  Table2, Wallet, X,
} from "lucide-react";
import { hapticMedium } from "@/lib/haptics";
import { PAY_FILTERS, matchesPayFilter } from "@/lib/paid-order-filters";
import { ORDER_TYPE_ACTION, type OrderTypeId } from "@/lib/orderTypes";
import { money } from "@/lib/format";
import UserBadge from "@/components/UserBadge";
import { TouchButton } from "@/components/ui/TouchButton";
import { ORDER_TYPES, type OpenAccount } from "./accounts/account";
import { AccountRow } from "./accounts/AccountRow";
import { DeliveredPane } from "./accounts/DeliveredPane";
import { useDeliveredUnpaid } from "./accounts/useDeliveredUnpaid";
import { CountBadge, HomeMenu, type HomeMenuItem } from "./accounts/HomeMenu";
import { PaidTicketDialog, type PaidTicketActions } from "./accounts/PaidTicketDialog";
import { SelectionBar, type SelectionActions } from "./accounts/SelectionBar";
import { DATE_PRESETS, DEFAULT_RANGE, rangeFor, usePaidHistory } from "./accounts/usePaidHistory";

export type ExtendedOrderType = OrderTypeId;
export type { OpenAccount };

/**
 * Pantalla de inicio de la caja: empezar una venta a la izquierda y las cuentas a
 * la derecha. Es la ÚNICA lista de cuentas del TPV (abiertas y cobradas).
 *
 * Medida para 960 × 600: una sola barra de filtros y un renglón por cuenta, para
 * que se vean siete sin deslizar. Tocar el renglón abre la cuenta.
 */
interface OrderTypeSelectorProps {
  onSelect: (type: ExtendedOrderType) => void;
  /** Bloquea la terminal y pide PIN: sirve para salir y para cambiar de empleado. */
  onClose?: () => void;
  /** Tipos de pedido que acepta la sucursal. Vacío u omitido = todos. */
  allowedTypes?: OrderTypeId[];
  logoUrl?: string | null;

  mode?: "open" | "paid";
  onModeChange?: (mode: "open" | "paid") => void;
  /** Abiertas o cobradas, según `mode`. */
  openAccounts?: OpenAccount[];
  /** Cuántas hay abiertas, también mientras se ven las cobradas. */
  openCount?: number;
  paidLoading?: boolean;
  /** Meseros: no cobran. */
  hideMoney?: boolean;
  onOpenAccount?: (id: string) => void;
  onReprintAccount?: (id: string) => void;
  onChargeAccount?: (id: string) => void;
  selection?: SelectionActions;
  paidActions?: PaidTicketActions;

  onSales?: () => void;
  onWebOrders?: () => void;
  webOrdersCount?: number;
  onDrivers?: () => void;
  onHub?: () => void;
  onShiftClose?: () => void;
  onExpenses?: () => void;
  onConfigMenu?: () => void;
  onConfig?: () => void;
  onNotifs?: () => void;
  unreadNotifs?: number;
}

type TypeFilter = "ALL" | OrderTypeId;

export default function OrderTypeSelector({
  onSelect, onClose, allowedTypes, logoUrl,
  mode = "open", onModeChange, openAccounts = [], openCount, paidLoading = false, hideMoney = false,
  onOpenAccount, onReprintAccount, onChargeAccount, selection, paidActions,
  onSales, onWebOrders, webOrdersCount = 0, onDrivers, onHub, onShiftClose, onExpenses, onConfigMenu, onConfig,
  onNotifs, unreadNotifs = 0,
}: OrderTypeSelectorProps) {
  const paidMode = mode === "paid";
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("ALL");
  const [payFilter, setPayFilter] = useState("Todos");
  const [range, setRange] = useState(DEFAULT_RANGE);
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[] | null>(null);
  const [detail, setDetail] = useState<OpenAccount | null>(null);
  const [wantsDelivered, setWantsDelivered] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  // El reloj de "hace cuánto" avanza aunque no lleguen pedidos nuevos.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  // La lista de abiertas se renueva con cada aviso del servidor: con ella, esta.
  const delivered = useDeliveredUnpaid(Boolean(onModeChange) && !hideMoney, openAccounts);
  const deliveredMode = wantsDelivered && delivered.orders !== null;

  const history = usePaidHistory(paidMode, search, range);
  const base = paidMode && history.accounts ? history.accounts : openAccounts;

  const types = useMemo(
    () => (allowedTypes?.length ? ORDER_TYPES.filter((t) => allowedTypes.includes(t.id)) : ORDER_TYPES),
    [allowedTypes],
  );

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    // Sin red las fechas se filtran aquí, sobre lo guardado en la tablet.
    const from = paidMode && range.from ? Date.parse(`${range.from}T00:00:00-06:00`) : -Infinity;
    const to = paidMode && range.to ? Date.parse(`${range.to}T23:59:59.999-06:00`) : Infinity;
    return base.filter((a) => {
      if (typeFilter !== "ALL" && a.rawType !== typeFilter) return false;
      if (paidMode) {
        if (!matchesPayFilter(a, payFilter)) return false;
        const at = Date.parse(a.createdAt || "");
        if (at < from || at > to) return false;
      }
      return !q || [a.customerName, a.tableName, a.orderNumber, a.phone, ...(a.items ?? []).map((i) => i.name)]
        .some((text) => text?.toLowerCase().includes(q));
    });
  }, [base, typeFilter, paidMode, payFilter, range, search]);

  const canSelect = !paidMode && !deliveredMode && Boolean(selection?.onMerge || selection?.onAssignDriver || selection?.onSendToKitchen);
  const selecting = canSelect && selectedIds !== null;
  // Una cuenta que otra caja ya cobró deja de estar marcada sola.
  const selected = (selectedIds ?? []).flatMap((id) => openAccounts.find((a) => a.id === id) ?? []);

  const filtered = typeFilter !== "ALL" || search.trim() !== "" || (paidMode && (payFilter !== "Todos" || range.preset !== "31d"));
  const clearFilters = () => {
    setTypeFilter("ALL"); setPayFilter("Todos"); setRange(DEFAULT_RANGE); setSearch(""); setSearchOpen(false);
  };
  const changeMode = (next: "open" | "delivered" | "paid") => {
    setSelectedIds(null); setFiltersOpen(false);
    setWantsDelivered(next === "delivered");
    onModeChange?.(next === "paid" ? "paid" : "open");
  };
  const tab = deliveredMode ? "delivered" : mode;
  const tabs = [
    { key: "open", label: "Abiertas" },
    ...(delivered.orders ? [{ key: "delivered", label: "Entregadas" }] : []),
    { key: "paid", label: "Cobradas" },
  ] as { key: "open" | "delivered" | "paid"; label: string }[];
  const toggleSelected = (id: string) =>
    setSelectedIds((cur) => (cur?.includes(id) ? cur.filter((x) => x !== id) : [...(cur ?? []), id]));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || document.body.dataset.modalOpen) return;
      // Escribiendo un "1" en un campo no se debe abrir una mesa.
      const el = event.target as HTMLElement | null;
      if (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)) return;
      const type = types.find((t) => t.key === event.key);
      if (type) { event.preventDefault(); onSelect(type.id); }
      else if (event.key === "Escape" && onClose) { event.preventDefault(); onClose(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onSelect, types]);

  const menu: HomeMenuItem[] = [
    { label: "Ir a ventas", icon: ShoppingCart, onSelect: onSales },
    { label: "Pedidos web", icon: Globe, onSelect: onWebOrders, badge: webOrdersCount },
    { label: "Repartidores", icon: Bike, onSelect: onDrivers },
    { label: "Corte de caja", icon: Wallet, onSelect: onShiftClose },
    { label: "Gastos y compras", icon: Coins, onSelect: onExpenses },
    { label: "Sucursal", icon: LayoutGrid, onSelect: onHub },
    { label: "Apariencia", icon: SlidersHorizontal, onSelect: onConfigMenu },
    { label: "Panel central", icon: Settings, onSelect: onConfig },
    { label: "Cambiar empleado", icon: ArrowLeftRight, onSelect: onClose },
  ].flatMap((item) => (item.onSelect ? [{ ...item, onSelect: item.onSelect }] : []));

  const rangeLabel = DATE_PRESETS.find((p) => p.key === range.preset)!.label;
  const paidTotal = visible.reduce((sum, a) => sum + a.total, 0);
  const loading = paidMode && visible.length === 0 && (paidLoading || history.searching);

  return (
    <div className="fixed inset-0 z-50 flex flex-col gap-3 overflow-hidden bg-surf-0 p-3 pt-[max(12px,env(safe-area-inset-top))] text-tx-pri">
      <header className="relative z-30 flex shrink-0 items-center gap-3">
        <div className="flex h-[48px] w-[48px] shrink-0 items-center justify-center overflow-hidden rounded-md bg-surf-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- logo del negocio, export estático */}
          {logoUrl ? <img src={logoUrl} alt="" className="h-full w-full object-cover" /> : <Table2 size={22} aria-hidden />}
        </div>
        <h1 className="min-w-0 flex-1 truncate font-display text-[22px] font-bold">Nueva venta</h1>
        <div className="hidden sm:block"><UserBadge /></div>
        {onNotifs && (
          <button
            type="button" onClick={onNotifs}
            aria-label={unreadNotifs > 0 ? `Avisos, ${unreadNotifs} sin leer` : "Avisos"}
            className="relative flex h-[48px] w-[48px] shrink-0 items-center justify-center rounded-md border border-bd-strong bg-surf-1 active:bg-surf-hover"
          >
            <Bell size={20} aria-hidden />
            <span className="absolute -right-1.5 -top-1.5"><CountBadge count={unreadNotifs} /></span>
          </button>
        )}
        <HomeMenu items={menu} />
      </header>

      <main className="flex min-h-0 flex-1 flex-col-reverse gap-3 landscape:flex-row">
        {/* Empezar una venta */}
        <nav aria-label="Empezar una venta" className="flex shrink-0 gap-2 landscape:w-[176px] landscape:flex-col">
          {types.map(({ id, icon: Icon, color, key }) => (
            <button
              key={id}
              type="button"
              onClick={() => onSelect(id)}
              aria-keyshortcuts={key}
              className="relative flex h-[96px] flex-1 touch-manipulation flex-col items-center justify-center gap-2 rounded-lg border border-bd-strong bg-surf-1 px-2 text-[17px] font-bold active:bg-surf-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand)] landscape:h-auto landscape:max-h-[220px]"
            >
              <Icon size={34} strokeWidth={2} style={{ color }} aria-hidden />
              {ORDER_TYPE_ACTION[id]}
            </button>
          ))}
        </nav>

        {/* Las cuentas */}
        <section aria-label={deliveredMode ? "Entregadas sin cobrar" : paidMode ? "Cuentas cobradas" : "Cuentas abiertas"} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 rounded-lg border border-bd bg-surf-1 p-3">
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {onModeChange && !searchOpen && (
              <div className="flex flex-1 gap-1 rounded-md bg-surf-3 p-1 md:flex-none">
                {tabs.map(({ key, label }) => (
                  <button
                    key={key} type="button" aria-pressed={tab === key} onClick={() => changeMode(key)}
                    className={`flex h-[44px] flex-auto items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] px-2 md:flex-none text-[15px] font-semibold ${tab === key ? "bg-tx-pri text-surf-0" : "text-tx-pri active:bg-surf-hover"}`}
                  >
                    {label}
                    {key === "open" && <span className="font-normal tabular-nums">{openCount ?? openAccounts.length}</span>}
                    {key === "delivered" && delivered.orders!.length > 0 && (
                      <span className="flex h-[20px] min-w-[20px] items-center justify-center rounded-full bg-warning px-1 text-[13px] font-bold text-surf-0">{delivered.orders!.length}</span>
                    )}
                  </button>
                ))}
              </div>
            )}
            {!deliveredMode && <>
            <label className={`${searchOpen ? "flex" : "hidden min-[1240px]:flex"} h-[48px] min-w-[180px] flex-1 items-center gap-2 rounded-md border border-bd-strong bg-surf-2 pl-3 focus-within:border-[var(--brand)]`}>
              <Search size={18} className="shrink-0 text-tx-sec" aria-hidden />
              <input
                ref={searchRef} value={search} onChange={(e) => setSearch(e.target.value)}
                aria-label="Buscar cuenta por cliente, folio, mesa o teléfono"
                placeholder={paidMode ? "Cliente, folio o platillo" : "Cliente, mesa o folio"}
                className="h-full min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-tx-sec"
              />
              {history.searching && <Loader2 size={18} className="shrink-0 animate-spin text-tx-sec" aria-label="Buscando" />}
              {(searchOpen || search) && (
                <button
                  type="button" aria-label="Cerrar búsqueda" onClick={() => { setSearch(""); setSearchOpen(false); }}
                  className="flex h-[44px] w-[44px] shrink-0 items-center justify-center text-tx-sec"
                >
                  <X size={20} aria-hidden />
                </button>
              )}
            </label>
            {!searchOpen && (
              <TouchButton
                aria-label="Buscar cuenta"
                onClick={() => { setSearchOpen(true); requestAnimationFrame(() => searchRef.current?.focus()); }}
                className="flex w-[48px] shrink-0 items-center justify-center min-[1240px]:hidden"
              >
                <Search size={20} aria-hidden />
              </TouchButton>
            )}
            {types.length > 1 && (
              <div role="group" aria-label="Tipo de pedido" className={`${searchOpen ? "hidden min-[1240px]:flex" : "flex"} order-last w-full gap-1 md:order-none md:w-auto`}>
                {[{ id: "ALL" as TypeFilter, label: "Todas" }, ...types].map((t) => (
                  <TouchButton key={t.id} selected={typeFilter === t.id} onClick={() => setTypeFilter(t.id)} className="flex-1 px-3 md:flex-none">
                    {t.label}
                  </TouchButton>
                ))}
              </div>
            )}
            <span className="hidden flex-1 md:block min-[1240px]:hidden" />
            {paidMode ? (
              <TouchButton selected={filtersOpen} aria-expanded={filtersOpen} onClick={() => setFiltersOpen((v) => !v)} className="flex items-center gap-2 px-3">
                <SlidersHorizontal size={18} aria-hidden /> Filtros
              </TouchButton>
            ) : canSelect && openAccounts.length > 0 && (
              <TouchButton
                selected={selecting}
                aria-label={selecting ? "Cancelar selección" : "Seleccionar varias cuentas"}
                onClick={() => { hapticMedium(); setSelectedIds(selecting ? null : []); }}
                className="flex min-w-[48px] items-center justify-center gap-2 px-3"
              >
                {selecting ? <X size={18} aria-hidden /> : <ListChecks size={18} aria-hidden />}
                <span className={selecting ? "" : "hidden min-[1240px]:inline"}>{selecting ? "Cancelar" : "Varias"}</span>
              </TouchButton>
            )}
            </>}
          </div>

          {paidMode && filtersOpen && (
            <div className="flex shrink-0 flex-col gap-2 rounded-md bg-surf-3 p-2">
              <div role="group" aria-label="Tipo de pago" className="flex flex-wrap gap-1">
                {PAY_FILTERS.map((p) => (
                  <TouchButton key={p.key} size="sm" selected={payFilter === p.key} onClick={() => setPayFilter(p.key)} className="px-3">{p.label}</TouchButton>
                ))}
              </div>
              <div role="group" aria-label="Fecha de cobro" className="flex flex-wrap gap-1">
                {DATE_PRESETS.map((p) => (
                  <TouchButton key={p.key} size="sm" selected={range.preset === p.key} onClick={() => setRange(rangeFor(p.key))} className="px-3">{p.label}</TouchButton>
                ))}
              </div>
              {range.preset === "custom" && (
                <div className="flex gap-2">
                  {([["from", "Desde"], ["to", "Hasta"]] as const).map(([key, label]) => (
                    <label key={key} className="flex flex-1 items-center gap-2 text-[14px] text-tx-sec">
                      {label}
                      <input
                        type="date" value={range[key]} onChange={(e) => setRange({ ...range, [key]: e.target.value })}
                        className="h-[44px] min-w-0 flex-1 rounded-md border border-bd-strong bg-surf-2 px-2 text-[15px] text-tx-pri"
                      />
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}

          {paidMode && !loading && (
            <p className="flex shrink-0 items-baseline justify-between px-1 text-[14px] text-tx-sec">
              <span>
                {visible.length} {visible.length === 1 ? "cobrada" : "cobradas"} · {rangeLabel.toLowerCase()}
                {payFilter !== "Todos" && ` · ${PAY_FILTERS.find((p) => p.key === payFilter)?.label.toLowerCase()}`}
              </span>
              <b className="text-[16px] text-tx-pri">{money(paidTotal)}</b>
            </p>
          )}

          {deliveredMode ? (
            <DeliveredPane orders={delivered.orders!} onCollect={delivered.collect} onReload={delivered.reload} onPrint={onReprintAccount} />
          ) : loading ? (
            <p role="status" className="flex flex-1 items-center justify-center gap-2 text-[15px] text-tx-sec">
              <Loader2 size={20} className="animate-spin" aria-hidden /> Cargando cobradas…
            </p>
          ) : visible.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center text-[16px] text-tx-sec">
              {filtered ? "Ninguna cuenta coincide con estos filtros" : paidMode ? "Todavía no hay cuentas cobradas" : "No hay cuentas abiertas"}
              {filtered && <TouchButton onClick={clearFilters} className="px-4">Quitar filtros</TouchButton>}
            </div>
          ) : (
            <ul className="-mr-2 min-h-0 flex-1 overflow-y-auto overscroll-contain pr-2">
              {visible.map((a) => (
                <AccountRow
                  key={a.id}
                  account={a}
                  now={now}
                  paid={paidMode}
                  hideMoney={hideMoney}
                  selection={selecting ? selectedIds.indexOf(a.id) : null}
                  onOpen={() => (selecting ? toggleSelected(a.id) : paidMode ? setDetail(a) : onOpenAccount?.(a.id))}
                  onPrint={() => (paidMode ? paidActions?.onReprint : onReprintAccount)?.(a.id)}
                  onCharge={() => onChargeAccount?.(a.id)}
                />
              ))}
            </ul>
          )}

          {selecting && selection && <SelectionBar {...selection} selected={selected} onDone={() => setSelectedIds(null)} />}
        </section>
      </main>

      {detail && <PaidTicketDialog {...paidActions} account={detail} onClose={() => setDetail(null)} />}
    </div>
  );
}
