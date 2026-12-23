"use client";
import { useEffect, useRef, useState } from "react";
import * as Retail from "@/lib/retail";
import { cartTotals, cashSuggestions, itemCount, linePrice, lineTotal, round2 } from "@/lib/cart";
import { unitLabel } from "@/lib/giro";
import { useData, usePerm } from "./context";
import { InvoiceModal } from "./invoice";
import { ReceiptModal } from "./print";
import { Icon } from "./icons";
import { Btn, Card, Fld, IconBtn, Modal, Note, TotRow, Toggle, Visor, decimal, dialogOpen, hasMouse, inputCls, mx, num, useAction } from "./ui";

export function CheckoutScreen({ ticket, patch, go, onApprove, onPickCustomer }) {
  const { settings, storeInfo, priceLists, online, shift } = useData();
  const { can } = usePerm();
  const cart = ticket.cart;
  const [key, setKey] = useState("CASH");
  const [amt, setAmt] = useState("");
  const [lines, setLines] = useState([]);
  const [askShift, setAskShift] = useState(false);
  const { busy, run } = useAction();
  const amtRef = useRef(null);
  // Con el teclado de la pantalla a la vista no hace falta el de Android.
  const [ownPad] = useState(() => !hasMouse() && window.matchMedia("(min-width: 900px)").matches);

  const delivery = ticket.delivery || { on: false, fee: String(storeInfo?.deliveryFee || 0), address: "" };
  const setDelivery = (c) => patch({ delivery: { ...delivery, ...c } });
  const t = cartTotals(cart, { ...ticket, deliveryFee: delivery.on ? num(delivery.fee) : 0, ivaRate: settings.ivaRate });
  const options = Retail.PAY_OPTIONS.filter((o) => (o.key !== "QR" || settings.acceptQr) && (o.key !== "MSI" || settings.acceptMsi) && (o.key !== "CREDIT" || settings.acceptCredit));
  const opt = options.find((o) => o.key === key) || options[0];
  const isCash = opt.method === "CASH";
  const isCredit = opt.method === "CREDIT";

  const paid = round2(lines.reduce((s, l) => s + l.amount, 0));
  const remaining = Math.max(0, round2(t.total - paid));
  const typed = num(amt);
  // Vacío = "el resto": quien cobra exacto no tiene que teclear.
  const given = typed > 0 ? typed : remaining;
  const partial = typed > 0 && typed < remaining;
  const tooMuch = !isCash && typed > remaining;
  const change = round2(lines.reduce((s, l) => s + l.change, 0) + (isCash && remaining > 0 ? Math.max(0, given - remaining) : 0));

  const c = ticket.customer;
  // Un código de barras leído en este campo parece un billete enorme.
  const absurd = isCash && change >= 10000;
  const creditUsed = round2(lines.filter((l) => l.method === "CREDIT").reduce((s, l) => s + l.amount, 0) + (isCredit ? Math.min(given, remaining) : 0));
  const creditFree = c?.id ? round2(num(c.creditLimit) - num(c.balance)) : 0;
  const creditProblem = !creditUsed ? "" : !online ? "Sin internet no se puede vender a crédito: hay que revisar el saldo del cliente."
    : !c?.id ? "Elige al cliente que se lleva la venta a crédito."
    : creditUsed > creditFree ? `A ${c.name} le quedan ${mx(Math.max(0, creditFree))} de crédito.` : "";

  const payment = () => ({ method: opt.method, reference: opt.reference, label: opt.label, amount: round2(Math.min(given, remaining)), change: isCash ? Math.max(0, round2(given - remaining)) : 0 });
  const select = (k) => { setKey(k); setAmt(""); };
  const charge = () => run(async () => {
    const all = remaining > 0 ? [...lines, payment()] : lines;
    await onApprove({ totals: t, payments: all, change: round2(all.reduce((s, l) => s + l.change, 0)), delivery });
  });
  const submit = () => {
    if (blocked) return;
    if (partial) { setLines((l) => [...l, payment()]); setAmt(""); return; }
    if (shift === null) { setAskShift(true); return; }
    charge();
  };
  const badQty = cart.some((l) => !(num(l.qty) > 0));
  const blocked = busy || !cart.length || badQty || tooMuch || absurd || Boolean(creditProblem);

  useEffect(() => { if (isCash && hasMouse()) amtRef.current?.focus(); }, [isCash]);
  useEffect(() => {
    const h = (e) => {
      if (dialogOpen()) return;
      if (e.key === "F5") { e.preventDefault(); e.stopPropagation(); submit(); }
      else if (e.key === "F4") { e.preventDefault(); select(options[(options.findIndex((o) => o.key === opt.key) + 1) % options.length].key); }
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  });

  const sug = isCash ? cashSuggestions(remaining) : [];
  const key10 = (k) => setAmt((v) => (k === "del" ? v.slice(0, -1) : decimal(v + k).replace(/^0+(?=\d)/, "").slice(0, 9)));
  return (
    <div className="flex flex-col pos:grid pos:grid-cols-[minmax(0,1fr)_296px] xl:grid-cols-[minmax(0,1fr)_400px] gap-3 pos:h-full pos:min-h-0 pos:grid-rows-[minmax(0,1fr)]">
      <Card className="p-3 pos:overflow-y-auto min-h-0 flex flex-col pos:grid pos:grid-cols-[164px_minmax(0,1fr)] xl:grid-cols-[230px_minmax(0,1fr)] gap-3 pos:content-start">
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-1 pos:h-12">
            <IconBtn icon="arrow" label="Volver a la venta" onClick={() => go("venta")} />
            <h1 className="font-display text-[22px] font-bold text-ink-900">Cobrar</h1>
          </div>
          <div role="radiogroup" aria-label="Forma de pago" className="grid grid-cols-2 sm:grid-cols-3 pos:grid-cols-1 gap-2">
            {options.map((o) => {
              const on = o.key === opt.key;
              return (
                <button key={o.key} type="button" role="radio" aria-checked={on} onClick={() => select(o.key)}
                  className={"flex items-center gap-2.5 pl-1.5 pr-2 min-h-[52px] pos:min-h-[50px] xl:min-h-[60px] rounded-xl border text-left transition duration-100 active:scale-[.97] outline-none focus-visible:ring-2 focus-visible:ring-brand-500 " + (on ? "border-brand-600 ring-1 ring-brand-600 bg-brand-50" : "border-line bg-card hover:bg-surf")}>
                  <span className={"w-9 h-9 shrink-0 grid place-items-center rounded-lg transition-colors " + (on ? "bg-brand-600 text-white" : "bg-surf text-ink-500")}><Icon n={o.icon} s={20} /></span>
                  <span className="min-w-0"><span className="block text-[13px] xl:text-[15px] font-semibold text-ink-900 leading-tight">{o.label}</span><span className="hidden xl:block text-[12px] text-ink-500 truncate">{o.sub}</span></span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-2 min-w-0 pos:pl-3 pos:border-l border-line">
          <label className="block">
            <span className="flex items-baseline justify-between text-[13px] font-medium text-ink-700 mb-1"><span>{isCash ? "¿Con cuánto paga?" : "Cantidad a cobrar"}</span>{lines.length > 0 && <span className="tnum text-brand-700 font-semibold">Faltan {mx(remaining)}</span>}</span>
            <input ref={amtRef} aria-label={isCash ? "¿Con cuánto paga?" : "Cantidad a cobrar"} value={amt} onChange={(e) => setAmt(decimal(e.target.value))} onFocus={(e) => e.target.select()} inputMode={ownPad ? "none" : "decimal"} autoComplete="off" placeholder={mx(remaining)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } }}
              className={inputCls + " !h-[60px] fig text-right !text-[30px]"} />
          </label>
          {sug.length > 0 && (
            <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${sug.length}, minmax(0, 1fr))` }}>
              {sug.map((v, i) => <Btn key={v} tone="soft" className="!px-1 tnum !text-[15px]" onClick={() => setAmt(String(v))}>{i === 0 ? "Exacto" : mx(v).replace(/\.00$/, "")}</Btn>)}
            </div>
          )}
          {/* Teclado propio: el de Android tapa media tablet justo al cobrar. */}
          <div className="hidden pos:grid grid-cols-3 gap-2" role="group" aria-label="Teclado de cantidad">
            {["7", "8", "9", "4", "5", "6", "1", "2", "3", ".", "0", "del"].map((k) => (
              <button key={k} type="button" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => key10(k)} aria-label={k === "del" ? "Borrar último número" : k === "." ? "Punto" : `Tecla ${k}`}
                className="fig h-12 xl:h-14 rounded-xl border border-line bg-field text-[21px] text-ink-900 grid place-items-center transition duration-75 hover:bg-surf active:scale-95 active:bg-brand-100">
                {k === "del" ? <Icon n="backspace" s={23} cls="text-ink-500" /> : k}</button>
            ))}
          </div>
          {isCash && (
            <div className={"flex items-center justify-between rounded-xl px-3 min-h-[48px] border " + (change > 0 ? "bg-emerald-50 border-emerald-600/30 text-emerald-700" : "border-line text-ink-500")}><span className="text-[14px] font-medium">Cambio</span>
              <span aria-live="polite" className="fig text-[26px]">{mx(change)}</span></div>
          )}
          {["CARD_PRESENT", "TRANSFER"].includes(opt.method) && <Note>Cobra primero en tu terminal o confirma que llegó el dinero. La caja solo registra el pago; no está conectada al banco.</Note>}
          {tooMuch && <Note type="error">Solo faltan {mx(remaining)}. Con {opt.label.toLowerCase()} no se entrega cambio.</Note>}
          {absurd && <Note type="error">Revisa la cantidad: el cambio sería de {mx(change)}.</Note>}
          {creditProblem && <Note type="error">{creditProblem}</Note>}
          {isCredit && !creditProblem && c && <Note>{c.name} quedará debiendo <b className="tnum">{mx(num(c.balance) + creditUsed)}</b> de un límite de <span className="tnum">{mx(c.creditLimit)}</span>.</Note>}
          {isCredit && !c?.id && <Btn icon="users" onClick={onPickCustomer}>Elegir cliente</Btn>}
          {lines.length > 0 && (
            <div className="rounded-xl border border-line divide-y divide-line">
              {lines.map((l, i) => (
                <div key={i} className="a-added flex items-center gap-2 pl-3 text-[14px]"><Icon n="check" s={16} cls="text-emerald-700" /><span className="flex-1 text-ink-700">{l.label}</span>
                  <span className="fig text-ink-900">{mx(l.amount)}</span><IconBtn icon="x" s={15} label={`Quitar pago de ${mx(l.amount)}`} onClick={() => setLines((x) => x.filter((_, j) => j !== i))} /></div>
              ))}
            </div>
          )}
        </div>
      </Card>

      <div className="contents pos:flex pos:flex-col gap-3 min-h-0">
      <Card className="flex flex-col pos:flex-1 min-h-0 overflow-hidden">
        <div className="p-3 space-y-3 pos:overflow-y-auto min-h-0 flex-1">
          <div className="divide-y divide-line px-1">
            {cart.map((l) => (
              <div key={l.key} data-testid="checkout-row" className="flex justify-between gap-3 py-1.5 text-[13px]">
                <span className="min-w-0"><span className="block text-ink-900 font-medium truncate">{l.name}</span><span className="tnum text-ink-500">{num(l.qty)} {unitLabel(l.unit)} × {mx(linePrice(l, ticket.priceListId))}</span></span>
                <span className="tnum text-ink-900 font-semibold">{mx(lineTotal(l, ticket.priceListId))}</span>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Btn icon="users" onClick={onPickCustomer} className="flex-1 !justify-start !px-3 min-w-0"><span className="truncate">{c ? [c.name, c.phone].filter(Boolean).join(" · ") : "Agregar cliente"}</span></Btn>
            {c && <IconBtn icon="x" label="Quitar cliente" onClick={() => patch({ customer: null })} />}
          </div>
          {priceLists.length > 0 && (
            <label className="flex items-center gap-2 text-[13px] text-ink-500">Precio
              <select data-testid="price-list-select-checkout" value={ticket.priceListId || ""} onChange={(e) => patch({ priceListId: e.target.value || null })} className={inputCls + " !text-[14px] flex-1"}>
                <option value="">Catálogo</option>{priceLists.map((pl) => <option key={pl.id} value={pl.id}>{pl.name}</option>)}
              </select></label>
          )}
          {storeInfo?.hasDelivery !== false && (
            <div className="rounded-xl border border-line px-3">
              <div className="flex items-center justify-between"><span className="flex items-center gap-2 text-[14px] text-ink-900"><Icon n="truck" s={18} cls="text-ink-500" />Entrega a domicilio</span><Toggle label="Entrega a domicilio" on={delivery.on} set={(on) => setDelivery({ on })} /></div>
              {delivery.on && <div className="space-y-2 pb-3">
                <Fld label="Costo de envío"><input value={delivery.fee} onChange={(e) => setDelivery({ fee: decimal(e.target.value) })} inputMode="decimal" className={inputCls + " tnum text-right"} /></Fld>
                <Fld label="Dirección o referencia"><input value={delivery.address} onChange={(e) => setDelivery({ address: e.target.value })} maxLength={300} placeholder="Calle, colonia, referencia" className={inputCls} /></Fld>
              </div>}
            </div>
          )}
        </div>
      </Card>
        <div className="sticky -bottom-3 -mx-3 px-3 py-2 bg-surf border-t border-line pos:static pos:m-0 pos:p-0 pos:border-0 shrink-0 space-y-2">
          {(t.discount > 0 || t.deliveryFee > 0) && <TotRow k="Subtotal" v={mx(t.subtotal)} />}
          {t.discount > 0 && <TotRow k="Descuento" v={"-" + mx(t.discount)} />}
          {t.deliveryFee > 0 && <TotRow k="Envío" v={mx(t.deliveryFee)} />}
          <div className="flex pos:flex-col gap-2">
          <Visor className="flex-1 min-w-0 text-right !px-3 !py-1.5 pos:!px-4 pos:!py-3">
            <div className="flex justify-between gap-2 text-[12px] pos:text-[13px] text-rail-ink"><span>Total</span><span className="tnum">{itemCount(cart)} {itemCount(cart) === 1 ? "artículo" : "artículos"}</span></div>
            <div data-testid="checkout-total" className="fig text-[24px] pos:text-[36px] leading-[1.15]">{mx(t.total)}</div>
          </Visor>
          {shift === null && <Note type="warn">No hay caja abierta: esta venta no entraría al corte.</Note>}
          {!online && <Note type="warn">Sin conexión: la venta se guarda aquí y se envía sola después.</Note>}
          <Btn tone="primary" testid="btn-confirmar-cobro" busy={busy} disabled={blocked} onClick={submit} className="w-[46%] pos:w-full !px-2 !min-h-[60px] !text-[16px] pos:!text-[18px] flex-wrap !gap-x-1.5 !gap-y-0 font-display !font-bold tnum">
            {busy ? "Registrando…" : badQty ? "Revisa las cantidades" : partial ? <>Agregar pago de <span>{mx(typed)}</span></> : <>Cobrar <span>{mx(t.total)}</span></>}
          </Btn>
          </div>
        </div>
      </div>
      {askShift && <NoShiftModal canSkip={!settings.requireShift} online={online} onClose={() => setAskShift(false)} onReady={() => { setAskShift(false); charge(); }} admin={can("manage_users")} />}
    </div>
  );
}

/** Cobrar sin caja abierta era silencioso: el dinero no aparecía en ningún corte. */
function NoShiftModal({ canSkip, online, onClose, onReady }) {
  const { reloadShift } = useData();
  const [float, setFloat] = useState("");
  const { busy, error, run } = useAction();
  const open = () => run(async () => {
    // 409 = otra tablet la abrió hace un momento: también sirve.
    try { await Retail.openShift(num(float)); } catch (e) { if (e?.status !== 409) throw e; }
    await reloadShift();
    onReady();
  });
  return (
    <Modal title="No hay caja abierta" onClose={onClose} footer={<>
      {canSkip && <Btn className="flex-1" testid="btn-cobrar-sin-caja" onClick={onReady}>Cobrar sin caja</Btn>}
      <Btn tone="primary" className="flex-1" busy={busy} disabled={!online} onClick={open}>Abrir caja y cobrar</Btn>
    </>}>
      <p className="text-[14px] text-ink-700 mb-3">Sin caja abierta, esta venta no aparece en ningún corte y el efectivo no va a cuadrar.{!canSkip && " Tu tienda pide abrir caja antes de cobrar."}</p>
      <Fld label="Efectivo con el que empiezas"><input data-autofocus value={float} onChange={(e) => setFloat(decimal(e.target.value))} inputMode="decimal" placeholder="0.00" className={inputCls + " tnum text-right !text-xl"} /></Fld>
      {!online && <Note type="warn" className="mt-3">Para abrir la caja hace falta conexión.</Note>}
      {error && <Note type="error" className="mt-3">{error}</Note>}
    </Modal>
  );
}

export function SuccessScreen({ sale, change, balance, newSale }) {
  const { online } = useData();
  const [open, setOpen] = useState("");
  const [asked, setAsked] = useState(false);
  const pending = !sale.folio;
  const methods = (sale.payments || []).map((p) => Retail.paymentLabel(p));
  return (
    <Card className="pos:h-full p-4 pos:p-5 grid pos:grid-cols-2 gap-5 content-center pos:content-stretch pos:overflow-y-auto">
      {/* Lo que el cajero necesita ahora: cuánto dinero regresar. */}
      <div className="rounded-2xl bg-rail text-white p-6 flex flex-col justify-center text-center min-h-[230px]">
        <div className={"a-rise w-16 h-16 mx-auto rounded-full grid place-items-center shrink-0 text-rail " + (pending ? "bg-amber-500" : "bg-[#4ade80]")}><Icon n={pending ? "clock" : "check"} s={36} sw={2.8} cls={pending ? "" : "a-draw"} /></div>
        {change > 0 ? <>
          <div className="mt-4 text-[15px] text-rail-ink">Cambio</div>
          <div data-testid="sale-success-change" className="fig text-[52px] leading-none text-[#86efac] mt-1">{mx(change)}</div>
        </> : <div className="font-display text-[26px] font-bold mt-4">{pending ? "Guardada" : "Cobrada"}</div>}
      </div>
      <div className="flex flex-col justify-center gap-4 min-w-0">
        <div>
          <h1 className="font-display text-[26px] leading-8 font-bold text-ink-900">{pending ? "Venta guardada en esta caja" : "Venta registrada"}</h1>
          <p className="text-[14px] text-ink-500">{pending ? "Se enviará sola en cuanto vuelva la conexión." : <>Folio <span className="tnum font-semibold text-ink-700" data-testid="sale-success-folio">{sale.folio}</span></>}</p>
        </div>
        <div className="border-y border-line py-3 space-y-1.5">
          <div className="flex items-baseline justify-between gap-3"><span className="text-[14px] text-ink-500">Total · {[...new Set(methods)].join(" + ")}</span><span data-testid="sale-success-total" className="fig text-[24px] text-ink-900">{mx(sale.total)}</span></div>
          {balance !== undefined && <div className="flex items-baseline justify-between gap-3"><span className="text-[14px] text-ink-500">Saldo del cliente</span><span className="fig text-[20px] text-ink-900">{mx(balance)}</span></div>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Btn icon="printer" className="flex-1" onClick={() => setOpen("ticket")}>Ticket</Btn>
          {!pending && <Btn icon="file" className="flex-1" disabled={!online || asked} onClick={() => setOpen("invoice")}>{asked ? "Factura solicitada" : "Pidió factura"}</Btn>}
          <Btn tone="primary" icon="cart" className="basis-full !min-h-[60px] !text-[18px] font-display !font-bold" onClick={newSale}>Nueva venta</Btn>
        </div>
      </div>
      {open === "ticket" && <ReceiptModal sale={sale} balance={balance} onClose={() => setOpen("")} />}
      {open === "invoice" && <InvoiceModal sale={sale} onClose={() => setOpen("")} onDone={() => { setAsked(true); setOpen(""); }} />}
    </Card>
  );
}
