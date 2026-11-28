"use client";
import { useEffect, useState } from "react";
import {
  RotateCw, BellRing, Scissors, Bike, ListChecks, Banknote, X,
  TrendingUp, TrendingDown, Fuel, ShoppingCart, ArrowUpRight, StickyNote,
  CheckCircle2, Wallet, type LucideIcon,
} from "lucide-react";
import api from "@/lib/api";
import {
  PageShell, PageHeader, Card, StatTile, Pill, IconBadge, Avatar,
  Button, EmptyState, Modal, Textarea, useToast,
} from "@/components/ds";
import { PayoutApprovalModal } from "./PayoutApprovalModal";

export default function CajaRepartidoresPage() {
  const toast = useToast();
  const [summary, setSummary]   = useState<any[]>([]);
  const [cuts, setCuts]         = useState<any[]>([]);
  const [requests, setRequests] = useState<any[]>([]);
  const [pending, setPending]   = useState<any[]>([]);
  const [payouts, setPayouts]   = useState<any[]>([]);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [selected, setSelected] = useState<any>(null);
  const [movements, setMovements] = useState<any[]>([]);
  const [movSummary, setMovSummary] = useState<any>(null);
  const [loading, setLoading]   = useState(true);
  const [cuttingId, setCuttingId] = useState<string | null>(null);
  const [cutNotes, setCutNotes] = useState("");
  const [countedCash, setCountedCash] = useState("");
  const [differenceReason, setDifferenceReason] = useState("");
  const [showCutModal, setShowCutModal] = useState<any>(null);
  const [showFloatModal, setShowFloatModal] = useState<any>(null);
  const [floatAmount, setFloatAmount] = useState("");
  const [floatSource, setFloatSource] = useState<"CAJA" | "EXTERNO">("CAJA");
  const [floatPurpose, setFloatPurpose] = useState<"CAMBIO" | "COMPRAS">("CAMBIO");
  const [floatBusy, setFloatBusy] = useState(false);
  const [selectedPayout, setSelectedPayout] = useState<any>(null);
  const [mpMovements, setMpMovements] = useState<any[]>([]);
  const [mpOpen, setMpOpen] = useState(false);
  const [mpLoading, setMpLoading] = useState(false);
  const [mpAutoBusy, setMpAutoBusy] = useState(false);

  async function fetchMpMovements() {
    setMpLoading(true);
    try {
      const { data } = await api.get("/api/driver-cash/mercadopago/movements?limit=30");
      setMpMovements(Array.isArray(data?.movements) ? data.movements : []);
      setMpOpen(true);
    } catch (err: any) {
      toast.error(err.response?.data?.error || "No se pudo consultar Mercado Pago");
    } finally {
      setMpLoading(false);
    }
  }

  async function doMpAutoVerify() {
    setMpAutoBusy(true);
    try {
      const { data } = await api.post("/api/driver-cash/mercadopago/auto-verify", {});
      const count = Number(data?.verifiedCount || 0);
      if (count > 0) {
        toast.success(`Se verificaron automáticamente ${count} pedido(s) contra Mercado Pago`);
      } else {
        toast.success("Sin coincidencias nuevas pendientes en Mercado Pago");
      }
      await fetchAll();
      if (mpOpen) await fetchMpMovements();
    } catch (err: any) {
      toast.error(err.response?.data?.error || "No se pudo auto-verificar con Mercado Pago");
    } finally {
      setMpAutoBusy(false);
    }
  }

  async function fetchAll() {
    setLoading(true);
    try {
      const [s, c, r, p, payoutsRes] = await Promise.all([
        api.get("/api/driver-cash/summary/today"),
        api.get("/api/driver-cash/cuts"),
        api.get("/api/driver-cash/shift-requests"),
        api.get("/api/driver-cash/pending-collection"),
        api.get("/api/marketplace/payouts").catch(() => ({ data: [] })),
      ]);
      setSummary(s.data);
      setCuts(c.data);
      setRequests(r.data);
      setPending(p.data);
      setPayouts(payoutsRes.data);
    } catch {} finally { setLoading(false); }
  }

  async function fetchPending() {
    try {
      const { data } = await api.get("/api/driver-cash/pending-collection");
      setPending(data);
    } catch {}
  }

  async function doConfirmCash(order: any) {
    setConfirmingId(order.id);
    try {
      // Una "transferencia pendiente" se liquida como TRANSFER (no como
      // efectivo): no entra al arqueo del repartidor ni abre el cajón.
      const method = order.paymentMethod === "TRANSFER" ? "TRANSFER" : "CASH";
      await api.put(`/api/orders/${order.id}/confirm-cash`, { paymentMethod: method });
      setPending((prev) => prev.filter((o) => o.id !== order.id));
      fetchAll();
    } catch (err: any) { toast.error(err.response?.data?.error || "Error al confirmar el cobro"); }
    finally { setConfirmingId(null); }
  }

  async function fetchDriverMovements(driverId: string) {
    try {
      const { data } = await api.get(`/api/driver-cash/${driverId}/movements`);
      setMovements(data.movements || []);
      setMovSummary(data.summary || {});
    } catch {}
  }

  async function fetchRequests() {
    try {
      const { data } = await api.get("/api/driver-cash/shift-requests");
      setRequests(data);
    } catch {}
  }

  useEffect(() => {
    fetchAll();
    // Sondeo ligero: el repartidor avisa el cierre y marca entregas desde su
    // app, y aquí aparecen sin tener que refrescar la página manualmente.
    const t = setInterval(() => { fetchRequests(); fetchPending(); }, 20000);
    return () => clearInterval(t);
  }, []);

  async function doCut(driver: any) {
    setCuttingId(driver.id);
    try {
      if (countedCash.trim() === "" || !Number.isFinite(Number(countedCash)) || Number(countedCash) < 0) {
        toast.error("Captura el efectivo recibido."); return;
      }
      await api.post(`/api/driver-cash/${driver.id}/cut`, { notes: cutNotes, countedCash: Number(countedCash), differenceReason });
      setShowCutModal(null); setCutNotes(""); setCountedCash(""); setDifferenceReason("");
      fetchAll();
      toast.success(`Corte de caja realizado para ${driver.name}`);
    } catch (err: any) { toast.error(err.response?.data?.error || "Error"); }
    finally { setCuttingId(null); }
  }

  async function doAssignFloat(driver: any) {
    const n = Number(floatAmount);
    if (floatBusy || !Number.isFinite(n) || !(n > 0) || n > 50000) return;
    setFloatBusy(true);
    try {
      await api.post(`/api/driver-cash/${driver.id}/float`, { amount: n, source: floatSource, purpose: floatPurpose });
      setShowFloatModal(null); setFloatAmount("");
      setFloatSource("CAJA"); setFloatPurpose("CAMBIO");
      fetchAll();
      toast.success(`Fondo asignado a ${driver.name}: $${n.toFixed(2)}`);
    } catch (err: any) { toast.error(err.response?.data?.error || "Error"); }
    finally { setFloatBusy(false); }
  }

  async function doApprovePayout(payoutId: string, paymentReference: string) {
    try {
      await api.post(`/api/marketplace/payouts/${payoutId}/approve`, {
        paymentReference,
        confirmPaid: true,
      }, {
        headers: { "Idempotency-Key": `approve-${payoutId}-${Date.now()}` },
      });
      setSelectedPayout(null);
      fetchAll();
    } catch (err: any) {
      throw err;
    }
  }

  async function doRejectPayout(payoutId: string, reason: string) {
    try {
      await api.post(`/api/marketplace/payouts/${payoutId}/reject`, {
        reason,
      });
      setSelectedPayout(null);
      fetchAll();
    } catch (err: any) {
      throw err;
    }
  }

  const totalIncome  = summary.reduce((s, d) => s + d.income, 0);
  const totalExpense = summary.reduce((s, d) => s + d.expense, 0);
  const totalBalance = summary.reduce((s, d) => s + ((d.float || 0) + d.income - d.expense - (d.returned || 0)), 0);

  function initials(name: string) {
    return (name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";
  }

  function movementIcon(m: any): LucideIcon {
    if (m.type === "FLOAT") return Banknote;
    if (m.category === "DELIVERY") return Bike;
    if (m.category === "GASOLINE") return Fuel;
    if (m.category === "EMERGENCY_PURCHASE") return ShoppingCart;
    if (m.category === "RETIRO") return ArrowUpRight;
    return StickyNote;
  }

  return (
    <PageShell>
      <PageHeader
        eyebrow="Caja & Turnos"
        title="Caja Repartidores"
        subtitle="Control de efectivo en tiempo real y conciliación Mercado Pago"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" disabled={mpAutoBusy} onClick={doMpAutoVerify}>
              {mpAutoBusy ? "Verificando MP…" : "⚡ Auto-conciliar MP"}
            </Button>
            <Button variant="secondary" disabled={mpLoading} onClick={() => (mpOpen ? setMpOpen(false) : void fetchMpMovements())}>
              {mpLoading ? "Consultando…" : mpOpen ? "Ocultar SPEI / Point MP" : "💳 Ver cobros Mercado Pago"}
            </Button>
            <Button variant="secondary" icon={RotateCw} onClick={fetchAll}>Actualizar</Button>
          </div>
        }
      />

      {/* mobile actions */}
      <div className="mb-4 flex flex-col gap-2 md:hidden">
        <Button variant="secondary" full disabled={mpAutoBusy} onClick={doMpAutoVerify}>
          {mpAutoBusy ? "Verificando MP…" : "⚡ Auto-conciliar con Mercado Pago"}
        </Button>
        <Button variant="secondary" full disabled={mpLoading} onClick={() => (mpOpen ? setMpOpen(false) : void fetchMpMovements())}>
          {mpLoading ? "Consultando…" : mpOpen ? "Ocultar SPEI / Point MP" : "💳 Ver cobros Mercado Pago"}
        </Button>
        <Button variant="secondary" full icon={RotateCw} onClick={fetchAll}>Actualizar</Button>
      </div>

      {mpOpen && (
        <Card className="mb-6 overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3 font-display font-bold text-tx-hi" style={{ borderBottom: "1px solid var(--bd-1)", background: "var(--surf-2)" }}>
            <span>💳 Cobros en tiempo real — Mercado Pago (SPEI CLABE & Terminal Point)</span>
            <button type="button" onClick={() => setMpOpen(false)} aria-label="Cerrar" className="grid h-8 w-8 place-items-center rounded-ds-md text-tx-mut">
              <X size={15} />
            </button>
          </div>
          {mpMovements.length === 0 ? (
            <div className="py-6 text-center text-sm text-tx-mut">Sin movimientos recientes en Mercado Pago.</div>
          ) : (
            <div className="max-h-80 overflow-y-auto">
              {mpMovements.map((m: any) => (
                <div key={m.id} className="flex items-center justify-between gap-3 px-5 py-3" style={{ borderBottom: "1px solid var(--bd-1)" }}>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-sm font-bold text-tx">
                      <span>{m.channel === "SPEI" ? "🏦 Transferencia SPEI" : m.channel === "POINT" ? "💳 Terminal Point" : "🌐 Checkout Online"}</span>
                      <span style={{ color: "var(--ok)" }}>${Number(m.amount || 0).toFixed(2)}</span>
                    </div>
                    <div className="truncate font-mono text-[11px] text-tx-mut">
                      {m.referenceText}
                      {m.dateApproved ? ` · ${new Date(m.dateApproved).toLocaleString("es-MX", { timeZone: "America/Mexico_City", dateStyle: "short", timeStyle: "short" })}` : ""}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    {m.alreadyVerifiedOrder ? (
                      <Pill tone="ok">✓ Verificado en #{m.alreadyVerifiedOrder.orderNumber}</Pill>
                    ) : m.suggestedOrder ? (
                      <Pill tone="warn">⚡ Coincide con #{m.suggestedOrder.orderNumber}</Pill>
                    ) : (
                      <Pill tone="neutral">{m.status === "approved" ? "Acreditado en MP" : m.status}</Pill>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* solicitudes de cierre de turno (repartidor → admin) */}
      {requests.length > 0 && (
        <Card className="mb-6 overflow-hidden" style={{ borderColor: "var(--warn)" }}>
          <div className="flex items-center gap-2 px-5 py-3 font-display font-bold" style={{ borderBottom: "1px solid var(--bd-1)", background: "var(--warn-soft)", color: "var(--warn)" }}>
            <BellRing size={16} /> Solicitudes de cierre de turno
            <Pill tone="warn">{requests.length}</Pill>
          </div>
          {requests.map((r: any) => (
            <div key={r.id} className="flex items-center gap-3 px-5 py-3" style={{ borderBottom: "1px solid var(--bd-1)" }}>
              <IconBadge icon={Bike} tone="warn" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-bold text-tx">{r.driverName}</div>
                <div className="text-[11px] text-tx-mut">
                  Solicitó cerrar turno · {new Date(r.createdAt).toLocaleTimeString("es-MX", { timeZone: "America/Mexico_City", hour: "2-digit", minute: "2-digit" })}
                </div>
              </div>
              <div className="hidden text-right sm:block">
                <div className="text-[10px] text-tx-mut">Efectivo en mano</div>
                <div className="font-display font-extrabold text-primary">${(r.balance || 0).toFixed(0)}</div>
              </div>
              <Button icon={Scissors} onClick={() => { setCountedCash(""); setDifferenceReason(""); setShowCutModal({ id: r.driverId, name: r.driverName }); }}>
                Hacer corte
              </Button>
            </div>
          ))}
        </Card>
      )}

      {/* pendientes de cobro: entregas sin pago confirmado (efectivo en mano
          del repartidor o "por cobrar"). Quedan abiertas hasta que la caja
          confirme el cobro. */}
      {pending.length > 0 && (
        <Card className="mb-6 overflow-hidden">
          <div className="flex items-center gap-2 px-5 py-3 font-display font-bold text-tx-hi" style={{ borderBottom: "1px solid var(--bd-1)", background: "var(--surf-2)" }}>
            <Banknote size={16} style={{ color: "var(--brand-primary)" }} /> Pendientes de cobro
            <Pill tone="warn">{pending.length}</Pill>
            <span className="ml-auto font-display text-sm font-extrabold text-primary">
              ${pending.reduce((s, o) => s + (o.total || 0), 0).toFixed(0)}
            </span>
          </div>
          {pending.map((o: any) => (
            <div key={o.id} className="flex items-center gap-3 px-5 py-3" style={{ borderBottom: "1px solid var(--bd-1)" }}>
              <IconBadge icon={Bike} tone="warn" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-bold text-tx">
                  #{o.orderNumber}{o.customerName ? ` · ${o.customerName}` : ""}
                </div>
                <div className="truncate text-[11px] text-tx-mut">
                  {o.driverName ? `${o.driverName} · ` : ""}
                  {o.paymentMethod === "CASH" ? "Efectivo" : o.paymentMethod === "TRANSFER" ? "Transferencia · pendiente" : o.paymentMethod === "PENDING" ? "Por cobrar" : o.paymentMethod}
                  {o.deliveryAddress ? ` · ${o.deliveryAddress}` : ""}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-[10px] text-tx-mut">Total</div>
                <div className="font-display font-extrabold text-primary">${(o.total || 0).toFixed(0)}</div>
              </div>
              <Button
                icon={CheckCircle2}
                disabled={confirmingId === o.id}
                onClick={() => doConfirmCash(o)}
              >
                {confirmingId === o.id ? "..." : "Confirmar cobro"}
              </Button>
            </div>
          ))}
        </Card>
      )}

      {/* retiros bancarios solicitados (repartidor → admin para aprobación) */}
      {payouts.length > 0 && (
        <Card className="mb-6 overflow-hidden">
          <div className="flex items-center gap-2 px-5 py-3 font-display font-bold text-tx-hi" style={{ borderBottom: "1px solid var(--bd-1)", background: "var(--surf-2)" }}>
            <ArrowUpRight size={16} style={{ color: "var(--brand-primary)" }} /> Retiros Bancarios Solicitados
            <Pill tone="warn">{payouts.filter((p: any) => p.status === "PENDING").length}</Pill>
            <span className="ml-auto font-display text-sm font-extrabold text-primary">
              ${payouts.reduce((s: number, p: any) => s + (p.amount || 0), 0).toFixed(2)}
            </span>
          </div>
          {payouts.map((p: any) => {
            const statusColor = p.status === "PENDING" ? "var(--warn)" : "var(--ok)";
            const statusLabel = p.status === "PENDING" ? "Pendiente" : "Pagado";
            return (
              <div key={p.id} className="flex items-center gap-3 px-5 py-3" style={{ borderBottom: "1px solid var(--bd-1)" }}>
                <IconBadge icon={ArrowUpRight} tone={p.status === "PENDING" ? "warn" : "ok"} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-bold text-tx">{p.driverName}</div>
                  <div className="flex items-center gap-2 text-[11px] text-tx-mut">
                    <span>{new Date(p.requestedAt).toLocaleString("es-MX", { timeZone: "America/Mexico_City", dateStyle: "short", timeStyle: "short" })}</span>
                    <span>·</span>
                    <span style={{ color: statusColor, fontWeight: 500 }}>{statusLabel}</span>
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-[10px] text-tx-mut">Monto</div>
                  <div className="font-display font-extrabold text-primary">${p.amount.toFixed(2)}</div>
                </div>
                {p.status === "PENDING" && (
                  <Button
                    size="sm"
                    onClick={() => setSelectedPayout(p)}
                  >
                    Revisar
                  </Button>
                )}
              </div>
            );
          })}
        </Card>
      )}

      {/* resumen global */}
      <div className="grid grid-cols-3 gap-3">
        <StatTile icon={TrendingUp} value={`$${totalIncome.toFixed(0)}`} label="Cobrado (sin cortar)" />
        <StatTile icon={TrendingDown} value={`$${totalExpense.toFixed(0)}`} label="Total gastos" />
        <StatTile icon={Wallet} value={`$${totalBalance.toFixed(0)}`} label="Balance neto" />
      </div>

      {/* tarjetas por repartidor */}
      <div className="mt-6 grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill,minmax(280px,1fr))" }}>
        {loading ? (
          Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-52 animate-pulse rounded-ds-xl bg-surf-2" />)
        ) : summary.length === 0 ? (
          <div className="col-span-full">
            <EmptyState icon={Bike} title="Sin repartidores activos" hint="No hay repartidores con movimientos de efectivo registrados hoy." />
          </div>
        ) : summary.map((d: any) => {
          const inHand = (d.float || 0) + d.income - d.expense - (d.returned || 0);
          const isSel = selected?.driver?.id === d.driver.id;
          return (
            <Card key={d.driver.id} className="overflow-hidden" style={{ borderColor: isSel ? "var(--brand-primary)" : undefined }}>
              <div className="flex items-center gap-3 p-4">
                {d.driver.photo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={d.driver.photo} alt="" className="h-12 w-12 rounded-ds-md object-cover" />
                ) : (
                  <Avatar initials={initials(d.driver.name)} size={48} />
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate font-display font-extrabold text-tx-hi">{d.driver.name}</div>
                  <div className="text-[11px] text-tx-mut">{d.deliveries} entregas</div>
                </div>
              </div>

              <div className="grid grid-cols-4" style={{ borderTop: "1px solid var(--bd-1)" }}>
                {[
                  { label: "Fondo",   value: `$${(d.float || 0).toFixed(0)}`, color: "var(--info)" },
                  { label: "Cobrado", value: `$${d.income.toFixed(0)}`,        color: "var(--ok)"   },
                  { label: "Gastos",  value: `$${d.expense.toFixed(0)}`,       color: "var(--err)"  },
                  { label: "En mano", value: `$${inHand.toFixed(0)}`,          color: "var(--brand-primary)" },
                ].map((c, i) => (
                  <div key={c.label} className="p-3 text-center" style={i > 0 ? { borderLeft: "1px solid var(--bd-1)" } : undefined}>
                    <div className="mb-0.5 text-[10px] text-tx-mut">{c.label}</div>
                    <div className="font-display text-sm font-extrabold" style={{ color: c.color }}>{c.value}</div>
                  </div>
                ))}
              </div>

              <div className="flex gap-2 p-3" style={{ borderTop: "1px solid var(--bd-1)" }}>
                <button
                  type="button"
                  onClick={async () => { setSelected(d); await fetchDriverMovements(d.driver.id); }}
                  className="flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-ds-md text-xs font-bold text-tx-mut"
                  style={{ background: "var(--surf-2)", border: "1px solid var(--bd-1)" }}
                >
                  <ListChecks size={14} /> Movimientos
                </button>
                <button
                  type="button"
                  onClick={() => { setFloatAmount(""); setFloatSource("CAJA"); setFloatPurpose("CAMBIO"); setShowFloatModal(d.driver); }}
                  aria-label="Asignar fondos"
                  className="grid h-10 w-10 shrink-0 place-items-center rounded-ds-md"
                  style={{ background: "var(--info-soft)", color: "var(--info)" }}
                >
                  <Banknote size={15} />
                </button>
                <button
                  type="button"
                  onClick={() => { setCountedCash(""); setDifferenceReason(""); setShowCutModal(d.driver); }}
                  aria-label="Corte"
                  className="grid h-10 w-10 shrink-0 place-items-center rounded-ds-md"
                  style={{ background: "var(--accent-soft)", color: "var(--brand-primary)" }}
                >
                  <Scissors size={15} />
                </button>
              </div>
            </Card>
          );
        })}
      </div>

      {/* movimientos del repartidor seleccionado */}
      {selected && (
        <Card className="mt-6 overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3" style={{ background: "var(--surf-2)", borderBottom: "1px solid var(--bd-1)" }}>
            <h2 className="font-display font-bold text-tx-hi">Movimientos — {selected.driver.name}</h2>
            <button type="button" onClick={() => setSelected(null)} aria-label="Cerrar" className="grid h-9 w-9 place-items-center rounded-ds-md text-tx-mut" style={{ background: "var(--surf-1)" }}>
              <X size={15} />
            </button>
          </div>
          {movements.length === 0 ? (
            <div className="py-8 text-center text-sm text-tx-mut">Sin movimientos pendientes de corte</div>
          ) : movements.map((m: any) => {
            const isCredit = m.type === "INCOME" || m.type === "FLOAT";
            const tone = m.type === "FLOAT" ? "info" : m.type === "INCOME" ? "ok" : "err";
            const color = m.type === "FLOAT" ? "var(--info)" : m.type === "INCOME" ? "var(--ok)" : "var(--err)";
            return (
              <div key={m.id} className="flex items-center gap-3 px-5 py-3" style={{ borderBottom: "1px solid var(--bd-1)" }}>
                <IconBadge icon={movementIcon(m)} tone={tone} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-tx">{m.description || m.category}</div>
                  <div className="flex items-center gap-2 text-[11px] text-tx-mut">
                    {new Date(m.createdAt).toLocaleTimeString("es-MX", { timeZone: "America/Mexico_City", hour: "2-digit", minute: "2-digit" })}
                    {m.approved && <span className="inline-flex items-center gap-1" style={{ color: "var(--ok)" }}><CheckCircle2 size={11} /> Aprobado</span>}
                  </div>
                </div>
                {m.photoUrl && (
                  <a href={m.photoUrl} target="_blank" rel="noreferrer" className="h-12 w-12 shrink-0 overflow-hidden rounded-ds-md" style={{ border: "1px solid var(--bd-1)" }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={m.photoUrl} alt="ticket" className="h-full w-full object-cover" />
                  </a>
                )}
                <div className="shrink-0 font-display text-lg font-extrabold" style={{ color }}>
                  {isCredit ? "+" : "-"}${m.amount.toFixed(0)}
                </div>
              </div>
            );
          })}
          {movSummary && (
            <div className="grid grid-cols-4" style={{ borderTop: "1px solid var(--bd-1)", background: "var(--surf-2)" }}>
              {[
                { label: "Fondo",         value: `$${(movSummary.float || 0).toFixed(0)}`,   color: "var(--info)" },
                { label: "Total cobrado", value: `$${(movSummary.income || 0).toFixed(0)}`,  color: "var(--ok)"   },
                { label: "Total gastos",  value: `$${(movSummary.expense || 0).toFixed(0)}`, color: "var(--err)"  },
                { label: "En mano",       value: `$${(movSummary.balance || 0).toFixed(0)}`, color: "var(--brand-primary)" },
              ].map((c, i) => (
                <div key={c.label} className="p-4 text-center" style={i > 0 ? { borderLeft: "1px solid var(--bd-1)" } : undefined}>
                  <div className="mb-1 text-[11px] text-tx-mut">{c.label}</div>
                  <div className="font-display font-extrabold" style={{ color: c.color }}>{c.value}</div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* historial de cortes */}
      {cuts.length > 0 && (
        <Card className="mt-6 overflow-hidden">
          <div className="px-5 py-3 font-display font-bold text-tx-hi" style={{ background: "var(--surf-2)", borderBottom: "1px solid var(--bd-1)" }}>
            Historial de cortes
          </div>
          {cuts.slice(0, 10).map((cut: any) => (
            <div key={cut.id} className="flex items-center gap-4 px-5 py-3" style={{ borderBottom: "1px solid var(--bd-1)" }}>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-bold text-tx">{cut.driverName}</div>
                <div className="text-[11px] text-tx-mut">
                  {new Date(cut.createdAt).toLocaleDateString("es-MX", { timeZone: "America/Mexico_City", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                  {" · "}{cut.movements} movimientos
                </div>
                {cut.notes && <div className="mt-0.5 text-[11px] text-primary">{cut.notes}</div>}
              </div>
              <div className="shrink-0 text-right">
                <div className="font-display font-extrabold text-primary">${Number(cut.balance).toFixed(2)}</div>
                {cut.countedCash != null && <div className="text-xs text-muted">Recibido ${Number(cut.countedCash).toFixed(2)} · diferencia ${Number(cut.cashDifference || 0).toFixed(2)}{cut.receivedByName ? ` · ${cut.receivedByName}` : ""}{cut.differenceReason ? ` · ${cut.differenceReason}` : ""}</div>}
                {cut.totalFloat > 0 && <div className="text-[11px]" style={{ color: "var(--info)" }}>fondo ${cut.totalFloat.toFixed(0)}</div>}
                <div className="text-[11px]" style={{ color: "var(--ok)" }}>+${cut.totalIncome.toFixed(0)}</div>
                <div className="text-[11px]" style={{ color: "var(--err)" }}>-${cut.totalExpense.toFixed(0)}</div>
              </div>
            </div>
          ))}
        </Card>
      )}

      {/* modal asignar fondo de cambio */}
      <Modal
        open={!!showFloatModal}
        onClose={() => { if (!floatBusy) { setShowFloatModal(null); setFloatAmount(""); } }}
        title="Asignar fondos"
        size="sm"
        footer={
          <>
            <Button variant="secondary" disabled={floatBusy} onClick={() => { setShowFloatModal(null); setFloatAmount(""); }}>Cancelar</Button>
            <Button disabled={floatBusy || !Number.isFinite(Number(floatAmount)) || !(Number(floatAmount) > 0) || Number(floatAmount) > 50000} onClick={() => doAssignFloat(showFloatModal)}>
              {floatBusy ? "..." : "Asignar"}
            </Button>
          </>
        }
      >
        {showFloatModal && (
          <>
            <p className="mb-4 text-sm text-tx-mut">
              Fondo para <b className="text-tx">{showFloatModal.name}</b>. Selecciona su uso y de dónde sale el dinero.
            </p>
            <label htmlFor="fund-purpose" className="mb-1 block text-sm text-tx-mut">Uso del fondo</label>
            <select id="fund-purpose" value={floatPurpose} disabled={floatBusy}
              onChange={(e) => setFloatPurpose(e.target.value as "CAMBIO" | "COMPRAS")}
              className="mb-4 w-full rounded-ds-md border border-[var(--bd-1)] bg-[var(--surf-2)] p-3 text-tx">
              <option value="CAMBIO">Dar cambio</option>
              <option value="COMPRAS">Compras / Insumos</option>
            </select>
            <label htmlFor="fund-source" className="mb-1 block text-sm text-tx-mut">Origen del efectivo</label>
            <select id="fund-source" value={floatSource} disabled={floatBusy}
              onChange={(e) => setFloatSource(e.target.value as "CAJA" | "EXTERNO")}
              className="mb-4 w-full rounded-ds-md border border-[var(--bd-1)] bg-[var(--surf-2)] p-3 text-tx">
              <option value="CAJA">Desde caja</option>
              <option value="EXTERNO">Aportación externa</option>
            </select>
            <p className="mb-4 text-sm text-tx-mut">
              {floatSource === "CAJA"
                ? "Sale de caja y regresa al liquidar, descontando las compras. No es un ingreso nuevo."
                : "Es dinero adicional de fuera del negocio y aumenta el efectivo esperado del turno."}
            </p>
            <label htmlFor="fund-amount" className="mb-1 block text-sm text-tx-mut">Monto ($)</label>
            <div className="relative">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 font-display text-2xl font-extrabold" style={{ color: "var(--info)" }}>$</span>
              <input
                id="fund-amount" type="number" min="0.01" max="50000" step="0.01" inputMode="decimal" autoFocus value={floatAmount} disabled={floatBusy}
                onChange={(e) => setFloatAmount(e.target.value)} placeholder="0"
                className="h-16 w-full rounded-ds-md pl-9 pr-4 font-display text-2xl font-extrabold outline-none"
                style={{ background: "var(--surf-2)", border: "1px solid var(--bd-1)", color: "var(--tx)" }}
              />
            </div>
          </>
        )}
      </Modal>

      {/* modal corte de caja */}
      <Modal
        open={!!showCutModal}
        onClose={() => { setShowCutModal(null); setCutNotes(""); setCountedCash(""); setDifferenceReason(""); }}
        title="Corte de caja"
        subtitle={showCutModal?.name}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => { setShowCutModal(null); setCutNotes(""); setCountedCash(""); setDifferenceReason(""); }}>Cancelar</Button>
            <Button disabled={cuttingId === showCutModal?.id || countedCash.trim() === ""} onClick={() => doCut(showCutModal)}>
              {cuttingId === showCutModal?.id ? "..." : "Confirmar corte"}
            </Button>
          </>
        }
      >
        <label htmlFor="driver-counted-cash" className="mb-1 block text-sm">Efectivo recibido del repartidor</label>
        <input id="driver-counted-cash" type="number" min="0" step="0.01" inputMode="decimal" value={countedCash}
          onChange={(e) => setCountedCash(e.target.value)} className="mb-3 w-full rounded-ds-md border border-[var(--bd-1)] bg-[var(--surf-2)] p-3 text-tx" />
        <label htmlFor="driver-difference-reason" className="mb-1 block text-sm">Motivo si hay diferencia</label>
        <input id="driver-difference-reason" maxLength={500} value={differenceReason} onChange={(e) => setDifferenceReason(e.target.value)}
          className="mb-3 w-full rounded-ds-md border border-[var(--bd-1)] bg-[var(--surf-2)] p-3 text-tx" />
        <Textarea
          value={cutNotes} onChange={(e) => setCutNotes(e.target.value)}
          placeholder="Notas del corte (opcional)" rows={3}
        />
      </Modal>

      {/* modal aprobación de retiro */}
      <PayoutApprovalModal
        open={!!selectedPayout}
        payout={selectedPayout}
        onClose={() => setSelectedPayout(null)}
        onApprove={doApprovePayout}
        onReject={doRejectPayout}
      />
    </PageShell>
  );
}
