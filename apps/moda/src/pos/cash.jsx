"use client";
import { useCallback, useEffect, useState } from "react";
import * as Retail from "@/lib/retail";
import { round2 } from "@/lib/cart";
import { getDevice } from "@/lib/device";
import { useData, usePerm } from "./context";
import { SlipModal, kickDrawer } from "./print";
import { Icon } from "./icons";
import { Btn, Card, Confirm, Empty, Fld, Loading, Modal, Note, ScreenHead, TotRow, decimal, inputCls, mx, num, useAction, when } from "./ui";

const DENOMS = [1000, 500, 200, 100, 50, 20, 10, 5, 2, 1, 0.5];
const MOVES = { CASH_IN: ["Entrada", "plus", "Ej. cambio para la caja"], CASH_OUT: ["Salida", "minus", "Ej. pago a proveedor"], EXPENSE: ["Gasto", "file", "Ej. limpieza, papelería"] };

/** Renglones del corte. Los importes en cero no se imprimen, salvo efectivo. */
function cutRows(shift, t, counted) {
  const opt = (label, v, sign = "") => (num(v) > 0 ? [[label, sign + mx(v)]] : []);
  const rows = [["Cajero", shift.openedByName || "—"], ["Apertura", when(shift.openedAt)], ["Cierre", when(shift.closedAt || new Date())], ["-", ""]];
  if (t) rows.push(
    ["Ventas", String(t.salesCount ?? 0)], ["Efectivo", mx(t.totalCashSales)],
    ...opt("Tarjeta", t.totalCardSales), ...opt("  de ella, a meses", t.totalMsiSales), ...opt("Transferencia", t.totalTransferSales), ...opt("  de ella, por QR", t.totalQrSales),
    ...opt("A crédito", t.totalCreditSales), ...opt("Cortesías", t.totalCourtesySales), ["-", ""],
    ["Fondo inicial", mx(shift.openingFloat)], ["Ventas en efectivo", mx(t.totalCashSales)],
    ...opt("Abonos en efectivo", t.totalCreditPaidCash), ...opt("Entradas", t.totalCashIn), ...opt("Salidas y gastos", t.totalCashOut, "-"), ...opt("Devuelto de otros turnos", t.totalCashRefunds, "-"),
    ["Debe haber", mx(t.expectedCash)],
  );
  if (counted !== undefined) rows.push(["Contado", mx(counted)]);
  if (counted !== undefined && t) {
    const d = round2(counted - num(t.expectedCash));
    rows.push([d === 0 ? "Cuadra" : d > 0 ? "Sobra" : "Falta", mx(Math.abs(d))]);
  }
  return rows;
}

export function CashScreen({ onOpenOutbox }) {
  const { online, outbox, flushOutbox, reloadShift, notify } = useData();
  const { authorize } = usePerm();
  const [state, setState] = useState({ loading: true, shift: null, totals: null, error: "" });
  const [count, setCount] = useState({});
  const [loose, setLoose] = useState("");
  const [open, setOpen] = useState("");
  const [cut, setCut] = useState(null);
  const [float, setFloat] = useState("");
  const { busy, error, run } = useAction();

  const load = useCallback(async () => {
    try {
      const id = await reloadShift();
      const r = id ? await Retail.getShiftSummary(id) : { shift: null, totals: null };
      setState({ loading: false, error: "", ...r });
    } catch (e) { setState((s) => ({ ...s, loading: false, error: e?.message || "No se pudo cargar la caja." })); }
  }, [reloadShift]);
  useEffect(() => { if (online) queueMicrotask(load); }, [online, load]);

  const { shift } = state;
  const blind = Boolean(state.totals?.blindHidden || shift?.blindHidden);
  const totals = blind ? null : state.totals;
  const counted = round2(DENOMS.reduce((s, d) => s + d * num(count[d]), 0) + num(loose));
  const drawer = () => authorize("open_cash_drawer", async () => { const e = await kickDrawer(); notify(e || "Cajón abierto", e ? "error" : "ok"); });

  const askClose = () => run(async () => {
    // Una venta sin enviar no está en el corte del servidor: cerrar ahora daría
    // un faltante o sobrante que no existe.
    if (outbox.pending) { await flushOutbox(); if (outbox.pendingNow()) throw new Error("Hay ventas por enviar. Espera a que se envíen para que el corte salga completo."); await load(); }
    setOpen("close");
  });
  const close = () => run(async () => {
    const r = await Retail.closeShift(shift.id, counted);
    const s = r.shift;
    // Desglose del último resumen; las cifras finales, las del cierre.
    setCut({ rows: cutRows(s, s.blindHidden ? null : { ...totals, ...s }, counted), blind: s.blindHidden });
    setOpen(""); setCount({}); setLoose("");
    await load();
  });

  const head = <ScreenHead icon="wallet" title="Caja" right={shift && online ? <>
    <span className="text-[13px] text-ink-500">Abrió {shift.openedByName || "—"} · {when(shift.openedAt)}</span>
    {getDevice().drawer && <Btn icon="wallet" onClick={drawer}>Abrir cajón</Btn>}</> : null} />;
  let body;
  if (!online) body = <Card><Empty icon="offline" title="Sin conexión" text="Puedes seguir cobrando: las ventas se guardan aquí con su hora. Para abrir, cerrar o ver el corte hace falta conexión." /></Card>;
  else if (state.loading) body = <Card><Loading text="Cargando la caja…" /></Card>;
  else if (state.error) body = <Card><Empty icon="alert" title="No se pudo cargar la caja" text={state.error}><Btn icon="refresh" onClick={load}>Reintentar</Btn></Empty></Card>;
  else if (!shift) body = (
    <Card className="max-w-md mx-auto w-full p-5 space-y-4">
      <div className="text-center"><div className="text-lg font-semibold text-ink-900">No hay caja abierta</div><p className="text-[14px] text-ink-500">Ábrela para que las ventas entren al corte.</p></div>
      <Fld label="Efectivo con el que empiezas"><input value={float} onChange={(e) => setFloat(decimal(e.target.value))} inputMode="decimal" placeholder="0.00" className={inputCls + " tnum text-right !text-xl"} /></Fld>
      {error && <Note type="error">{error}</Note>}
      <Btn tone="primary" icon="check" className="w-full" busy={busy} onClick={() => run(async () => {
        try { await Retail.openShift(num(float)); } catch (e) { if (e?.status !== 409) throw e; }
        setFloat(""); await load();
      })}>Abrir caja</Btn>
    </Card>
  );
  else body = (
    <div className="grid grid-cols-1 pos:grid-cols-[minmax(0,1fr)_minmax(320px,.8fr)] gap-3 pos:min-h-0 pos:flex-1 pos:grid-rows-[minmax(0,1fr)]">
      <Card className="p-4 pos:overflow-y-auto min-h-0">
        {blind ? <Note type="warn" className="mb-3">Corte ciego: cuenta tu efectivo y cierra. Las ventas y la diferencia las revisa un encargado.</Note> : (
          <div className="space-y-1 pb-3 mb-3 border-b border-line">
            {cutRows(shift, totals).slice(4).map(([l, r], i) => (l === "-" ? <div key={i} className="border-t border-line !my-2" /> : <TotRow key={i} k={l} v={r} strong={l === "Debe haber"} />))}
          </div>
        )}
        <div className="grid grid-cols-3 gap-2">{Object.entries(MOVES).map(([k, [t, ic]]) => <Btn key={k} icon={ic} className="!px-2" onClick={() => setOpen(k)}>{t}</Btn>)}</div>
        <div className="mt-3 divide-y divide-line">
          {(shift.movements || []).map((m) => (
            <div key={m.id} className="flex items-center gap-3 py-2 text-[14px]"><Icon n={MOVES[m.type]?.[1]} s={16} cls="text-ink-500" />
              <span className="flex-1 min-w-0 text-ink-900">{m.reason || MOVES[m.type]?.[0]}<span className="block text-[12px] text-ink-500">{MOVES[m.type]?.[0]} · {when(m.createdAt)}</span></span>
              <span className={"tnum font-medium " + (m.type === "CASH_IN" ? "text-emerald-700" : "text-red-700")}>{m.type === "CASH_IN" ? "+" : "-"}{mx(m.amount)}</span></div>
          ))}
          {!shift.movements?.length && <p className="text-[13px] text-ink-500 py-2">Sin entradas, salidas ni gastos en este turno.</p>}
        </div>
      </Card>
      <Card className="flex flex-col min-h-0 overflow-hidden">
        <div className="p-4 pos:overflow-y-auto min-h-0 flex-1">
          <div className="font-semibold text-ink-900 mb-2">Cuenta el efectivo</div>
          <div className="grid grid-cols-3 gap-2">
            {DENOMS.map((d) => (
              <label key={d} className="block"><span className="tnum block text-[12px] text-ink-500">{d < 1 ? "50 ¢" : `$${d}`}</span>
                <input value={count[d] || ""} onChange={(e) => setCount((c) => ({ ...c, [d]: e.target.value.replace(/\D/g, "").slice(0, 5) }))} inputMode="numeric" placeholder="0" className={inputCls + " tnum text-center"} /></label>
            ))}
            <label className="block"><span className="block text-[12px] text-ink-500">Otro, en pesos</span><input value={loose} onChange={(e) => setLoose(decimal(e.target.value))} inputMode="decimal" placeholder="0.00" className={inputCls + " tnum text-center"} /></label>
          </div>
        </div>
        <div className="p-4 border-t border-line space-y-2 shrink-0">
          <TotRow strong k="Contado" v={mx(counted)} />
          {outbox.pending + outbox.rejected > 0 && <Note type="warn">Hay ventas de esta caja que no están en el servidor. <button type="button" onClick={onOpenOutbox} className="underline font-semibold min-h-[32px]">Revisarlas</button></Note>}
          {error && !open && <Note type="error">{error}</Note>}
          <Btn tone="primary" className="w-full" busy={busy && !open} onClick={askClose}>Cerrar turno</Btn>
        </div>
      </Card>
    </div>
  );
  return (
    <div className="flex flex-col pos:h-full pos:min-h-0">{head}{body}
      {MOVES[open] && <MovementModal type={open} shiftId={shift.id} onClose={() => setOpen("")} onDone={() => { setOpen(""); if (getDevice().drawer) kickDrawer(); load(); }} />}
      {open === "close" && (
        <Confirm title="¿Cerrar el turno?" action="Sí, cerrar turno" tone="primary" busy={busy} onOk={close} onClose={() => setOpen("")}>
          <TotRow strong k="Efectivo contado" v={mx(counted)} />
          {totals && <><TotRow strong k="Debe haber" v={mx(totals.expectedCash)} /><Difference d={round2(counted - num(totals.expectedCash))} /></>}
          {counted === 0 && <Note type="warn" className="mt-3">No capturaste efectivo. Si hay dinero en el cajón, cuéntalo antes de cerrar.</Note>}
          {outbox.rejected > 0 && <Note type="warn" className="mt-3">Quedan {outbox.rejected} venta(s) por revisar que no están en este corte. Al registrarlas, el corte se corrige solo.</Note>}
          {error && <Note type="error" className="mt-3">{error}</Note>}
          <p className="mt-3 text-[13px] text-ink-500">Después de cerrar ya no se puede cambiar el conteo.</p>
        </Confirm>
      )}
      {cut && <SlipModal title="Corte de caja" rows={cut.rows} note={cut.blind ? "Corte ciego: la diferencia la revisa un encargado." : ""} onClose={() => setCut(null)}><Note type="ok" className="mb-3">Turno cerrado.</Note></SlipModal>}
    </div>
  );
}
const Difference = ({ d }) => <Note type={d === 0 ? "ok" : "warn"} className="mt-3">{d === 0 ? "La caja cuadra." : d > 0 ? `Sobran ${mx(d)}.` : `Faltan ${mx(-d)}.`}</Note>;

function MovementModal({ type, shiftId, onClose, onDone }) {
  const [title, , hint] = MOVES[type];
  const [amt, setAmt] = useState("");
  const [reason, setReason] = useState("");
  const { busy, error, run } = useAction();
  const { notify } = useData();
  // Sacar dinero del cajón exige motivo (también lo exige el servidor).
  const needs = type !== "CASH_IN";
  const ok = num(amt) > 0 && (!needs || reason.trim().length >= 3);
  const save = () => run(async () => {
    await Retail.cashMovement(shiftId, { type, amount: round2(num(amt)), reason: reason.trim() || undefined });
    notify(`${title} de ${mx(amt)}: listo`);
    onDone();
  });
  return (
    <Modal title={`${title} de efectivo`} onClose={onClose} footer={<>
      <Btn className="flex-1" onClick={onClose}>Cancelar</Btn><Btn tone="primary" className="flex-1" busy={busy} disabled={!ok} onClick={save}>Registrar</Btn></>}>
      <div className="space-y-3">
        <Fld label="Cantidad"><input data-autofocus value={amt} onChange={(e) => setAmt(decimal(e.target.value))} inputMode="decimal" placeholder="0.00" className={inputCls + " tnum text-right !text-xl"} /></Fld>
        <Fld label={needs ? "Motivo" : "Motivo (opcional)"}><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={hint} maxLength={200} className={inputCls} /></Fld>
        {error && <Note type="error">{error}</Note>}
      </div>
    </Modal>
  );
}
