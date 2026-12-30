"use client";
import { money } from "@/lib/format";
import { useCallback, useEffect, useState } from "react";
import api from "@/lib/api";

export type DriverReceiptInput = { driverId: string; countedCash: number; differenceReason?: string };
type Review = {
  driverReceipts: { driverId: string; name: string; expectedCash: number }[];
  warnings: { code: string; label: string; count: number; amount?: number }[];
  unverifiedPayments: { id: string; orderNumber: string; method: string; amount: number }[];
  unassignedDeliveries: { id: string; orderNumber: string; total: number }[];
  responsibles: { id: string; name: string; role: string }[];
  missingReceipts: { id: string; driverId: string; amount: number; description: string }[];
};
type Props = { shiftId: string; onChange: (receipts: DriverReceiptInput[], reason: string, valid: boolean) => void };
const inputClass = "mt-1 w-full rounded-md border border-bd-strong bg-surf-2 p-3 text-[16px] text-tx-pri outline-none focus:border-[var(--brand)]";

export default function ShiftControlPanel({ shiftId, onChange }: Props) {
  const [review, setReview] = useState<Review | null>(null);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [references, setReferences] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [mpNotice, setMpNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    setLoading(true);
    try { const { data } = await api.get<Review>(`/api/shifts/${shiftId}/preclose`); setReview(data); setError(""); }
    catch { setReview(null); setError("No se pudo revisar el cierre. Actualiza cuando haya conexión; el cierre definitivo requiere esta revisión."); }
    finally { setLoading(false); }
  }, [shiftId]);
  useEffect(() => { let cancelled = false; queueMicrotask(() => { if (!cancelled) void load(); }); return () => { cancelled = true; }; }, [load]);
  useEffect(() => {
    const drivers = review?.driverReceipts || [];
    const receipts = drivers.filter((d) => (counts[d.driverId] || "").trim() !== "").map((d) => ({
      driverId: d.driverId, countedCash: Number(counts[d.driverId]), differenceReason: reasons[d.driverId] || "",
    }));
    const valid = !loading && !busy && Boolean(review) && drivers.every((d) => {
      const raw = counts[d.driverId]; const n = Number(raw);
      return raw != null && raw.trim() !== "" && Number.isFinite(n) && n >= 0
        && (Math.abs(n - d.expectedCash) < 0.01 || (reasons[d.driverId] || "").trim().length >= 5);
    }) && (!review?.warnings.length || reason.trim().length >= 5);
    onChange(receipts, reason, valid);
  }, [review, loading, busy, counts, reasons, reason, onChange]);

  async function verify(p: Review["unverifiedPayments"][number]) {
    const key = `${p.id}:${p.method}`;
    if ((references[key] || "").trim().length < 5) { setError("Escribe la referencia del banco o terminal (mínimo 5 caracteres)."); return; }
    setBusy(key);
    try {
      await api.patch(`/api/driver-cash/payments/${p.id}/verify`, { method: p.method, verified: true, reference: references[key] });
      await load();
    } catch (e: unknown) { setError((e as { response?: { data?: { error?: string } } }).response?.data?.error || "No se pudo verificar el pago."); }
    finally { setBusy(null); }
  }

  async function autoVerifyMercadoPago() {
    setBusy("mp-auto");
    setError("");
    setMpNotice("");
    try {
      const { data } = await api.post("/api/driver-cash/mercadopago/auto-verify", { shiftId });
      const count = Number(data?.verifiedCount || 0);
      setMpNotice(
        count > 0
          ? `Se verificaron automáticamente ${count} cobro(s) contra Mercado Pago.`
          : "No se encontraron coincidencias nuevas en Mercado Pago para los pendientes actuales."
      );
      await load();
    } catch (e: unknown) {
      setError((e as { response?: { data?: { error?: string } } }).response?.data?.error || "No se pudo consultar Mercado Pago.");
    } finally {
      setBusy(null);
    }
  }

  async function assign(orderId: string, employeeId: string) {
    if (!employeeId) return;
    setBusy(orderId);
    try {
      await api.put(`/api/orders/${orderId}/responsible`, { employeeId, reason: "Responsable confirmado en la revisión del cierre" });
      await load();
    } catch (e: unknown) { setError((e as { response?: { data?: { error?: string } } }).response?.data?.error || "No se pudo asignar al responsable."); }
    finally { setBusy(null); }
  }

  return <section className="space-y-4 rounded-lg border border-bd bg-surf-1 p-4 text-tx-pri">
    <div className="flex items-center justify-between gap-2"><h2 className="text-[17px] font-semibold">Pendientes antes de cerrar</h2>
      <button type="button" disabled={loading || busy !== null} onClick={() => void load()} className="h-[44px] rounded-md border border-bd-strong bg-surf-2 px-4 text-[14px] font-semibold active:bg-surf-hover disabled:text-tx-dis">Actualizar</button></div>
    {error && <p role="alert" className="rounded-md border border-[var(--danger)] bg-danger-soft p-3 text-[15px]">{error}</p>}
    {mpNotice && <p className="text-[15px]">{mpNotice}</p>}
    {loading && <p role="status" className="text-[15px]">Revisando pendientes…</p>}
    {review?.driverReceipts.map((d) => <div key={d.driverId} className="space-y-2 rounded-md border border-bd p-3">
      <p className="text-[15px] font-bold">{d.name} · esperado {money(d.expectedCash)}</p>
      <label className="block text-[15px]" htmlFor={`cash-${d.driverId}`}>Efectivo que recibiste</label>
      <input id={`cash-${d.driverId}`} className={inputClass} type="number" inputMode="decimal" min="0" step="0.01"
        value={counts[d.driverId] || ""} onChange={(e) => setCounts((v) => ({ ...v, [d.driverId]: e.target.value }))} />
      {counts[d.driverId]?.trim() && Number.isFinite(Number(counts[d.driverId])) && <p className="text-[15px]">
        Diferencia: {money(Number(counts[d.driverId]) - d.expectedCash)}
      </p>}
      {counts[d.driverId]?.trim() && Math.abs(Number(counts[d.driverId]) - d.expectedCash) >= 0.01 && <>
        <label htmlFor={`difference-${d.driverId}`} className="block text-[15px]">Motivo de la diferencia</label>
        <input id={`difference-${d.driverId}`} className={inputClass} maxLength={500} value={reasons[d.driverId] || ""}
          onChange={(e) => setReasons((v) => ({ ...v, [d.driverId]: e.target.value }))} />
      </>}
    </div>)}
    {review && review.driverReceipts.length === 0 && <p className="text-[15px]">Repartidores: sin entregas de efectivo pendientes de corte.</p>}
    {review?.warnings.map((w) => <p key={w.code} className="rounded-md border border-[var(--warning)] bg-warning-soft px-3 py-2 text-[15px]">{w.label}: {w.count}{w.amount != null ? ` · ${money(w.amount)}` : ""}</p>)}
    {!!review?.unverifiedPayments.length && (
      <div className="flex items-center justify-between gap-2 rounded-md bg-surf-3 p-3 flex-wrap">
        <span className="text-[15px]">¿Tus transferencias SPEI o cobros Point caen en Mercado Pago?</span>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void autoVerifyMercadoPago()}
          className="h-[44px] shrink-0 rounded-md border border-bd-strong bg-surf-2 px-4 text-[14px] font-semibold active:bg-surf-hover disabled:text-tx-dis"
        >
          {busy === "mp-auto" ? "Verificando…" : "Buscar en Mercado Pago"}
        </button>
      </div>
    )}
    {review?.unverifiedPayments.map((p) => {
      const key = `${p.id}:${p.method}`;
      return <div key={key} className="space-y-2 rounded-md border border-bd p-3">
        <p className="text-[15px] font-bold">#{p.orderNumber} · {p.method === "CARD" ? "Tarjeta" : "Transferencia"} · {money(p.amount)}</p>
        <label htmlFor={`ref-${key}`} className="block text-[15px]">Referencia bancaria o de terminal</label>
        <input id={`ref-${key}`} className={inputClass} maxLength={500} value={references[key] || ""}
          onChange={(e) => setReferences((v) => ({ ...v, [key]: e.target.value }))} />
        <button type="button" disabled={busy === key} onClick={() => void verify(p)} className="h-[44px] rounded-md border border-bd-strong bg-surf-2 px-4 text-[14px] font-semibold active:bg-surf-hover disabled:text-tx-dis">{busy === key ? "Guardando…" : "Confirmar contra banco / terminal"}</button>
      </div>;
    })}
    {review?.unassignedDeliveries.map((o) => <div key={o.id} className="space-y-2">
      <label htmlFor={`responsible-${o.id}`} className="text-[15px]">Responsable del domicilio #{o.orderNumber}</label>
      <select id={`responsible-${o.id}`} className={inputClass} disabled={busy === o.id} defaultValue="" onChange={(e) => void assign(o.id, e.target.value)}>
        <option value="">Selecciona quién hizo la entrega</option>
        {review.responsibles.map((r) => <option key={r.id} value={r.id}>{r.name} · {r.role}</option>)}
      </select>
    </div>)}
    {!!review?.missingReceipts.length && <div className="space-y-2">
      <h4 className="text-[15px] font-bold">Gastos sin comprobante</h4>
      <ul className="space-y-2">
        {review.missingReceipts.map((receipt) => <li key={receipt.id} className="rounded-md border border-bd p-3 text-[15px]">
          <p className="font-bold">{receipt.description || "Gasto sin descripción"} · {money(receipt.amount)}</p>
          <p>{review.responsibles.find((person) => person.id === receipt.driverId)?.name || "Repartidor"}</p>
        </li>)}
      </ul>
      <p className="text-[15px]">Adjunta el comprobante o registra una excepción autorizada en Movimientos del repartidor. El gasto ya está descontado de caja.</p>
    </div>}
    {!!review?.warnings.length && <>
      <label htmlFor="close-review-reason" className="block text-[15px] font-bold">Si quedan pendientes, explica por qué autorizas el cierre</label>
      <textarea id="close-review-reason" className={inputClass} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} rows={3} />
    </>}
  </section>;
}
