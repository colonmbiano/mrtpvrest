"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import * as Retail from "@/lib/retail";
import { round2 } from "@/lib/cart";
import { getDevice } from "@/lib/device";
import { isAdmin, useData } from "./context";
import { EMPTY_FISCAL, FiscalFields } from "./invoice";
import { SlipModal, kickDrawer } from "./print";
import { Icon } from "./icons";
import { Avatar, Btn, Card, Empty, Fld, IconBtn, Loading, Modal, Note, ScreenHead, SearchField, Segmented, TotRow, decimal, inputCls, mx, newId, num, useAction, whenShort } from "./ui";

function useCustomers(q, debt = false) {
  const { online } = useData();
  const [state, setState] = useState({ loading: true, list: [], error: "" });
  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    try { const list = await Retail.fetchCustomers({ q, debt, limit: 100 }); if (mine === turn.current) setState({ loading: false, list, error: "" }); }
    catch (e) { if (mine === turn.current) setState({ loading: false, list: [], error: e?.message || "No se pudieron cargar los clientes." }); }
  }, [q, debt]);
  useEffect(() => { if (!online) return undefined; const t = setTimeout(load, q ? 300 : 0); return () => clearTimeout(t); }, [load, online, q]);
  return { ...state, reload: load };
}
const free = (c) => round2(num(c.creditLimit) - num(c.balance));

/** Elegir quién compra: uno registrado, o solo nombre y teléfono para el ticket. */
export function CustomerPicker({ current, onPick, onClose }) {
  const { online } = useData();
  const [q, setQ] = useState("");
  const [form, setForm] = useState(false);
  const { loading, list, error } = useCustomers(q);
  const [name, setName] = useState(current?.id ? "" : current?.name || "");
  const [phone, setPhone] = useState(current?.id ? "" : current?.phone || "");
  if (form) return <CustomerForm initial={{ name: q }} onClose={() => setForm(false)} onSaved={onPick} />;
  return (
    <Modal title="Cliente" onClose={onClose}>
      {online ? <>
        <SearchField value={q} onChange={setQ} placeholder="Nombre, teléfono o RFC" />
        <div className="mt-2 rounded-xl border border-line divide-y divide-line max-h-[38dvh] overflow-y-auto">
          {loading ? <Loading /> : error ? <Note type="error">{error}</Note> : list.map((c) => (
            <button key={c.id} type="button" onClick={() => onPick(c)} className="w-full flex items-center gap-3 px-2 min-h-[56px] text-left transition-colors hover:bg-field active:bg-brand-100"><Avatar name={c.name} /><span className="min-w-0 flex-1"><span className="block text-[14px] font-semibold text-ink-900 truncate">{c.name}</span><span className="tnum block text-[12px] text-ink-500">{c.phone || "Sin teléfono"}</span></span>
              {num(c.creditLimit) > 0 && <span className="tnum text-[12px] text-ink-500 text-right">Crédito libre<br /><b className="text-ink-900">{mx(Math.max(0, free(c)))}</b></span>}</button>))}
          {!loading && !error && !list.length && <p className="px-3 py-4 text-[14px] text-ink-500 text-center">Ningún cliente registrado coincide.</p>}
        </div>
        <Btn icon="plus" className="w-full mt-2" onClick={() => setForm(true)}>Registrar cliente nuevo</Btn>
      </> : <Note type="warn">Sin conexión no se pueden buscar clientes registrados.</Note>}
      <div className="mt-4 pt-4 border-t border-line">
        <div className="text-[13px] text-ink-500 mb-2">O solo para este ticket</div>
        <div className="grid sm:grid-cols-2 gap-2"><input aria-label="Nombre" value={name} onChange={(e) => setName(e.target.value)} placeholder="Nombre" maxLength={160} className={inputCls} /><input aria-label="Teléfono" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="Teléfono" maxLength={30} className={inputCls} /></div>
        <Btn className="w-full mt-2" disabled={!name.trim()} onClick={() => onPick({ name: name.trim(), phone: phone.trim() })}>Usar estos datos</Btn>
      </div>
    </Modal>
  );
}

export function CustomerForm({ initial = {}, onClose, onSaved }) {
  const { session, priceLists, notify } = useData();
  const [v, setV] = useState(() => ({ ...EMPTY_FISCAL, name: "", phone: "", notes: "", priceListId: "", ...Object.fromEntries(Object.entries(initial).filter(([, x]) => x != null)) }));
  const [limit, setLimit] = useState(initial.creditLimit != null ? String(num(initial.creditLimit)) : "");
  const { busy, error, run } = useAction();
  const admin = isAdmin(session);
  const save = () => run(async () => {
    const pick = (keys) => Object.fromEntries(keys.map((k) => [k, v[k]]));
    const c = await Retail.saveCustomer(initial.id || null, {
      ...pick(["name", "phone", "email", "notes", "rfc", "legalName", "taxRegime", "postalCode", "cfdiUse"]), priceListId: v.priceListId || null,
      ...(admin ? { creditLimit: num(limit) } : {}),
    });
    notify(initial.id ? "Cliente actualizado" : `${c.name} quedó registrado`);
    onSaved(c);
  });
  return (
    <Modal wide title={initial.id ? "Editar cliente" : "Cliente nuevo"} onClose={onClose} footer={<><Btn className="flex-1" onClick={onClose}>Cancelar</Btn><Btn tone="primary" className="flex-1" busy={busy} disabled={v.name.trim().length < 2} onClick={save}>Guardar</Btn></>}>
      <div className="grid sm:grid-cols-2 gap-3">
        <Fld label="Nombre"><input data-autofocus value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} maxLength={160} className={inputCls} /></Fld>
        <Fld label="Teléfono"><input value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} inputMode="tel" maxLength={30} className={inputCls + " tnum"} /></Fld>
        {priceLists.length > 0 && <Fld label="Lista de precios"><select value={v.priceListId} onChange={(e) => setV({ ...v, priceListId: e.target.value })} className={inputCls}><option value="">La normal</option>{priceLists.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Fld>}
        <Fld label="Límite de crédito" hint={admin ? "0 = no se le fía" : "Solo un encargado lo puede cambiar"}><input value={limit} disabled={!admin} onChange={(e) => setLimit(decimal(e.target.value))} inputMode="decimal" placeholder="0.00" className={inputCls + " tnum text-right disabled:opacity-60"} /></Fld>
        <Fld label="Notas" className="sm:col-span-2"><input value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} maxLength={500} className={inputCls} /></Fld>
      </div>
      <details className="mt-4" open={Boolean(initial.rfc)}><summary className="min-h-[44px] flex items-center cursor-pointer text-[14px] font-semibold text-brand-700">Datos para facturar</summary><FiscalFields v={v} set={setV} /></details>
      {error && <Note type="error" className="mt-3">{error}</Note>}
    </Modal>
  );
}

const ENTRY = { CHARGE: ["Compra a crédito", "+"], PAYMENT: ["Abono", "-"], REFUND: ["Devolución", "-"] };

export function CustomersScreen() {
  const { online } = useData();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("all");
  const { loading, list, error, reload } = useCustomers(q, filter === "debt");
  const [selId, setSelId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [open, setOpen] = useState("");
  const [slip, setSlip] = useState(null);
  const loadDetail = useCallback(async (id) => { try { setDetail(await Retail.fetchCustomer(id)); } catch (e) { setDetail({ error: e?.message }); } }, []);
  const choose = (id) => { setSelId(id); setDetail(null); if (id) loadDetail(id); };
  const c = detail?.customer;
  if (!online) return <><ScreenHead title="Clientes" /><Card><Empty icon="offline" title="Sin conexión" text="El saldo de cada cliente está en el servidor. Aparecerá al volver la conexión." /></Card></>;
  return (
    <div className="flex flex-col pos:h-full pos:min-h-0">
      <ScreenHead title="Clientes" right={<><SearchField value={q} onChange={setQ} placeholder="Nombre, teléfono o RFC" className="w-full sm:w-60" /><Segmented label="Filtro" value={filter} set={setFilter} options={[["all", "Todos"], ["debt", "Deben"]]} /><Btn tone="primary" icon="plus" onClick={() => setOpen("new")}>Nuevo</Btn></>} />
      <div className="grid grid-cols-1 pos:grid-cols-[minmax(0,1fr)_minmax(320px,.8fr)] gap-3 pos:min-h-0 pos:flex-1 pos:grid-rows-[minmax(0,1fr)]">
        <Card className={"overflow-hidden min-h-0 flex-col " + (selId ? "hidden pos:flex" : "flex")}><div className="pos:overflow-y-auto min-h-0">
          {loading ? <Loading text="Cargando clientes…" /> : error ? <Empty icon="alert" title="No se pudieron cargar" text={error}><Btn icon="refresh" onClick={reload}>Reintentar</Btn></Empty>
            : !list.length ? <Empty icon="users" title={q || filter === "debt" ? "Nadie coincide" : "Aún no hay clientes"} text={q || filter === "debt" ? "" : "Regístralos para venderles a crédito, darles su precio o facturarles."} />
            : list.map((x) => (
              <button key={x.id} type="button" aria-pressed={x.id === selId} onClick={() => choose(x.id)} className={"w-full flex items-center gap-3 px-3 min-h-[62px] text-left border-b border-line transition-colors active:bg-brand-100 " + (x.id === selId ? "bg-brand-50 shadow-[inset_3px_0_0_#ea580c]" : "hover:bg-field")}><Avatar name={x.name} />
                <span className="min-w-0 flex-1"><span className="block text-[14px] font-semibold text-ink-900 truncate">{x.name}</span><span className="tnum block text-[13px] text-ink-500">{x.phone || "Sin teléfono"}</span></span>
                {num(x.balance) > 0 && <span className="text-right text-[12px] text-ink-500">Debe<br /><b className="fig text-[17px] text-red-700">{mx(x.balance)}</b></span>}</button>))}
        </div></Card>
        <Card className={"overflow-hidden min-h-0 flex-col " + (selId ? "flex" : "hidden pos:flex")}>
          {!selId ? <Empty icon="users" title="Elige un cliente" text="Verás su saldo, sus compras a crédito y sus abonos." /> : !detail ? <Loading /> : !c ? <Empty icon="alert" title="No se pudo cargar" text={detail.error}><Btn onClick={() => choose(null)}>Volver</Btn></Empty> : <>
            <div className="flex items-center gap-1 px-2 py-2 border-b border-line shrink-0"><IconBtn icon="arrow" label="Volver a la lista" className="pos:hidden" onClick={() => choose(null)} />
              <Avatar name={c.name} className="ml-1" /><div className="flex-1 min-w-0 px-2"><div className="font-display text-[18px] font-bold text-ink-900 truncate">{c.name}</div><div className="tnum text-[13px] text-ink-500">{c.phone || "Sin teléfono"}{c.rfc && ` · ${c.rfc}`}</div></div><IconBtn icon="pencil" label="Editar cliente" onClick={() => setOpen("edit")} /></div>
            <div className="p-4 pos:overflow-y-auto min-h-0 flex-1">
              <CreditMeter c={c} />
              <div className="mt-3 divide-y divide-line border-t border-line">
                {detail.entries.map((e) => { const [t, sign] = ENTRY[e.type] || [e.type, ""]; return (
                  <div key={e.id} className="flex items-center gap-3 py-2 text-[14px]"><span className="flex-1 min-w-0"><span className="block text-ink-900">{t}{e.sale && <span className="tnum"> · {e.sale.folio}</span>}{e.type === "PAYMENT" && e.method && ` en ${Retail.paymentLabel(e).toLowerCase()}`}</span><span className="block text-[12px] text-ink-500">{whenShort(e.createdAt)}{e.createdByName && ` · ${e.createdByName}`}</span></span>
                    <span className={"fig text-[15px] " + (sign === "+" ? "text-red-700" : "text-emerald-700")}>{sign}{mx(Math.abs(num(e.amount)))}</span></div>); })}
                {!detail.entries.length && <p className="py-3 text-[13px] text-ink-500">Sin compras a crédito ni abonos.</p>}
              </div>
            </div>
            <div className="p-3 border-t border-line shrink-0"><Btn tone="primary" icon="dollar" className="w-full !min-h-[52px] !text-[16px]" disabled={!(num(c.balance) > 0)} onClick={() => setOpen("pay")}>Registrar abono</Btn></div>
          </>}
        </Card>
      </div>
      {open === "new" && <CustomerForm onClose={() => setOpen("")} onSaved={(x) => { setOpen(""); reload(); choose(x.id); }} />}
      {open === "edit" && c && <CustomerForm initial={c} onClose={() => setOpen("")} onSaved={(x) => { setOpen(""); reload(); choose(x.id); }} />}
      {open === "pay" && c && <PaymentModal customer={c} onClose={() => setOpen("")} onDone={(r, method) => { setOpen(""); reload(); loadDetail(c.id); setSlip({ amount: Math.abs(num(r.entry.amount)), balance: num(r.customer.balance), method, name: c.name }); }} />}
      {slip && <SlipModal title="Abono" onClose={() => setSlip(null)} rows={[["Cliente", slip.name], ["Forma de pago", slip.method], ["Abonó", mx(slip.amount)], ["Saldo pendiente", mx(slip.balance)]]}><Note type="ok" className="mb-3">Abono registrado.</Note></SlipModal>}
    </div>
  );
}

/** Cuánto debe contra su límite. Ámbar desde 80 %: ya casi no se le puede fiar. */
function CreditMeter({ c }) {
  const owed = num(c.balance);
  const limit = num(c.creditLimit);
  const used = limit > 0 ? Math.min(1, owed / limit) : owed > 0 ? 1 : 0;
  return (
    <div className="rounded-xl border border-line bg-field p-3.5">
      <div className="text-[13px] text-ink-500">Debe</div>
      <div className={"fig text-[30px] leading-9 " + (owed > 0 ? "text-red-700" : "text-ink-900")}>{mx(owed)}</div>
      <div className="h-2.5 rounded-full bg-line overflow-hidden my-2.5" aria-hidden="true"><div className={"h-full rounded-full " + (used >= 1 ? "bg-red-600" : used >= 0.8 ? "bg-amber-500" : "bg-brand-500")} style={{ width: `${used * 100}%` }} /></div>
      {limit > 0 ? <div className="flex justify-between gap-3 text-[13px] text-ink-500"><span>Puede llevar <b className="tnum text-ink-900">{mx(Math.max(0, free(c)))}</b></span><span>Límite <span className="tnum">{mx(limit)}</span></span></div>
        : <div className="text-[13px] text-ink-500">Sin límite de crédito: no se le fía.</div>}
    </div>
  );
}

function PaymentModal({ customer, onClose, onDone }) {
  const { shift } = useData();
  const [amt, setAmt] = useState("");
  const [method, setMethod] = useState("CASH");
  const [clientEntryId] = useState(newId);
  const { busy, error, run } = useAction();
  const debt = num(customer.balance);
  const n = round2(num(amt));
  const noShift = method === "CASH" && shift === null;
  const save = () => run(async () => {
    const r = await Retail.payCustomer(customer.id, { amount: n, method, clientEntryId });
    if (method === "CASH" && getDevice().drawer) kickDrawer();
    onDone(r, Retail.paymentLabel({ method }));
  });
  return (
    <Modal title={`Abono de ${customer.name}`} onClose={onClose} footer={<><Btn className="flex-1" onClick={onClose}>Cancelar</Btn><Btn tone="primary" className="flex-1" busy={busy} disabled={!(n > 0) || n > debt || noShift} onClick={save}>Registrar {n > 0 && mx(n)}</Btn></>}>
      <div className="space-y-4">
        <TotRow strong k="Debe" v={mx(debt)} />
        <Segmented label="Forma de pago" value={method} set={setMethod} options={[["CASH", "Efectivo"], ["CARD_PRESENT", "Tarjeta"], ["TRANSFER", "Transferencia"]]} />
        <Fld label="Cantidad"><input data-autofocus value={amt} onChange={(e) => setAmt(decimal(e.target.value))} inputMode="decimal" placeholder="0.00" className={inputCls + " tnum text-right !text-xl"} /></Fld>
        <Btn className="w-full" onClick={() => setAmt(String(debt))}>Liquidar todo</Btn>
        {n > debt && <Note type="error">Solo debe {mx(debt)}.</Note>}
        {noShift && <Note type="warn"><Icon n="alert" s={15} cls="inline mr-1" />Abre la caja antes de recibir un abono en efectivo.</Note>}
        {error && <Note type="error">{error}</Note>}
      </div>
    </Modal>
  );
}
