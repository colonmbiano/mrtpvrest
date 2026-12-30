"use client";
import { useCallback, useEffect, useState } from "react";
import * as Retail from "@/lib/retail";
import * as Outbox from "@/lib/outbox";
import { isWaiting } from "@/lib/product-queue";
import { round2 } from "@/lib/cart";
import { getDevice } from "@/lib/device";
import { useData, usePerm } from "./context";
import { SlipModal, kickDrawer } from "./print";
import { Icon } from "./icons";
import { Btn, Card, Confirm, Empty, Fld, Loading, Modal, Note, ScreenHead, TotRow, Visor, decimal, inputCls, mx, num, useAction, when, whenShort } from "./ui";

const DENOMS = [1000, 500, 200, 100, 50, 20, 10, 5, 2, 1, 0.5];
// El color de cada billete: se encuentra la casilla sin leer el número.
const BILL = { 1000: "#8a7f9e", 500: "#3b7dc4", 200: "#3f9a5b", 100: "#c8453c", 50: "#a65aa8", 20: "#2f8f9d" };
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
    if (outbox.pending) { await flushOutbox(); if (outbox.pendingNow()) throw new Error(Outbox.loadOutbox().some((s) => !s.rejected && isWaiting(s.payload.lines.map((l) => l.skuId))) ? "Hay ventas de productos que todavía no se registran. Un encargado debe entrar con su PIN y revisarlos para que el corte salga completo." : "Hay ventas por enviar. Espera a que se envíen para que el corte salga completo."); await load(); }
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

  const head = <ScreenHead title="Caja" right={shift && online ? <>
    <span className="text-[13px] text-ink-500">Abrió {shift.openedByName || "—"} · {whenShort(shift.openedAt)}</span>
    {getDevice().drawer && <Btn icon="wallet" onClick={drawer}>Abrir cajón</Btn>}</> : null} />;
  let body;
  if (!online) body = <Card><Empty icon="offline" title="Sin conexión" text="Puedes seguir cobrando: las ventas se guardan aquí con su hora. Para abrir, cerrar o ver el corte hace falta conexión." /></Card>;
  else if (state.loading) body = <Card><Loading text="Cargando la caja…" /></Card>;
  else if (state.error) body = <Card><Empty icon="alert" title="No se pudo cargar la caja" text={state.error}><Btn icon="refresh" onClick={load}>Reintentar</Btn></Empty></Card>;
  else if (!shift) body = (
    <Card className="max-w-md mx-auto w-full p-6 space-y-4 a-rise">
      <div className="text-center"><div className="w-16 h-16 mx-auto rounded-2xl bg-brand-100 text-brand-700 grid place-items-center mb-3"><Icon n="wallet" s={30} /></div><div className="font-display text-[20px] font-bold text-ink-900">No hay caja abierta</div><p className="text-[14px] text-ink-500">Ábrela para que las ventas entren al corte.</p></div>
      <Fld label="Efectivo con el que empiezas"><input value={float} onChange={(e) => setFloat(decimal(e.target.value))} inputMode="decimal" placeholder="0.00" className={inputCls + " fig text-right !h-14 !text-[24px]"} /></Fld>
      {error && <Note type="error">{error}</Note>}
      <Btn tone="primary" icon="check" className="w-full !min-h-[56px] !text-[16px]" busy={busy} onClick={() => run(async () => {
        try { await Retail.openShift(num(float)); } catch (e) { if (e?.status !== 409) throw e; }
        setFloat(""); await load();
      })}>Abrir caja</Btn>
    </Card>
  );
  else body = (
    <div className="grid grid-cols-1 pos:grid-cols-[minmax(0,1fr)_minmax(320px,.8fr)] gap-3 pos:min-h-0 pos:flex-1 pos:grid-rows-[minmax(0,1fr)]">
      <Card className="p-4 pos:overflow-y-auto min-h-0">
        {blind ? <Note type="warn" className="mb-3">Corte ciego: cuenta tu efectivo y cierra. Las ventas y la diferencia las revisa un encargado.</Note> : (
          <CutSummary shift={shift} totals={totals} />
        )}
        <div className="grid grid-cols-3 gap-2">{Object.entries(MOVES).map(([k, [t, ic]]) => <Btn key={k} icon={ic} className="!px-2 !bg-field hover:!bg-surf" onClick={() => setOpen(k)}>{t}</Btn>)}</div>
        <div className="mt-3 divide-y divide-line">
          {(shift.movements || []).map((m) => (
            <div key={m.id} className="flex items-center gap-3 py-2 text-[14px]"><span className={"w-9 h-9 shrink-0 grid place-items-center rounded-lg " + (m.type === "CASH_IN" ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700")}><Icon n={MOVES[m.type]?.[1]} s={17} /></span>
              <span className="flex-1 min-w-0 text-ink-900">{m.reason || MOVES[m.type]?.[0]}<span className="block text-[12px] text-ink-500">{MOVES[m.type]?.[0]} · {whenShort(m.createdAt)}</span></span>
              <span className={"fig text-[15px] " + (m.type === "CASH_IN" ? "text-emerald-700" : "text-red-700")}>{m.type === "CASH_IN" ? "+" : "-"}{mx(m.amount)}</span></div>
          ))}
          {!shift.movements?.length && <p className="text-[13px] text-ink-500 py-2">Sin entradas, salidas ni gastos en este turno.</p>}
        </div>
      </Card>
      <Card className="flex flex-col min-h-0 overflow-hidden">
        <div className="px-3 py-2.5 pos:overflow-y-auto min-h-0 flex-1">
          <h2 className="font-display text-[17px] font-bold text-ink-900 leading-6 mb-1">Cuenta el efectivo</h2>
          <div className="grid grid-cols-3 pos:grid-cols-4 gap-x-2 gap-y-1.5 pos:gap-y-1">
            {DENOMS.map((d) => (
              <label key={d} className="block"><span className="tnum flex items-center gap-1.5 text-[13px] leading-[18px] font-medium text-ink-700 mb-0.5"><span aria-hidden="true" className={BILL[d] ? "w-4 h-2.5 rounded-[3px]" : "w-2.5 h-2.5 rounded-full border-2 border-ink-400"} style={BILL[d] && { background: BILL[d] }} />{d < 1 ? "50 ¢" : `$${d}`}</span>
                <input value={count[d] || ""} onChange={(e) => setCount((c) => ({ ...c, [d]: e.target.value.replace(/\D/g, "").slice(0, 5) }))} inputMode="numeric" placeholder="0" className={inputCls + " fig text-center !text-[18px] !px-1 pos:!h-11 " + (num(count[d]) > 0 ? "!bg-brand-50 !border-brand-500" : "")} /></label>
            ))}
            <label className="block"><span className="block text-[13px] leading-[18px] font-medium text-ink-700 mb-0.5 truncate">Otro, en $</span><input value={loose} onChange={(e) => setLoose(decimal(e.target.value))} inputMode="decimal" placeholder="0.00" className={inputCls + " fig text-center !px-1 pos:!h-11"} /></label>
          </div>
        </div>
        <div className="p-3 border-t border-line space-y-2 shrink-0">
          <Visor className="flex items-center justify-between gap-3 !py-2"><span className="text-[14px] text-rail-ink">Contado
            {totals && counted > 0 && <span className={"block text-[12px] font-medium " + (counted === round2(num(totals.expectedCash)) ? "text-[#86efac]" : "text-[#fcd34d]")}>{counted === round2(num(totals.expectedCash)) ? "Cuadra" : counted > num(totals.expectedCash) ? `Sobran ${mx(counted - num(totals.expectedCash))}` : `Faltan ${mx(num(totals.expectedCash) - counted)}`}</span>}</span><span className="fig text-[28px]">{mx(counted)}</span></Visor>
          {outbox.pending + outbox.rejected > 0 && <Note type="warn">Hay ventas de esta caja que no están en el servidor. <button type="button" onClick={onOpenOutbox} className="underline font-semibold min-h-[32px]">Revisarlas</button></Note>}
          {error && !open && <Note type="error">{error}</Note>}
          <Btn tone="primary" className="w-full !min-h-[52px] !text-[16px]" busy={busy && !open} onClick={askClose}>Cerrar turno</Btn>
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
const PAID = [["totalCashSales", "Efectivo", "cash"], ["totalCardSales", "Tarjeta", "card"], ["totalTransferSales", "Transferencia", "swap"], ["totalCreditSales", "A crédito", "users"], ["totalCourtesySales", "Cortesías", "star"]];
/** El turno de un vistazo: lo que debe haber, cómo pagaron y de dónde sale. */
function CutSummary({ shift, totals }) {
  const rows = cutRows(shift, totals).slice(4);
  const from = rows.findIndex(([l]) => l === "Fondo inicial");
  const paid = PAID.filter(([k], i) => i === 0 || num(totals[k]) > 0);
  const sold = paid.reduce((s, [k]) => s + num(totals[k]), 0);
  return (
    <div className="space-y-3 mb-3">
      <div className="grid grid-cols-2 gap-2">
        <Visor><div className="text-[13px] text-rail-ink">Debe haber en caja</div><div className="fig text-[20px] sm:text-[28px] leading-9">{mx(totals.expectedCash)}</div></Visor>
        <div className="rounded-xl border border-line bg-field px-4 py-3"><div className="text-[13px] text-ink-500">Vendido · {totals.salesCount ?? 0} {num(totals.salesCount) === 1 ? "venta" : "ventas"}</div><div className="fig text-[20px] sm:text-[28px] leading-9 text-ink-900">{mx(sold)}</div></div>
      </div>
      {paid.length > 1 && <div className="flex flex-wrap gap-2">
        {paid.map(([k, label, icon]) => (
          <div key={k} className="flex-1 min-w-[130px] flex items-center gap-2.5 rounded-xl border border-line px-3 py-2"><Icon n={icon} s={19} cls="text-ink-400 shrink-0" /><div className="min-w-0"><div className="text-[12px] text-ink-500">{label}</div><div className="fig text-[16px] leading-5 text-ink-900">{mx(totals[k])}</div></div></div>))}
      </div>}
      <div className="space-y-1">{rows.slice(from, -1).map(([l, r]) => <TotRow key={l} k={l} v={r} />)}</div>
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
