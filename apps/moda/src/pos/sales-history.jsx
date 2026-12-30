"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import * as Retail from "@/lib/retail";
import { round2 } from "@/lib/cart";
import { getDevice } from "@/lib/device";
import { useData, usePerm } from "./context";
import { InvoiceModal } from "./invoice";
import { ReceiptModal, SlipModal, kickDrawer } from "./print";
import { Btn, Card, Empty, Fld, IconBtn, Loading, Modal, Note, ScreenHead, SearchField, SetRow, Toggle, TotRow, inputCls, mx, newId, num, useAction, whenShort } from "./ui";
import { Icon } from "./icons";

const BADGE = { COMPLETED: "bg-emerald-50 text-emerald-700", PARTIAL_RETURN: "bg-amber-50 text-amber-800", RETURNED: "bg-surf text-ink-500", CANCELLED: "bg-red-50 text-red-700" };
const Badge = ({ s }) => <span className={"font-sans tracking-normal text-[12px] font-medium px-2 py-0.5 rounded-md whitespace-nowrap " + (BADGE[s] || "bg-surf")}>{Retail.SALE_STATUS[s] || s}</span>;
const PAY_ICON = { CASH: "cash", CARD_PRESENT: "card", TRANSFER: "swap", CREDIT: "users" };
const payIcon = (s) => { const m = [...new Set((s.payments || []).filter((p) => num(p.amount) > 0).map((p) => p.method))]; return m.length === 1 ? PAY_ICON[m[0]] || "receipt" : "receipt"; };
const left = (l) => Math.round((num(l.quantity) - num(l.returnedQty)) * 1000) / 1000;

/** Ventas pasadas: buscar, reimprimir, facturar y devolver. */
export function SalesHistoryScreen() {
  const { online, refreshCatalog } = useData();
  const [q, setQ] = useState("");
  const [state, setState] = useState({ loading: true, sales: [], error: "" });
  const [selId, setSelId] = useState(null);
  const [open, setOpen] = useState("");
  const [done, setDone] = useState(null);
  const turn = useRef(0);
  const load = useCallback(async (text) => {
    const mine = ++turn.current; // una respuesta vieja no pisa a la búsqueda nueva
    try { const sales = await Retail.fetchSales({ q: text, limit: text ? 60 : 40 }); if (mine === turn.current) setState({ loading: false, sales, error: "" }); }
    catch (e) { if (mine === turn.current) setState({ loading: false, sales: [], error: e?.message || "No se pudieron cargar las ventas." }); }
  }, []);
  useEffect(() => {
    if (!online) return undefined;
    const t = setTimeout(() => load(q), q ? 350 : 0);
    return () => clearTimeout(t);
  }, [q, online, load]);

  const sale = state.sales.find((s) => s.id === selId) || null;
  const value = sale ? round2(num(sale.total) - num(sale.returnedTotal)) : 0;
  const live = sale && ["COMPLETED", "PARTIAL_RETURN"].includes(sale.status);
  if (!online) return <><ScreenHead title="Ventas y devoluciones" /><Card><Empty icon="offline" title="Sin conexión" text="Las ventas pasadas se consultan en el servidor. Aparecerán al volver la conexión." /></Card></>;
  return (
    <div className="flex flex-col pos:h-full pos:min-h-0">
      <ScreenHead title="Ventas y devoluciones" right={<SearchField value={q} onChange={setQ} placeholder="Folio, cliente o teléfono" className="w-full sm:w-80" />} />
      <div className="grid grid-cols-1 pos:grid-cols-[minmax(0,1fr)_minmax(320px,.8fr)] gap-3 pos:min-h-0 pos:flex-1 pos:grid-rows-[minmax(0,1fr)]">
        <Card className={"overflow-hidden min-h-0 flex-col " + (sale ? "hidden pos:flex" : "flex")}>
          <div className="pos:overflow-y-auto min-h-0">
            {state.loading ? <Loading text="Cargando ventas…" /> : state.error ? <Empty icon="alert" title="No se pudieron cargar" text={state.error}><Btn icon="refresh" onClick={() => load(q)}>Reintentar</Btn></Empty>
              : state.sales.length === 0 ? <Empty icon="receipt" title={q ? "Ninguna venta coincide" : "Aún no hay ventas"} />
              : state.sales.map((s) => (
                <button key={s.id} type="button" aria-pressed={s.id === selId} onClick={() => setSelId(s.id)}
                  className={"w-full flex items-center gap-3 px-3 py-2 min-h-[62px] text-left border-b border-line transition-colors active:bg-brand-100 " + (s.id === selId ? "bg-brand-50 shadow-[inset_3px_0_0_#ea580c]" : "hover:bg-field")}>
                  <span className={"w-10 h-10 shrink-0 grid place-items-center rounded-xl " + (s.id === selId ? "bg-brand-600 text-white" : "bg-surf text-ink-500")}><Icon n={payIcon(s)} s={20} /></span>
                  <span className="min-w-0 flex-1"><span className="flex items-center gap-2 text-[14px] font-semibold text-ink-900"><span className="tnum">{s.folio}</span>{s.status !== "COMPLETED" && <Badge s={s.status} />}</span>
                    <span className="block text-[13px] text-ink-500 truncate">{whenShort(s.createdAt)} · {s.customerName || "Mostrador"}</span></span>
                  <span className={"fig text-[17px] " + (s.status === "CANCELLED" || s.status === "RETURNED" ? "text-ink-400 line-through" : "text-ink-900")}>{mx(s.total)}</span>
                </button>
              ))}
          </div>
        </Card>
        <Card className={"overflow-hidden min-h-0 flex-col " + (sale ? "flex" : "hidden pos:flex")}>
          {!sale ? <Empty icon="receipt" title="Elige una venta" text="Podrás ver el detalle, reimprimir el ticket, pedir factura o devolver." /> : <>
            <div className="flex items-center gap-1 px-2 py-2.5 border-b border-line shrink-0">
              <IconBtn icon="arrow" label="Volver a la lista" className="pos:hidden" onClick={() => setSelId(null)} />
              <div className="flex-1 px-2"><div className="flex items-center gap-2 font-display text-[19px] font-bold text-ink-900"><span className="tnum">{sale.folio}</span><Badge s={sale.status} /></div>
                <div className="text-[13px] text-ink-500">{whenShort(sale.createdAt)} · {sale.createdByName || "—"}</div></div>
            </div>
            <div className="p-4 space-y-2 pos:overflow-y-auto min-h-0 flex-1">
              {(sale.lines || []).map((l) => (
                <div key={l.id} className="flex justify-between gap-3 text-[14px]"><span className="min-w-0"><span className="block text-ink-900 font-medium truncate">{l.productName}</span>
                  <span className="tnum block text-[12px] text-ink-500">{num(l.quantity)} × {mx(l.unitPrice)}{num(l.returnedQty) > 0 && ` · devuelto ${num(l.returnedQty)}`}</span></span><span className="tnum text-ink-900">{mx(l.subtotal)}</span></div>
              ))}
              <div className="border-t border-line pt-2 space-y-1">
                {num(sale.discount) > 0 && <TotRow k="Descuento" v={"-" + mx(sale.discount)} />}
                {(sale.payments || []).filter((p) => num(p.amount) > 0).map((p, i) => <TotRow key={i} k={Retail.paymentLabel(p)} v={mx(p.amount)} />)}
                <TotRow strong k="Total" v={mx(sale.total)} />
                {num(sale.returnedTotal) > 0 && <><TotRow k="Devuelto" v={"-" + mx(sale.returnedTotal)} /><TotRow strong k="Queda" v={mx(value)} /></>}
              </div>
              {sale.invoiceStatus && <Note type={sale.invoiceStatus === "ISSUED" ? "ok" : "info"}>{sale.invoiceStatus === "ISSUED" ? `Facturada · ${sale.invoiceUuid}` : "Factura solicitada, falta emitirla."}</Note>}
            </div>
            <div className="p-3 border-t border-line grid grid-cols-2 gap-2 shrink-0">
              <Btn icon="printer" onClick={() => setOpen("ticket")}>Reimprimir</Btn>
              <Btn icon="file" disabled={!live || sale.invoiceStatus === "ISSUED"} onClick={() => setOpen("invoice")}>Factura</Btn>
              <Btn tone="soft" icon="return" className="col-span-2" disabled={!live} onClick={() => setOpen("return")}>Devolver artículos</Btn>
            </div>
          </>}
        </Card>
      </div>
      {open === "ticket" && sale && <ReceiptModal copy sale={sale} onClose={() => setOpen("")} />}
      {open === "invoice" && sale && <InvoiceModal sale={sale} onClose={() => setOpen("")} onDone={() => { setOpen(""); load(q); }} />}
      {open === "return" && sale && <ReturnModal sale={sale} onClose={() => setOpen("")} onDone={(r) => { setOpen(""); setDone(r); load(q); refreshCatalog(); }} />}
      {done && (
        <SlipModal title="Devolución" onClose={() => setDone(null)} rows={[["Venta", done.sale.folio], ...done.items, ["-", ""], ...done.refunds.map((r) => [r.method === "CREDIT" ? "Se descuenta de su deuda" : `Entregar en ${Retail.paymentLabel(r).toLowerCase()}`, mx(r.amount)]), ["Total devuelto", mx(done.total)]]}>
          <Note type="ok" className="mb-3">Devolución registrada. {done.refunds.map((r) => (r.method === "CASH" ? `Entrega ${mx(r.amount)} en efectivo.` : r.method === "CREDIT" ? `Se bajaron ${mx(r.amount)} de la deuda del cliente.` : r.method === "CARD_PRESENT" ? `Regresa ${mx(r.amount)} desde tu terminal.` : r.method === "TRANSFER" ? `Transfiere ${mx(r.amount)} al cliente.` : "")).join(" ")}</Note>
        </SlipModal>
      )}
    </div>
  );
}

function ReturnModal({ sale, onClose, onDone }) {
  const { shift, reloadShift } = useData();
  const { authorize } = usePerm();
  const [qty, setQty] = useState({});
  const [notes, setNotes] = useState("");
  const [restock, setRestock] = useState(true);
  // Una llave por ventana: un doble toque o un reintento no devuelve dos veces.
  const [clientReturnId] = useState(newId);
  const { busy, error, run } = useAction();
  const lines = (sale.lines || []).filter((l) => left(l) > 0);
  const chosen = lines.filter((l) => num(qty[l.id]) > 0);
  const all = lines.every((l) => num(qty[l.id]) >= left(l)) && chosen.length > 0;
  // Mismo cálculo que el servidor: cada línea lleva su parte del descuento.
  const factor = num(sale.subtotal) > 0 ? (num(sale.subtotal) - num(sale.discount)) / num(sale.subtotal) : 0;
  const estimate = all ? num(sale.total) - num(sale.returnedTotal) : chosen.reduce((s, l) => s + round2(num(l.subtotal) * (num(qty[l.id]) / num(l.quantity)) * factor), 0);
  const cash = (sale.payments || []).filter((p) => p.method === "CASH").reduce((s, p) => s + num(p.amount), 0);
  const set = (l, v) => setQty((x) => ({ ...x, [l.id]: Math.max(0, Math.min(left(l), v)) }));
  const submit = () => authorize("cancel_items", (token) => run(async () => {
    const r = await Retail.returnSale(sale.id, { lines: chosen.map((l) => ({ lineId: l.id, quantity: num(qty[l.id]) })), notes: notes.trim() || undefined, restock, clientReturnId }, token);
    if (getDevice().drawer && r.return.refunds.some((x) => x.method === "CASH")) kickDrawer();
    reloadShift().catch(() => {});
    onDone({ sale: r.sale, total: r.return.total, refunds: r.return.refunds, items: chosen.map((l) => [`${num(qty[l.id])} × ${l.productName}`, ""]) });
  }));
  return (
    <Modal wide title={`Devolver de ${sale.folio}`} onClose={onClose} footer={<>
      <Btn className="flex-1" onClick={onClose}>Cancelar</Btn>
      <Btn tone="primary" className="flex-1" busy={busy} disabled={!chosen.length || notes.trim().length < 3} onClick={submit}>Devolver {chosen.length > 0 && mx(estimate)}</Btn></>}>
      <div className="space-y-3">
        <div className="flex justify-between items-center"><span className="text-[14px] text-ink-500">¿Qué regresa el cliente?</span><Btn onClick={() => setQty(all ? {} : Object.fromEntries(lines.map((l) => [l.id, left(l)])))}>{all ? "Quitar todo" : "Todo"}</Btn></div>
        <div className="rounded-xl border border-line divide-y divide-line">
          {lines.map((l) => {
            const step = Number.isInteger(left(l)) ? 1 : left(l);
            return (
              <div key={l.id} className="flex items-center gap-3 px-3 py-1.5"><span className="flex-1 min-w-0"><span className="block text-[14px] text-ink-900 truncate">{l.productName}</span><span className="tnum block text-[12px] text-ink-500">compró {num(l.quantity)}{left(l) < num(l.quantity) && `, quedan ${left(l)}`} · {mx(l.unitPrice)}</span></span>
                <div className="flex items-center rounded-xl border border-line"><IconBtn icon="minus" s={16} label={`Devolver menos ${l.productName}`} disabled={!num(qty[l.id])} onClick={() => set(l, num(qty[l.id]) - step)} />
                  <span className="tnum min-w-[40px] text-center font-semibold text-ink-900">{num(qty[l.id])}</span><IconBtn icon="plus" s={16} label={`Devolver más ${l.productName}`} disabled={num(qty[l.id]) >= left(l)} onClick={() => set(l, num(qty[l.id]) + step)} /></div></div>
            );
          })}
        </div>
        <Fld label="Motivo"><input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} placeholder="Ej. medida equivocada, defecto" className={inputCls} /></Fld>
        <SetRow label="Regresar a la existencia" sub={restock ? "Está en buen estado y se puede vender" : "No se suma al inventario: está dañado"}><Toggle label="Regresar a la existencia" on={restock} set={setRestock} /></SetRow>
        {shift === null && cash > 0 && <Note type="warn">Para devolver efectivo hace falta abrir la caja primero.</Note>}
        {error && <Note type="error">{error}</Note>}
      </div>
    </Modal>
  );
}
