"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ShoppingBag, ReceiptText, Boxes, Download, PackagePlus, Tags, Tag, PackageCheck } from "lucide-react";
import api from "@/lib/admin-api";
import { ADMIN_KEYS } from "@/lib/admin-auth";
import { money, num } from "@/lib/admin-format";
import { ActionTile, CardLink, DataCard, EmptyState, LoadError, RefreshButton, RowsLoading, SalesBars, StatCard, StatusBadge } from "@/components/admin/atoms";
import AdminTopbar from "@/components/admin/AdminTopbar";
import { Stock, Thumb } from "@/pos/ui";

type StockRow = { id: string; skuId: string; qty: number; minQty: number; sku: { sku: string; unitOfMeasure?: string | null; product: { name: string; category?: string | null; imageUrl?: string | null } } };
// `lines` viene en GET /sales (include: { lines: true }) con productName y skuCode
// ya desnormalizados — el top de productos sale de ahí, sin pedir el catálogo.
type SaleLine = { skuId: string; skuCode: string; productName: string; quantity: number | string; returnedQty?: number | string; subtotal: number | string };
type Sale = { id: string; folio: string; total: number; returnedTotal?: number | string; status: string; createdAt: string; customerName?: string | null; lines?: SaleLine[] };
const net = (s: Sale) => Number(s.total || 0) - Number(s.returnedTotal || 0);

export default function DashboardPage() {
  const [stock, setStock] = useState<StockRow[]>([]);
  const [sales, setSales] = useState<Sale[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const locationId = typeof window !== "undefined" ? localStorage.getItem(ADMIN_KEYS.locationId) : "";
    const q = locationId ? `?locationId=${encodeURIComponent(locationId)}` : "";
    try {
      // day=today: el backend corta el día en hora de México y trae TODAS las
      // ventas del día (no las primeras 40). Antes se pedía limit=40 y se sumaba
      // en el cliente filtrando por fecha UTC — dos bugs a la vez: el total del
      // día se truncaba a 40 ventas, y "hoy" saltaba a las 18:00 hora local.
      const salesQ = `${q ? `${q}&` : "?"}day=today`;
      const [stk, sal] = await Promise.all([
        api.get<StockRow[]>(`/api/retail/v1/stock${q}`),
        api.get<Sale[]>(`/api/retail/v1/sales${salesQ}`),
      ]);
      setStock(Array.isArray(stk.data) ? stk.data : []);
      setSales(Array.isArray(sal.data) ? sal.data : []);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const refresh = () => load();
    window.addEventListener("locationChanged", refresh);
    return () => window.removeEventListener("locationChanged", refresh);
  }, [load]);

  // `sales` YA viene acotado a hoy (hora de México) desde el backend: aquí solo
  // se separa por estado. No se re-filtra por fecha en el cliente — hacerlo con
  // new Date().toISOString() reintroduciría el corte en UTC que se acaba de quitar.
  const kpi = useMemo(() => {
    const todays = sales.filter((s) => s.status === "COMPLETED" || s.status === "PARTIAL_RETURN");
    const revenue = todays.reduce((n, s) => n + net(s), 0);
    const out = stock.filter((r) => Number(r.qty) <= 0);
    // "Por reabastecer" incluye a los agotados: antes la tarjeta decía "0 bajos"
    // y debajo "9 requieren atención", porque los agotados sin mínimo no contaban.
    const low = stock.filter((r) => Number(r.qty) <= 0 || (Number(r.minQty) > 0 && Number(r.qty) <= Number(r.minQty)));
    return { revenue, tickets: todays.length, low, out, todays };
  }, [sales, stock]);

  // Ventas de hoy por hora: se ve a qué hora se junta la gente. El eje cubre el
  // horario de tienda (8 a 19 h) y se estira si hubo ventas antes o después.
  const series = useMemo(() => {
    // La hora se lee en zona de México, no con getHours() (que usaría la TZ de
    // la PC): así coincide con el corte de día que hizo el backend.
    const mxHour = new Intl.DateTimeFormat("en-US", { timeZone: "America/Mexico_City", hour: "2-digit", hour12: false });
    const byHour = new Map<number, number>();
    for (const s of kpi.todays) {
      const h = parseInt(mxHour.format(new Date(s.createdAt)), 10) % 24;
      byHour.set(h, (byHour.get(h) || 0) + net(s));
    }
    const from = Math.min(8, ...byHour.keys()), to = Math.max(19, ...byHour.keys());
    const name = (h: number) => `${h % 12 || 12} ${h % 24 < 12 ? "am" : "pm"}`;
    return Array.from({ length: to - from + 1 }, (_, i) => ({ label: name(from + i), hint: `${name(from + i)} a ${name(from + i + 1)}`, value: byHour.get(from + i) || 0 }));
  }, [kpi.todays]);

  // Top de HOY desde las líneas de venta (sales ya viene acotado al día). Antes
  // eran 5 prendas fijas — "Camiseta Oversize Negra", "Jean Slim Fit"— que se
  // pintaban igual en una ferretería. En un día sin ventas la tarjeta muestra su
  // estado vacío, coherente con que el resto del panel también es "de hoy".
  const top = useMemo(() => {
    const by = new Map<string, { name: string; sku: string; units: number; total: number }>();
    for (const s of kpi.todays) {
      for (const l of s.lines || []) {
        const k = l.skuId || l.skuCode;
        const cur = by.get(k) || { name: l.productName, sku: l.skuCode, units: 0, total: 0 };
        const kept = Number(l.quantity || 0) - Number(l.returnedQty || 0);
        if (kept <= 0) continue;
        cur.units += kept;
        cur.total += (Number(l.subtotal || 0) * kept) / Number(l.quantity);
        by.set(k, cur);
      }
    }
    return [...by.entries()].map(([id, p]) => ({ id, ...p })).sort((a, b) => b.total - a.total).slice(0, 5);
  }, [kpi.todays]);
  const skus = useMemo(() => new Map(stock.map((r) => [r.skuId, r.sku])), [stock]);
  const time = (iso: string) => new Date(iso).toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit" });

  // Sin datos no se pintan ceros: "$0.00" se leería como que no se vendió.
  if (failed && !loading && !sales.length && !stock.length) return <div className="mx-auto w-full max-w-[1320px]"><AdminTopbar title="Resumen" /><LoadError onRetry={load} /></div>;

  return (
    <div className="mx-auto w-full max-w-[1320px]">
      <AdminTopbar title="Resumen" subtitle={new Date().toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long" }).replace(/^./, (c) => c.toUpperCase())} actions={<RefreshButton onClick={load} loading={loading} />} />
      {failed && <LoadError onRetry={load} />}

      {/* Sin comparativas inventadas ("18.6% vs. ayer"): solo lo que sale de la BD. */}
      <div className="grid grid-cols-2 gap-3 pos:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
        <div className="col-span-2 pos:col-span-1"><StatCard strong icon={ShoppingBag} title="Vendido hoy" value={money(kpi.revenue)} loading={loading} /></div>
        <StatCard icon={ReceiptText} title="Tickets" value={num(kpi.tickets)} loading={loading} />
        <StatCard icon={Tag} title="Ticket promedio" value={money(kpi.tickets ? kpi.revenue / kpi.tickets : 0)} loading={loading} />
        <div className="col-span-2 pos:col-span-1"><StatCard href="/admin/catalogo/?ver=reabastecer" icon={Boxes} tone="orange" title="Por reabastecer" value={num(kpi.low.length)} loading={loading} trend={kpi.out.length ? `${kpi.out.length} sin existencia` : undefined} trendTone="warn" /></div>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 pos:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <DataCard title="Ventas de hoy por hora">
          {loading ? <div className="skel h-[296px]" />
            : kpi.tickets ? <SalesBars data={series} height={296} />
            : <EmptyState icon={ShoppingBag} title="Sin ventas hoy todavía" hint="Aquí verás a qué hora vendes más." />}
        </DataCard>

        <DataCard title="Lo más vendido hoy">
          {loading ? <RowsLoading rows={5} /> : top.length === 0 ? <EmptyState icon={Tag} title="Aún no hay productos" hint="Aparecen con la primera venta del día." /> : (
            <ul className="-my-1">
              {top.map((p) => (
                <li key={p.id} className="flex items-center gap-3 border-t py-2.5 first:border-0" style={{ borderColor: "var(--bd-1)" }}>
                  <Thumb p={{ cat: skus.get(p.id)?.product.category || "", imageUrl: skus.get(p.id)?.product.imageUrl }} size={40} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium text-[var(--tx-hi)]">{p.name}</span>
                    <span className="tnum block text-[13px] text-[var(--tx-mut)]">{num(p.units)} {p.units === 1 ? "vendido" : "vendidos"}</span>
                  </span>
                  <span className="tnum shrink-0 text-[15px] font-semibold text-[var(--tx-hi)]">{money(p.total)}</span>
                </li>
              ))}
            </ul>
          )}
        </DataCard>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 pos:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <DataCard title="Últimas ventas" action={<CardLink href="/admin/ventas">Ver todas</CardLink>}>
          {loading ? <RowsLoading rows={5} /> : sales.length === 0 ? <EmptyState icon={ReceiptText} title="Sin ventas hoy todavía" /> : (
            <ul className="-my-1">
              {sales.slice(0, 5).map((s) => {
                const off = s.status === "CANCELLED" || s.status === "RETURNED";
                return (
                  <li key={s.id} className="flex min-h-[52px] items-center gap-3 border-t py-2 text-[14px] first:border-0" style={{ borderColor: "var(--bd-1)" }}>
                    <span className="w-[74px] shrink-0 text-[var(--tx-mut)]">{time(s.createdAt)}</span>
                    <span className="min-w-0 flex-1 truncate"><b className="font-semibold text-[var(--tx-hi)]">{s.folio}</b><span className="ml-2 text-[var(--tx-mut)]">{s.customerName || "Mostrador"}</span></span>
                    {s.status !== "COMPLETED" && <StatusBadge status={s.status === "CANCELLED" ? "Cancelado" : s.status === "RETURNED" ? "Devuelto" : "Devolución parcial"} />}
                    <span className={"tnum shrink-0 text-[15px] font-semibold " + (off ? "text-[var(--tx-mut)] line-through" : "text-[var(--tx-hi)]")}>{money(off ? s.total : net(s))}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </DataCard>

        <DataCard title="Por reabastecer" action={kpi.low.length > 5 && <CardLink href="/admin/catalogo/?ver=reabastecer">Ver los {num(kpi.low.length)}</CardLink>}>
          {loading ? <RowsLoading rows={5} /> : kpi.low.length === 0 ? <EmptyState icon={PackageCheck} title="Todo surtido" hint="Nada está por debajo de su mínimo." /> : (
            <ul className="-my-1">
              {kpi.low.slice(0, 5).map((r) => (
                <li key={r.id} className="flex items-center gap-3 border-t py-2.5 first:border-0" style={{ borderColor: "var(--bd-1)" }}>
                  <Thumb p={{ cat: r.sku.product.category || "", imageUrl: r.sku.product.imageUrl }} size={40} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium text-[var(--tx-hi)]">{r.sku.product.name}</span>
                    <Stock qty={Number(r.qty)} unit={r.sku.unitOfMeasure || "PZA"} low />
                  </span>
                  {Number(r.minQty) > 0 && <span className="tnum shrink-0 text-[13px] text-[var(--tx-mut)]">mín. {num(r.minQty)}</span>}
                </li>
              ))}
            </ul>
          )}
        </DataCard>
      </div>

      <h2 className="mb-2.5 mt-6 text-[17px] font-bold text-[var(--tx-hi)]" style={{ fontFamily: "var(--font-syne)" }}>Atajos</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <ActionTile icon={PackagePlus} title="Agregar producto" subtitle="Con foto desde el celular" href="/admin/catalogo/?nuevo=" />
        <ActionTile icon={Tags} title="Listas de precio" subtitle="Precios por tipo de cliente" href="/admin/listas" />
        <ActionTile icon={Download} title="Descargar caja" subtitle="Para Windows o Android" href="/admin/descargas" />
      </div>
    </div>
  );
}
