"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Users, UserPlus, RefreshCcw, Crown, Star, Repeat, Search, type LucideIcon } from "lucide-react";
import AdminTopbar from "@/components/admin/AdminTopbar";
import { DataCard, EmptyState, LoadError, RefreshButton, RowsLoading, ShareBars, StatCard, StatusBadge, TablePagination } from "@/components/admin/atoms";
import { Avatar } from "@/pos/ui";
import { money, num } from "@/lib/admin-format";
import api from "@/lib/admin-api";
import { ADMIN_KEYS } from "@/lib/admin-auth";
import CreditCustomers from "@/components/admin/CreditCustomers";

const PAGE_SIZE = 10;

type RetailSale = {
  id: string;
  folio: string;
  status: string;
  total: number | string;
  returnedTotal?: number | string;
  customerName?: string | null;
  customerPhone?: string | null;
  createdAt: string;
};

type ClientRow = {
  key: string;
  name: string;
  contact: string;
  tickets: number;
  spent: number;
  lastIso: string;
  segment: "VIP" | "Frecuente" | "Nuevo";
};

const segIcon: Record<ClientRow["segment"], LucideIcon> = {
  VIP: Crown,
  Frecuente: Repeat,
  Nuevo: Star,
};

const fmtDate = (iso: string) => {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleDateString("es-MX", {
      day: "2-digit", month: "short", year: "numeric",
    });
  } catch {
    return iso;
  }
};

export default function ClientesPage() {
  const [sales, setSales] = useState<RetailSale[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);

  const load = useCallback(async () => {
    setLoading(true);
    const locationId = typeof window !== "undefined" ? localStorage.getItem(ADMIN_KEYS.locationId) : "";
    const qs = new URLSearchParams({ limit: "200" });
    if (locationId) qs.set("locationId", locationId);
    try {
      const res = await api.get<RetailSale[]>(`/api/retail/v1/sales?${qs.toString()}`);
      setSales(Array.isArray(res.data) ? res.data : []);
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

  const allClients = useMemo<ClientRow[]>(() => {
    const map = new Map<string, { name: string; contact: string; tickets: number; spent: number; lastIso: string }>();
    for (const s of sales) {
      if (s.status !== "COMPLETED" && s.status !== "PARTIAL_RETURN") continue;
      const rawName = (s.customerName || "").trim();
      const rawPhone = (s.customerPhone || "").trim();
      if (!rawName && !rawPhone) continue;
      const key = (rawPhone || rawName).toLowerCase();
      const cur = map.get(key) || {
        name: rawName || rawPhone,
        contact: rawPhone || "Mostrador",
        tickets: 0,
        spent: 0,
        lastIso: s.createdAt,
      };
      cur.tickets += 1;
      cur.spent += Number(s.total || 0) - Number(s.returnedTotal || 0);
      if (s.createdAt > cur.lastIso) cur.lastIso = s.createdAt;
      if (!cur.name && rawName) cur.name = rawName;
      if (cur.contact === "Mostrador" && rawPhone) cur.contact = rawPhone;
      map.set(key, cur);
    }
    return [...map.entries()]
      .map(([key, c]): ClientRow => {
        const segment: ClientRow["segment"] =
          c.tickets >= 4 || c.spent >= 2500 ? "VIP" : c.tickets >= 2 ? "Frecuente" : "Nuevo";
        return { key, ...c, segment };
      })
      .sort((a, b) => b.spent - a.spent);
  }, [sales]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allClients;
    return allClients.filter(
      (c) => c.name.toLowerCase().includes(q) || c.contact.toLowerCase().includes(q),
    );
  }, [allClients, query]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageRows = useMemo(
    () => filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    [filtered, page],
  );

  const kpi = useMemo(() => {
    const total = allClients.length;
    const recurrent = allClients.filter((c) => c.tickets >= 2).length;
    const vip = allClients.filter((c) => c.segment === "VIP").length;
    const nuevos = allClients.filter((c) => c.segment === "Nuevo").length;
    const rate = total > 0 ? Math.round((recurrent / total) * 100) + "%" : "0%";
    return { total, recurrent, vip, nuevos, rate };
  }, [allClients]);

  const segments = useMemo(() => (["VIP", "Frecuente", "Nuevo"] as const).map((label) => {
    const value = allClients.filter((c) => c.segment === label).length;
    return { label, value, text: num(value), icon: segIcon[label] };
  }), [allClients]);

  // Sin datos no se pintan ceros: "$0.00" se leería como que no se vendió.
  if (failed && !loading && !sales.length) return <div className="mx-auto w-full max-w-[1320px]"><AdminTopbar title="Clientes" /><LoadError onRetry={load} /></div>;

  return (
    <div className="mx-auto w-full max-w-[1320px]">
      <AdminTopbar title="Clientes" subtitle="Quién te compra y quién te debe" actions={<RefreshButton onClick={load} loading={loading} />} />
      {failed && <LoadError onRetry={load} />}

      <div className="grid grid-cols-2 gap-3 pos:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
        <StatCard strong icon={Users} title="Clientes con compras" value={num(kpi.total)} loading={loading} />
        <StatCard icon={UserPlus} title="Con una sola compra" value={num(kpi.nuevos)} loading={loading} />
        <StatCard icon={RefreshCcw} title="Volvieron a comprar" value={kpi.rate} loading={loading} />
        <StatCard icon={Crown} tone="orange" title="Clientes VIP" value={num(kpi.vip)} loading={loading} />
      </div>

      <CreditCustomers />

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,2.4fr)_minmax(0,1fr)]">
        <DataCard
          title="Historial de compras"
          action={
            <label className="flex h-11 min-w-0 items-center gap-2 rounded-xl border bg-[var(--surf-1)] px-3" style={{ borderColor: "var(--bd-1)" }}>
              <Search size={17} className="shrink-0 text-[var(--tx-mut)]" />
              <input type="search" aria-label="Buscar cliente en ventas" value={query} onChange={(e) => { setQuery(e.target.value); setPage(1); }} placeholder="Nombre o teléfono" className="min-w-0 flex-1 bg-transparent text-[14px] text-[var(--tx-hi)] outline-none placeholder:text-[var(--tx-dim)]" />
            </label>
          }
        >
          {loading ? (
            <RowsLoading rows={5} />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={Users}
              title={query ? "Sin coincidencias" : "Aún no hay clientes identificados"}
              hint={
                query
                  ? "Prueba con otro nombre o teléfono."
                  : "Cuando captures el nombre o teléfono del cliente al cobrar, aparecerá aquí con lo que te ha comprado."
              }
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left sm:min-w-[620px]">
                  <thead>
                    <tr className="border-b text-[13px] font-medium text-[var(--tx-mut)]" style={{ borderColor: "var(--bd-1)" }}>
                      <th className="py-2.5 pr-3">Cliente</th>
                      <th className="hidden py-2.5 pr-3 sm:table-cell">Contacto</th>
                      <th className="py-2.5 pr-3 text-right sm:pr-6">Compras</th>
                      <th className="hidden py-2.5 pr-3 sm:table-cell">Última compra</th>
                      <th className="py-2.5 text-right sm:pr-6">Total</th>
                      <th className="hidden py-2.5 sm:table-cell">Tipo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pageRows.map((c) => {
                      return (
                        <tr key={c.key} className="border-b text-[14px]" style={{ borderColor: "var(--bd-1)" }}>
                          <td className="py-2.5 pr-3">
                            <div className="flex items-center gap-2.5">
                              <Avatar name={c.name} className="!h-9 !w-9" />
                              <span className="truncate font-semibold text-[var(--tx-hi)]">{c.name}</span>
                            </div>
                          </td>
                          <td className="hidden py-2.5 pr-3 text-[var(--tx-mut)] sm:table-cell">{c.contact}</td>
                          <td className="tnum py-2.5 pr-3 text-right font-medium sm:pr-6 text-[var(--tx-hi)]">{num(c.tickets)}</td>
                          <td className="hidden whitespace-nowrap py-2.5 pr-3 text-[var(--tx-mut)] sm:table-cell">{fmtDate(c.lastIso)}</td>
                          <td className="tnum py-2.5 text-right font-semibold sm:pr-6 text-[var(--tx-hi)]">{money(c.spent)}</td>
                          <td className="hidden py-2.5 sm:table-cell">
                            <StatusBadge status={c.segment} label={c.segment} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <TablePagination
                info={`Mostrando ${(page - 1) * PAGE_SIZE + 1} a ${Math.min(page * PAGE_SIZE, filtered.length)} de ${num(filtered.length)} clientes`}
                page={page}
                totalPages={totalPages}
                onPage={setPage}
              />
            </>
          )}
        </DataCard>

        <DataCard title="Tipo de cliente">
          {loading ? <RowsLoading rows={3} /> : <ShareBars rows={segments} empty="Sin clientes identificados todavía." />}
          <p className="mt-4 text-[13px] text-[var(--tx-mut)]">VIP: 4 compras o más, o desde {money(2500)}. Frecuente: 2 o 3 compras.</p>
        </DataCard>
      </div>
    </div>
  );
}
