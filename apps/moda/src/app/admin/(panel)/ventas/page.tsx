"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ShoppingBag, CalendarRange, Tag, Receipt, RefreshCw, RotateCcw, XCircle, AlertTriangle, X, Banknote, CreditCard, ArrowLeftRight, Gift, HandCoins, type LucideIcon } from "lucide-react";
import AdminTopbar from "@/components/admin/AdminTopbar";
import { DataCard, EmptyState, LoadError, RefreshButton, RowsLoading, SalesBars, ShareBars, StatCard, StatusBadge, TablePagination } from "@/components/admin/atoms";
import { money } from "@/lib/admin-format";
import api from "@/lib/admin-api";
import { ADMIN_KEYS, getAdminUser } from "@/lib/admin-auth";

const ADMIN_ROLES = ["ADMIN", "MANAGER", "OWNER", "SUPER_ADMIN"];
const PAGE_SIZE = 10;

// ── Tipos del backend (parciales) ────────────────────────────────────────────
type SalePayment = { method: string; amount: number | string };
type SaleLine = { quantity: number | string };
type RetailSale = {
  id: string;
  folio: string;
  status: string; // COMPLETED | PARTIAL_RETURN | CANCELLED | RETURNED
  total: number | string;
  returnedTotal?: number | string;
  invoiceStatus?: "REQUESTED" | "ISSUED" | null;
  invoiceUuid?: string | null;
  invoiceData?: Record<string, string> | null;
  customerName?: string | null;
  createdAt: string;
  payments?: SalePayment[];
  lines?: SaleLine[];
};

// ── Etiquetas ─────────────────────────────────────────────────────────────────
const METHOD_LABEL: Record<string, string> = {
  CASH: "Efectivo", CARD_PRESENT: "Tarjeta", TRANSFER: "Transferencia", COURTESY: "Cortesía", CREDIT: "Crédito",
};
const METHOD_ICON: Record<string, LucideIcon> = { CASH: Banknote, CARD_PRESENT: CreditCard, TRANSFER: ArrowLeftRight, COURTESY: Gift, CREDIT: HandCoins };
const STATUS_LABEL: Record<string, string> = {
  COMPLETED: "Completado", PARTIAL_RETURN: "Devolución parcial", CANCELLED: "Cancelado", RETURNED: "Devuelto",
};
// El color de estado es el mismo de la etiqueta en la tabla.
const STATUS_COLOR: Record<string, string> = {
  COMPLETED: "var(--ok)", PARTIAL_RETURN: "var(--warn)", CANCELLED: "var(--err)", RETURNED: "var(--purple)",
};

const num = (v: number | string | null | undefined) => Number(v || 0);
/** Lo que vale la venta hoy, ya sin lo devuelto. */
const net = (s: RetailSale) => num(s.total) - num(s.returnedTotal);
// Día natural (YYYY-MM-DD) en hora de México, NO el slice(0,10) del ISO (que es
// UTC). Una venta de las 19:00 en México cae a las 01:00 UTC del día siguiente:
// con el slice UTC se agrupaba en "mañana" y "ventas de hoy" perdía la tarde.
// formatToParts (no toLocaleDateString ni en-CA) para no depender del orden que
// el locale imponga a los componentes. Mismo enfoque que dayRange.js del backend.
const MX_DATE = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit",
});
const dayKey = (iso: string) => {
  if (!iso) return "";
  try {
    const p: Record<string, string> = {};
    for (const { type, value } of MX_DATE.formatToParts(new Date(iso))) p[type] = value;
    return `${p.year}-${p.month}-${p.day}`;
  } catch { return (iso || "").slice(0, 10); }
};
const fmtDate = (iso: string) => {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("es-MX", {
      day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
    });
  } catch { return iso; }
};
const fmtDayLabel = (key: string) => {
  try {
    return new Date(`${key}T12:00:00`).toLocaleDateString("es-MX", { day: "numeric", month: "short" });
  } catch { return key; }
};
const methodOf = (s: RetailSale): string => {
  const pos = (s.payments || []).filter((p) => num(p.amount) > 0);
  if (pos.length === 0) return "—";
  const methods = [...new Set(pos.map((p) => p.method))];
  return methods.length === 1 ? METHOD_LABEL[methods[0]] || methods[0] : "Mixto";
};

// ── Modal de cancelar / devolver ──────────────────────────────────────────────
function ReverseModal({ sale, action, onClose, onDone }: {
  sale: RetailSale; action: "cancel" | "return"; onClose: () => void; onDone: () => void;
}) {
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const isCancel = action === "cancel";

  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      await api.post(`/api/retail/v1/sales/${sale.id}/${action}`, { notes: notes.trim() || undefined });
      onDone();
    } catch (e) {
      const msg = (e as { message?: string })?.message || "No se pudo completar la operación.";
      setErr(msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] grid place-items-center p-4">
      <div className="absolute inset-0 bg-black/50" onClick={busy ? undefined : onClose} />
      <div className="relative w-full max-w-md rounded-[18px] border bg-[var(--surf-1)] p-5" style={{ borderColor: "var(--bd-1)", boxShadow: "var(--shadow-card)" }}>
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full" style={{ background: isCancel ? "var(--err-soft)" : "var(--purple-soft)", color: isCancel ? "var(--err)" : "var(--purple)" }}>
            {isCancel ? <XCircle size={20} /> : <RotateCcw size={20} />}
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-[16px] font-bold text-[var(--tx-hi)]">{isCancel ? "Cancelar venta" : "Devolver venta"}</h3>
            <p className="mt-0.5 text-[13px] text-[var(--tx-mut)]">
              Folio <span className="font-semibold text-[var(--tx-hi)]">{sale.folio}</span> · {money(net(sale))}
            </p>
          </div>
          <button type="button" onClick={busy ? undefined : onClose} className="grid h-11 w-11 place-items-center rounded-xl text-[var(--tx-mut)] hover:bg-[var(--surf-2)]" aria-label="Cerrar"><X size={18} /></button>
        </div>

        <div className="mt-4 flex items-start gap-2 rounded-xl border px-3 py-2.5 text-[12px]" style={{ borderColor: "var(--warn-soft)", background: "var(--warn-soft)", color: "var(--warn)" }}>
          <AlertTriangle size={15} className="mt-0.5 shrink-0" />
          <span>{isCancel
            ? "Se repone el stock de los artículos y se registra el reembolso de cada pago. Esta acción no se puede deshacer."
            : "Se reingresa el stock de los artículos y se asienta la devolución del dinero. Esta acción no se puede deshacer."}</span>
        </div>

        <label className="mt-4 block text-[12px] font-semibold text-[var(--tx-mut)]">Motivo (opcional)</label>
        <textarea
          value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} disabled={busy}
          placeholder={isCancel ? "Ej. error de captura, cliente canceló…" : "Ej. variante equivocada, artículo con defecto…"}
          className="mt-1.5 w-full resize-none rounded-xl border bg-[var(--surf-1)] px-3 py-2 text-[13px] text-[var(--tx-hi)] outline-none focus:border-[var(--brand-primary)]"
          style={{ borderColor: "var(--bd-1)" }}
        />

        {err && <p className="mt-3 rounded-xl px-3 py-2 text-[12px] font-semibold" style={{ background: "var(--err-soft)", color: "var(--err)" }}>{err}</p>}

        <div className="mt-5 flex gap-2">
          <button type="button" onClick={busy ? undefined : onClose} className="h-11 flex-1 rounded-xl border text-[14px] font-semibold text-[var(--tx-mut)] disabled:opacity-50" style={{ borderColor: "var(--bd-1)" }} disabled={busy}>Volver</button>
          <button type="button" onClick={submit} disabled={busy} className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl text-[14px] font-bold text-white disabled:opacity-60" style={{ background: isCancel ? "var(--err)" : "var(--purple)" }}>
            {busy ? <RefreshCw size={16} className="animate-spin" /> : (isCancel ? <XCircle size={16} /> : <RotateCcw size={16} />)}
            {busy ? "Procesando…" : (isCancel ? "Cancelar venta" : "Devolver venta")}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Facturas por emitir ───────────────────────────────────────────────────────
// La caja junta los datos fiscales; el timbrado se hace en el portal del SAT o del
// contador, y aquí se guarda el folio fiscal para cerrar la solicitud.
const FISCAL_LABEL: Array<[string, string]> = [["rfc", "RFC"], ["legalName", "Razón social"], ["taxRegime", "Régimen"], ["postalCode", "C.P."], ["cfdiUse", "Uso"], ["email", "Correo"]];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function PendingInvoices({ sales, onDone }: { sales: RetailSale[]; onDone: () => void }) {
  const [uuid, setUuid] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const save = async (id: string) => {
    setBusy(id); setErr("");
    try { await api.put(`/api/retail/v1/sales/${id}/invoice`, { uuid: uuid[id].trim() }); onDone(); }
    catch (e) { setErr((e as { message?: string })?.message || "No se pudo guardar el folio fiscal."); }
    finally { setBusy(""); }
  };
  return (
    <DataCard title={`Facturas por emitir (${sales.length})`} className="mt-4">
      <p className="mb-3 text-[13px] text-[var(--tx-mut)]">Emítelas en tu portal de facturación y guarda aquí el folio fiscal (UUID).</p>
      {err && <p role="alert" className="mb-3 rounded-xl px-3 py-2 text-[13px] font-semibold" style={{ background: "var(--err-soft)", color: "var(--err)" }}>{err}</p>}
      <ul className="space-y-3">
        {sales.map((s) => (
          <li key={s.id} className="rounded-xl border p-3" style={{ borderColor: "var(--bd-1)" }}>
            <div className="flex flex-wrap justify-between gap-2 text-[13px]"><span className="font-bold text-[var(--tx-hi)]">{s.folio} · {money(net(s))}</span><span className="text-[var(--tx-mut)]">{fmtDate(s.createdAt)}</span></div>
            <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
              {FISCAL_LABEL.filter(([k]) => s.invoiceData?.[k]).map(([k, label]) => <div key={k} className="flex gap-1.5"><dt className="text-[var(--tx-mut)]">{label}</dt><dd className="font-semibold text-[var(--tx-hi)]">{s.invoiceData?.[k]}</dd></div>)}
            </dl>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <input aria-label={`Folio fiscal de ${s.folio}`} value={uuid[s.id] || ""} onChange={(e) => setUuid({ ...uuid, [s.id]: e.target.value })} placeholder="Folio fiscal (UUID)" className="h-11 min-w-[260px] flex-1 rounded-xl border bg-[var(--surf-1)] px-3 font-mono text-[13px] text-[var(--tx-hi)] outline-none focus:border-[var(--brand-primary)]" style={{ borderColor: "var(--bd-1)" }} />
              <button type="button" disabled={busy !== "" || !UUID.test((uuid[s.id] || "").trim())} onClick={() => save(s.id)} className="h-11 rounded-xl px-4 text-[13px] font-bold text-white disabled:opacity-50" style={{ background: "var(--brand-primary)" }}>{busy === s.id ? "Guardando…" : "Marcar como facturada"}</button>
            </div>
          </li>
        ))}
      </ul>
    </DataCard>
  );
}

export default function VentasPage() {
  const [sales, setSales] = useState<RetailSale[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState(1);
  const [modal, setModal] = useState<{ sale: RetailSale; action: "cancel" | "return" } | null>(null);

  const canReverse = useMemo(() => {
    const role = (getAdminUser()?.role || "").toUpperCase();
    return !role || ADMIN_ROLES.includes(role);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    const locationId = typeof window !== "undefined" ? localStorage.getItem(ADMIN_KEYS.locationId) : "";
    const q = locationId ? `?locationId=${encodeURIComponent(locationId)}&limit=200` : "?limit=200";
    try {
      const res = await api.get<RetailSale[]>(`/api/retail/v1/sales${q}`);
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

  // ── Derivados (todo de ventas reales) ──────────────────────────────────────
  const d = useMemo(() => {
    const completed = sales.filter((s) => s.status === "COMPLETED" || s.status === "PARTIAL_RETURN");
    // "hoy" en hora de México, con el mismo dayKey que agrupa las ventas — antes
    // era toISOString().slice(0,10), es decir el día UTC, que no coincide con el
    // día local y desfasaba "ventas de hoy" contra la serie diaria.
    const today = dayKey(new Date().toISOString());

    const ventasHoy = completed.filter((s) => dayKey(s.createdAt) === today).reduce((n, s) => n + net(s), 0);
    const ventasPeriodo = completed.reduce((n, s) => n + net(s), 0);
    const pedidos = completed.length;
    const ticketProm = pedidos ? ventasPeriodo / pedidos : 0;

    // Por día, hasta 14 días corridos: un día sin ventas se ve vacío, no se salta.
    const byDay = new Map<string, number>();
    for (const s of completed) {
      const k = dayKey(s.createdAt);
      byDay.set(k, (byDay.get(k) || 0) + net(s));
    }
    const first = [...byDay.keys()].sort()[0] || today;
    const series: Array<{ label: string; value: number }> = [];
    for (let i = 0; i < 14; i++) {
      const k = new Date(Date.parse(`${today}T12:00:00Z`) - i * 864e5).toISOString().slice(0, 10);
      // Con 200 ventas la lista viene cortada: lo anterior no es cero, no se sabe.
      if (k < first && (i >= 7 || sales.length >= 200)) break;
      series.unshift({ label: fmtDayLabel(k), value: byDay.get(k) || 0 });
    }

    // Por forma de pago.
    const byMethod = new Map<string, number>();
    for (const s of completed) for (const p of s.payments || []) {
      // Los reembolsos son pagos en negativo: restan de su método.
      byMethod.set(p.method, (byMethod.get(p.method) || 0) + num(p.amount));
    }
    for (const [m, amount] of byMethod) if (amount <= 0) byMethod.delete(m);
    const methods = [...byMethod.entries()].sort((a, b) => b[1] - a[1]).map(([m, value]) => ({ label: METHOD_LABEL[m] || m, value, icon: METHOD_ICON[m] }));

    const byStatus = new Map<string, number>();
    for (const s of sales) byStatus.set(s.status, (byStatus.get(s.status) || 0) + 1);
    const statuses = ["COMPLETED", "PARTIAL_RETURN", "CANCELLED", "RETURNED"]
      .filter((st) => byStatus.has(st))
      .map((st) => ({ label: STATUS_LABEL[st], value: byStatus.get(st) || 0, text: String(byStatus.get(st) || 0), color: STATUS_COLOR[st] }));

    return { ventasHoy, ventasPeriodo, pedidos, ticketProm, series, methods, statuses };
  }, [sales]);

  // Aparte de las 200 de arriba: una factura pendiente no debe perderse por vieja.
  const [toInvoice, setToInvoice] = useState<RetailSale[]>([]);
  const loadInvoices = useCallback(() => {
    const locationId = localStorage.getItem(ADMIN_KEYS.locationId);
    const qs = new URLSearchParams({ invoice: "REQUESTED", limit: "200" });
    if (locationId) qs.set("locationId", locationId);
    api.get<RetailSale[]>(`/api/retail/v1/sales?${qs}`).then((r) => setToInvoice(Array.isArray(r.data) ? r.data : [])).catch(() => setToInvoice([]));
  }, []);
  useEffect(() => { loadInvoices(); window.addEventListener("locationChanged", loadInvoices); return () => window.removeEventListener("locationChanged", loadInvoices); }, [loadInvoices]);

  const totalPages = Math.max(1, Math.ceil(sales.length / PAGE_SIZE));
  const pageSafe = Math.min(page, totalPages);
  const pageRows = sales.slice((pageSafe - 1) * PAGE_SIZE, pageSafe * PAGE_SIZE);

  // Sin datos no se pintan ceros: "$0.00" se leería como que no se vendió.
  if (failed && !loading && !sales.length) return <div className="mx-auto w-full max-w-[1320px]"><AdminTopbar title="Ventas" /><LoadError onRetry={load} /></div>;

  return (
    <div className="mx-auto w-full max-w-[1320px]">
      <AdminTopbar title="Ventas" subtitle="Las últimas 200 ventas de esta sucursal" actions={<RefreshButton onClick={load} loading={loading} />} />
      {failed && <LoadError onRetry={load} />}

      <div className="grid grid-cols-2 gap-3 pos:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
        <StatCard strong icon={ShoppingBag} title="Vendido hoy" value={money(d.ventasHoy)} loading={loading} />
        <StatCard icon={CalendarRange} title="Últimas 200 ventas" value={money(d.ventasPeriodo)} loading={loading} />
        <StatCard icon={Tag} title="Ticket promedio" value={money(d.ticketProm)} loading={loading} />
        <StatCard icon={Receipt} title="Ventas cobradas" value={String(d.pedidos)} loading={loading} />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <DataCard title="Ventas por día" className="md:col-span-2 xl:col-span-1">
          {loading ? <div className="skel h-[230px]" /> : d.pedidos ? <SalesBars data={d.series} height={230} /> : <EmptyState icon={ShoppingBag} title="Aún no hay ventas" />}
        </DataCard>
        <DataCard title="Formas de pago">{loading ? <RowsLoading rows={3} /> : <ShareBars rows={d.methods} />}</DataCard>
        <DataCard title="Estado de las ventas">{loading ? <RowsLoading rows={3} /> : <ShareBars rows={d.statuses} />}</DataCard>
      </div>

      {toInvoice.length > 0 && <PendingInvoices sales={toInvoice} onDone={loadInvoices} />}

      <DataCard title="Todas las ventas" className="mt-4">
        {loading && !sales.length ? <RowsLoading rows={6} /> : !loading && sales.length === 0 ? (
          <EmptyState icon={ShoppingBag} title="Sin ventas registradas" hint="Las ventas cobradas en la caja MRTPV Retail aparecerán aquí." />
        ) : (
          <>
            {/* Teléfono: cada venta en dos renglones, sin deslizar de lado. */}
            <ul className="md:hidden">
              {pageRows.map((o) => {
                const open = o.status === "COMPLETED" || o.status === "PARTIAL_RETURN";
                return (
                  <li key={o.id} className="border-t py-3 first:border-0" style={{ borderColor: "var(--bd-1)" }}>
                    <div className="flex items-center gap-2 text-[15px]"><b className="font-semibold text-[var(--tx-hi)]">{o.folio}</b>{o.status !== "COMPLETED" && <StatusBadge status={STATUS_LABEL[o.status] || o.status} />}<span className={"tnum ml-auto font-semibold " + (open ? "text-[var(--tx-hi)]" : "text-[var(--tx-mut)] line-through")}>{money(open ? net(o) : num(o.total))}</span></div>
                    <div className="mt-0.5 text-[13px] text-[var(--tx-mut)]">{fmtDate(o.createdAt)} · {methodOf(o)} · {o.customerName || "Público general"}</div>
                    {canReverse && open && (
                      <div className="mt-2 flex gap-2">
                        <button type="button" onClick={() => setModal({ sale: o, action: "return" })} className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border text-[14px] font-semibold text-[var(--purple)]" style={{ borderColor: "var(--bd-1)" }}><RotateCcw size={15} /> Devolver</button>
                        {o.status === "COMPLETED" && <button type="button" onClick={() => setModal({ sale: o, action: "cancel" })} className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border text-[14px] font-semibold text-[var(--err)]" style={{ borderColor: "var(--bd-1)" }}><XCircle size={15} /> Cancelar</button>}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[760px] text-left">
                <thead>
                  <tr className="border-b text-[13px] font-medium text-[var(--tx-mut)]" style={{ borderColor: "var(--bd-1)" }}>
                    <th className="py-2.5 pr-3">Folio</th><th className="py-2.5 pr-3">Cliente</th><th className="py-2.5 pr-3">Fecha</th><th className="py-2.5 pr-6 text-right">Total</th><th className="py-2.5 pr-3">Pago</th><th className="py-2.5 pr-3">Estado</th>
                    {canReverse && <th className="py-2.5 text-right">Acciones</th>}
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map((o) => (
                    <tr key={o.id} className="border-b text-[14px]" style={{ borderColor: "var(--bd-1)" }}>
                      <td className="tnum py-3 pr-3 font-semibold text-[var(--tx-hi)]">{o.folio}</td>
                      <td className="py-3 pr-3 text-[var(--tx-hi)]">{o.customerName || "Público general"}</td>
                      <td className="py-3 pr-3 whitespace-nowrap text-[var(--tx-mut)]">{fmtDate(o.createdAt)}</td>
                      <td className="tnum py-3 pr-6 text-right font-semibold text-[var(--tx-hi)]">{money(num(o.total))}{o.status === "PARTIAL_RETURN" && <span className="block text-[12px] font-medium text-[var(--tx-mut)]">queda {money(net(o))}</span>}</td>
                      <td className="py-3 pr-3 text-[var(--tx-mut)]">{methodOf(o)}</td>
                      <td className="py-3 pr-3"><StatusBadge status={STATUS_LABEL[o.status] || o.status} /></td>
                      {canReverse && (
                        <td className="py-3 text-right">
                          {o.status === "COMPLETED" || o.status === "PARTIAL_RETURN" ? (
                            <div className="inline-flex gap-1.5">
                              <button type="button" onClick={() => setModal({ sale: o, action: "return" })} className="inline-flex h-10 items-center gap-1.5 rounded-xl border px-3 text-[13px] font-semibold text-[var(--purple)] hover:bg-[var(--purple-soft)]" style={{ borderColor: "var(--bd-1)" }}><RotateCcw size={13} /> Devolver</button>
                              {o.status === "COMPLETED" && <button type="button" onClick={() => setModal({ sale: o, action: "cancel" })} className="inline-flex h-10 items-center gap-1.5 rounded-xl border px-3 text-[13px] font-semibold text-[var(--err)] hover:bg-[var(--err-soft)]" style={{ borderColor: "var(--bd-1)" }}><XCircle size={13} /> Cancelar</button>}
                            </div>
                          ) : (
                            <span className="text-[12px] text-[var(--tx-dim)]">—</span>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <TablePagination
              info={`Mostrando ${sales.length ? (pageSafe - 1) * PAGE_SIZE + 1 : 0} a ${Math.min(pageSafe * PAGE_SIZE, sales.length)} de ${sales.length} ventas`}
              page={pageSafe} totalPages={totalPages} onPage={setPage}
            />
          </>
        )}
      </DataCard>

      {modal && (
        <ReverseModal
          sale={modal.sale}
          action={modal.action}
          onClose={() => setModal(null)}
          onDone={() => { setModal(null); load(); }}
        />
      )}
    </div>
  );
}
