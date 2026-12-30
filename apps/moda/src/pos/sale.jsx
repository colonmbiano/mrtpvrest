"use client";
import { useState } from "react";
import * as Retail from "@/lib/retail";
import { attrLabel, baseToPackages, canEnterByPackage, giroConfig, isBulkUnit, packagesToBase, round3, unitLabel } from "@/lib/giro";
import { addLine, cartTotals, discountAmount, itemCount, linePrice, lineTotal } from "@/lib/cart";
import { useData, useGiro, useProducts, usePerm } from "./context";
import { LabelModal } from "./print";
import { Icon } from "./icons";
import { Avatar, Btn, Card, Empty, Fld, IconBtn, Modal, Note, Segmented, Stock, Thumb, TotRow, Visor, decimal, inputCls, mx, num, swatch } from "./ui";

const plain = (v) => (v && v !== "Único" && v !== "Única" ? v : "");

/** Existencia de la variante que está en el carrito. */
function stockFor(p, l) {
  if (!p) return null;
  const row = p.matrix[l.color];
  const i = p.sizes.indexOf(l.size);
  return p.skuId || !row || i < 0 ? p.stock : row[i];
}

/** Ventas en curso. Cada pestaña es un botón y su ✕ es otro, uno junto al otro. */
export function TicketTabs({ tickets, activeId, onSwitch, onAdd, onClose }) {
  return (
    <div className="flex items-stretch gap-2 overflow-x-auto shrink-0 -m-0.5 p-0.5 [scrollbar-width:none]" role="group" aria-label="Ventas en espera">
      {tickets.map((t, i) => {
        const on = t.id === activeId;
        return (
          <div key={t.id} className={"flex items-center rounded-xl border shrink-0 transition-colors " + (on ? "bg-card border-brand-600 ring-1 ring-brand-600 shadow-card" : "bg-transparent border-line hover:bg-card")}>
            <button type="button" onClick={() => onSwitch(t.id)} aria-pressed={on} className="min-h-[46px] pl-3.5 pr-1 text-left rounded-l-xl">
              <span className={"block text-[13px] font-semibold " + (on ? "text-brand-700" : "text-ink-700")}>{t.customer?.name || `Venta ${i + 1}`}</span>
              <span className="tnum block text-[12px] text-ink-500">{itemCount(t.cart)} art · {mx(cartTotals(t.cart, t).total)}</span>
            </button>
            <IconBtn icon="x" s={16} label={`Cerrar venta ${i + 1}`} className="!h-[46px]" onClick={() => onClose(t.id)} />
          </div>
        );
      })}
      <Btn icon="plus" onClick={onAdd} className="shrink-0 !bg-transparent border-dashed !border-ink-400 hover:!bg-card">Nueva</Btn>
    </div>
  );
}

/** Cantidad editable. Mientras se teclea manda el texto local ("2." o vacío no
 *  son números todavía); al salir, un valor inválido regresa al anterior. */
function QtyInput({ l, onQty }) {
  const pack = l.byPackage ? l.unitsPerPackage || 1 : 1;
  const free = l.byPackage || isBulkUnit(l.unit);
  const shown = l.byPackage ? baseToPackages(num(l.qty), pack) : num(l.qty);
  const [text, setText] = useState(null);
  const type = (raw) => {
    const v = free ? decimal(raw) : raw.replace(/\D/g, "");
    setText(v);
    const n = l.byPackage ? packagesToBase(num(v), pack) : num(v);
    // Una pieza no se vende en fracciones, aunque se capture media caja.
    if (n > 0) onQty(round3(isBulkUnit(l.unit) ? n : Math.max(1, Math.round(n))));
  };
  const step = (d) => { setText(null); onQty(round3(Math.max(pack, num(l.qty) + d * pack))); };
  const what = l.byPackage ? `Cajas de ${l.name}` : `Cantidad de ${l.name}`;
  return (
    <div className="flex items-center rounded-xl border border-line bg-field">
      <IconBtn icon="minus" s={16} label={`Restar ${l.name}`} disabled={num(l.qty) <= pack} onClick={() => step(-1)} />
      <input data-testid="cart-qty-input" aria-label={what} inputMode={free ? "decimal" : "numeric"} autoComplete="off"
        value={text ?? String(shown)} onChange={(e) => type(e.target.value)} onFocus={(e) => e.target.select()} onBlur={() => setText(null)}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
        className="fig w-12 sm:w-14 pos:w-11 xl:w-14 h-12 text-center text-[17px] text-ink-900 bg-transparent outline-none rounded-md focus:bg-card focus:ring-2 focus:ring-brand-500" />
      <IconBtn icon="plus" s={16} label={`Sumar ${l.name}`} onClick={() => step(1)} />
    </div>
  );
}

const COLS = "2xl:grid 2xl:grid-cols-[minmax(0,1fr)_84px_104px_96px_156px_104px_48px] 2xl:gap-3 2xl:items-center";

function CartRow({ l, priceListId, product, onChange, onRemove }) {
  const giro = useGiro();
  const unit = linePrice(l, priceListId);
  const stock = stockFor(product, l);
  const short = stock != null && num(l.qty) > stock;
  const color = plain(l.color);
  const size = plain(l.size);
  const isSwatch = giroConfig(giro).attrs.find((a) => a.key === "color")?.swatch;
  return (
    <div data-testid="cart-row" className={"a-added flex flex-wrap items-center gap-x-3 pos:gap-x-2 xl:gap-x-3 gap-y-1.5 pl-3 pr-1.5 py-2 border-b border-line " + COLS}>
      <div className="flex items-center gap-3 pos:gap-2.5 min-w-0 basis-full sm:basis-0 sm:flex-1">
        <Thumb p={{ ...l, cat: product?.cat }} size={46} />
        <div className="min-w-0">
          <div className="text-[15px] font-semibold text-ink-900 leading-[1.2] line-clamp-2">{l.name}</div>
          <div className="text-[12px] text-ink-500 mt-0.5"><span className="2xl:hidden"><span className="tnum font-medium text-ink-700">{mx(unit)}</span>{isBulkUnit(l.unit) ? `/${unitLabel(l.unit)}` : " c/u"}{[size, color].filter(Boolean).map((v) => ` · ${v}`)} <span className="pos:hidden xl:inline">· </span></span>
            <span className="tnum inline pos:block xl:inline truncate">{l.sku}</span></div>
          {unit < l.price && <div className="text-[12px] text-emerald-700 font-medium">Precio especial (normal {mx(l.price)})</div>}
          {short && <div className="text-[12px] text-red-700 font-medium">{stock > 0 ? `Solo hay ${stock} ${unitLabel(l.unit)}` : "Sin existencia"}</div>}
        </div>
      </div>
      <span className="hidden 2xl:block text-[13px] text-ink-700 truncate">{size || "—"}</span>
      <span className="hidden 2xl:flex items-center gap-2 text-[13px] text-ink-700 min-w-0">{isSwatch && swatch[color] && <span style={{ background: swatch[color] }} className="w-4 h-4 rounded-full border border-black/20 shrink-0" />}<span className="truncate">{color || "—"}</span></span>
      <span className="tnum hidden 2xl:block text-right text-[14px] text-ink-900">{mx(unit)}{isBulkUnit(l.unit) && <span className="text-[12px] text-ink-500">/{unitLabel(l.unit)}</span>}</span>
      <div className="flex flex-col items-center">
        <QtyInput l={l} onQty={(qty) => onChange({ qty })} />
        {canEnterByPackage(l.unit, l.unitsPerPackage) && (
          <button type="button" data-testid="cart-package-toggle" aria-pressed={Boolean(l.byPackage)} onClick={() => onChange({ byPackage: !l.byPackage })}
            className={"min-h-[32px] px-2 text-[12px] font-medium rounded-lg " + (l.byPackage ? "text-brand-700" : "text-ink-500 underline")}>
            {l.byPackage ? `cajas de ${l.unitsPerPackage} = ${num(l.qty)} ${unitLabel(l.unit)}` : `por caja (${l.unitsPerPackage})`}
          </button>
        )}
      </div>
      <span className="fig ml-auto text-right text-[16px] text-ink-900 min-w-[88px]"><span key={l.qty} className="a-bump">{mx(lineTotal(l, priceListId))}</span></span>
      <IconBtn icon="trash" s={17} label={`Quitar ${l.name}`} onClick={onRemove} className="!w-11 hover:!text-red-700" />
    </div>
  );
}

/** Acción secundaria de la venta: ícono arriba, nombre abajo. */
const Tile = ({ icon, children, ...rest }) => (
  <button type="button" {...rest} className="min-h-[60px] rounded-xl border border-line bg-field text-ink-700 text-[12px] font-medium flex flex-col items-center justify-center gap-1 transition duration-100 hover:bg-surf hover:text-ink-900 active:scale-95 disabled:opacity-45 disabled:active:scale-100 outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
    <Icon n={icon} s={20} />{children}</button>
);

export function SaleScreen({ ticket, patch, setCart, sel, go, tabs, onOpenQuote, onPickCustomer, onCreate }) {
  const { priceLists, settings, online, pending, offlineProducts } = useData();
  const products = useProducts();
  const { authorize } = usePerm();
  const giro = useGiro();
  const [discount, setDiscount] = useState(false);
  const cart = ticket.cart;
  const listId = ticket.priceListId;
  const t = cartTotals(cart, { ...ticket, ivaRate: settings.ivaRate });
  const byId = new Map(products.map((p) => [p.id, p]));
  const change = (key, c) => setCart((all) => all.map((l) => (l.key === key ? { ...l, ...c } : l)));
  return (
    <div className="flex flex-col gap-3 pos:h-full pos:min-h-0">
      {tabs}
      <div className="flex-1 min-h-0 flex flex-col pos:grid pos:grid-cols-[minmax(0,1fr)_304px] xl:grid-cols-[minmax(0,1fr)_380px] gap-3 pos:grid-rows-[minmax(0,1fr)]">
        <Card className="flex flex-col min-w-0 min-h-0 overflow-hidden">
          <div className={"hidden px-4 h-9 border-b border-line text-[12px] font-semibold text-ink-500 " + COLS}>
            <span>Artículo</span><span data-testid="cart-col-size">{attrLabel(giro, "size") || "Talla"}</span><span data-testid="cart-col-color">{attrLabel(giro, "color") || "Color"}</span>
            <span className="text-right">Precio</span><span className="text-center">Cantidad</span><span className="text-right">Importe</span><span />
          </div>
          <div className="flex-1 min-h-0 pos:overflow-y-auto">
            {cart.map((l) => <CartRow key={l.key} l={l} priceListId={listId} product={byId.get(l.id)} onChange={(c) => change(l.key, c)} onRemove={() => setCart((c) => c.filter((x) => x.key !== l.key))} />)}
            {cart.length === 0 && (
              <Empty icon="scan" title={products.length ? "Listo para vender" : "Todavía no hay qué vender"}
                text={products.length ? "Escanea un código o busca el producto por nombre arriba." : !onCreate && online ? "Todavía no hay productos con precio. Pide a un encargado que los capture." : pending.length && (online || offlineProducts) ? `Tienes ${pending.length} ${pending.length === 1 ? "producto al que solo le falta" : "productos a los que solo les falta"} el precio.` : online || (onCreate && offlineProducts) ? "Todavía no hay productos. Agrega el primero o escanea su código." : "Sin conexión y sin catálogo guardado en este equipo. Conéctate una vez para descargarlo."}>
                {products.length > 0 && <Btn icon="tag" onClick={() => go("catalogo")}>Ver catálogo</Btn>}
                {products.length === 0 && onCreate && (online || offlineProducts) && <>
                  {pending.length > 0 && <Btn tone="primary" icon="tag" onClick={() => go("catalogo")}>Poner precios</Btn>}
                  <Btn tone={pending.length ? "ghost" : "primary"} icon="plus" onClick={onCreate}>Agregar producto</Btn>
                </>}
              </Empty>
            )}
          </div>
        </Card>

        {/* En teléfono estas piezas van sueltas: así el total se queda pegado abajo. */}
        <div className="contents pos:flex pos:flex-col gap-3 min-h-0">
          <div className="hidden xl:flex flex-col flex-1 min-h-0">
            {sel ? <ProductPanel key={sel.id} p={sel} onAdd={(line) => setCart((c) => addLine(c, line))} /> : <Card className="flex-1"><Empty icon="tag" title="Sin producto seleccionado" text="Aquí verás el detalle de lo último que agregues." /></Card>}
          </div>
          <Card className="flex flex-col xl:flex-none flex-1 min-h-0 overflow-hidden">
            <div className="p-3 space-y-2 pos:overflow-y-auto min-h-0 flex-1">
              <button type="button" onClick={onPickCustomer} className={"w-full min-h-[52px] pl-1.5 pr-3 rounded-xl border flex items-center gap-2.5 text-left transition duration-100 active:scale-[.98] outline-none focus-visible:ring-2 focus-visible:ring-brand-500 " + (ticket.customer ? "border-line bg-card hover:bg-surf" : "border-dashed border-ink-400 hover:bg-surf")}>
                {ticket.customer ? <Avatar name={ticket.customer.name} /> : <span className="w-10 h-10 grid place-items-center text-ink-400"><Icon n="users" s={20} /></span>}
                <span className={"flex-1 min-w-0 truncate text-[14px] " + (ticket.customer ? "font-semibold text-ink-900" : "font-medium text-ink-700")}>{ticket.customer?.name || "Cliente"}</span>
                <Icon n={ticket.customer ? "pencil" : "plus"} s={17} cls="text-ink-400" />
              </button>
              <div className="grid grid-cols-3 gap-2">
                <Tile icon="percent" disabled={!cart.length} onClick={() => authorize("apply_discount", (token) => setDiscount({ token }))}>Descuento</Tile>
                <Tile icon="file" onClick={onOpenQuote}>Cotizar</Tile>
                <Tile icon="tag" onClick={() => go("catalogo")}>Catálogo</Tile>
              </div>
              {priceLists.length > 0 && (
                <label className="flex items-center gap-2 text-[13px] text-ink-500">Precio
                  <select data-testid="price-list-select" value={listId || ""} onChange={(e) => patch({ priceListId: e.target.value || null })} className={inputCls + " !text-[14px] flex-1"}>
                    <option value="">Catálogo</option>
                    {priceLists.map((pl) => <option key={pl.id} value={pl.id}>{pl.name}</option>)}
                  </select>
                </label>
              )}
            </div>
          </Card>
          <div className="sticky -bottom-3 -mx-3 px-3 py-2 bg-surf border-t border-line pos:static pos:m-0 pos:p-0 pos:border-0 shrink-0 space-y-2">
              {t.discount > 0 && <TotRow k="Subtotal" v={mx(t.subtotal)} />}
              {t.discount > 0 && (
                <div className="flex items-center justify-between text-[13px]"><span className="text-ink-500">Descuento{ticket.discount.type === "percent" && ` ${ticket.discount.value}%`}</span>
                  <span className="flex items-center"><span className="tnum text-emerald-700 font-medium">-{mx(t.discount)}</span><IconBtn icon="x" s={15} label="Quitar descuento" className="!w-11 !h-9" onClick={() => patch({ discount: null })} /></span></div>
              )}
              <div className="flex pos:flex-col gap-2">
              <Visor className="flex-1 min-w-0 text-right !px-3 !py-1.5 pos:!px-4 pos:!py-3">
                <div className="flex justify-between gap-2 text-[12px] pos:text-[13px] text-rail-ink"><span>Total</span><span className="tnum">{itemCount(cart)} {itemCount(cart) === 1 ? "artículo" : "artículos"}</span></div>
                <div data-testid="sale-total" className="fig text-[24px] pos:text-[36px] leading-[1.15]">{mx(t.total)}</div>
                {settings.ivaRate > 0 && <div className="hidden pos:block tnum text-[12px] text-rail-ink">Incluye {mx(t.iva)} de IVA ({settings.ivaRate}%)</div>}
              </Visor>
              <Btn tone="primary" testid="btn-cobrar" disabled={!cart.length} onClick={() => go("checkout")} className="w-[42%] pos:w-full !min-h-[60px] !text-[19px] font-display !font-bold">
                Cobrar{cart.length > 0 && <Icon n="arrow" s={21} cls="rotate-180" />}
              </Btn>
              </div>
          </div>
        </div>
      </div>
      {discount && <DiscountModal subtotal={t.subtotal} current={ticket.discount} onClose={() => setDiscount(false)}
        onOk={(d) => { patch({ discount: d }, discount.token); setDiscount(false); }} />}
    </div>
  );
}

function DiscountModal({ subtotal, current, onClose, onOk }) {
  const [type, setType] = useState(current?.type || "percent");
  const [value, setValue] = useState(current ? String(current.value) : "");
  const n = num(value);
  const off = discountAmount({ type, value: n }, subtotal);
  const over = type === "percent" ? n > 100 : n > subtotal;
  return (
    <Modal title="Descuento a la venta" onClose={onClose} footer={<>
      <Btn className="flex-1" onClick={onClose}>Cancelar</Btn>
      <Btn tone="primary" className="flex-1" disabled={!(off > 0) || over} onClick={() => onOk({ type, value: n })}>Aplicar</Btn>
    </>}>
      <div className="space-y-4">
        <Segmented label="Tipo de descuento" value={type} set={(v) => { setType(v); setValue(""); }} options={[["percent", "Porcentaje"], ["amount", "Pesos"]]} />
        {type === "percent" && <div className="flex gap-2">{[5, 10, 15, 20].map((p) => <Btn key={p} className="flex-1 !px-2" onClick={() => setValue(String(p))}>{p}%</Btn>)}</div>}
        <Fld label={type === "percent" ? "Porcentaje" : "Cantidad en pesos"}>
          <input data-autofocus value={value} onChange={(e) => setValue(decimal(e.target.value))} inputMode="decimal" placeholder="0" className={inputCls + " tnum text-right !text-xl"} />
        </Fld>
        {over ? <Note type="error">El descuento no puede ser mayor que la venta.</Note>
          : <div className="space-y-1"><TotRow k="Descuento" v={"-" + mx(off)} /><TotRow strong k="Queda en" v={mx(subtotal - off)} /></div>}
      </div>
    </Modal>
  );
}

export function ProductPanel({ p, onAdd }) {
  const giro = useGiro();
  const cfg = giroConfig(giro);
  const [color, setColor] = useState(p.color);
  const [size, setSize] = useState(p.size);
  const [label, setLabel] = useState(false);
  const line = Retail.lineOf(p, color, size);
  const row = p.matrix[color] || [];
  const stock = cfg.useVariantMatrix ? row[p.sizes.indexOf(size)] ?? p.stock : p.stock;
  const low = Retail.isLowStock(p);
  return (
    <Card className="flex flex-col flex-1 min-h-0 overflow-hidden">
      <div className="flex items-center gap-3 p-4 pb-2 shrink-0">
        <Thumb p={p} size={64} />
        <div className="min-w-0 flex-1"><div className="font-display text-[17px] font-bold text-ink-900 leading-tight">{p.name}</div><div className="tnum text-[12px] text-ink-500">{p.sku}</div></div>
        {/* Sin código propio ni del servidor todavía no hay qué imprimir. */}
        {(p.sku || p.barcode) && <IconBtn icon="barcode" label="Imprimir etiqueta" onClick={() => setLabel(true)} />}
      </div>
      <div className="px-4 pb-3 overflow-y-auto min-h-0 flex-1 space-y-3">
        <div className="flex items-end justify-between">
          <div className="fig text-[28px] leading-8 text-ink-900">{mx(line.price)}{isBulkUnit(p.unit) && <span className="font-sans text-[13px] font-normal text-ink-500">/{unitLabel(p.unit)}</span>}</div>
          <Stock qty={stock} unit={unitLabel(p.unit)} low={low} className="!text-[13px]" />
        </div>
        {line.priceTiers?.length > 0 && <Note>{line.priceTiers.map((t) => <div key={t.minQty} className="flex justify-between"><span>Desde {t.minQty} {unitLabel(p.unit)}</span><span className="tnum font-medium">{mx(t.price)}</span></div>)}</Note>}
        {cfg.useVariantMatrix ? <>
          <VariantPick label={attrLabel(giro, "color") || "Color"} value={color} set={setColor} options={p.colors} />
          <VariantPick label={attrLabel(giro, "size") || "Talla"} value={size} set={setSize} options={p.sizes.filter((s) => p.skuByVariant[`${color}::${s}`])} />
        </> : (
          <div className="rounded-xl border border-line divide-y divide-line text-[13px]">
            {[["Variante", p.variantLabel], ["Marca", plainDash(p.prov)], ["Por caja", p.unitsPerPackage && `${p.unitsPerPackage} ${unitLabel(p.unit)}`], ["Ubicación", p.binLocation]]
              .filter(([, v]) => v).map(([k, v]) => <div key={k} className="flex justify-between gap-3 px-3 py-2"><span className="text-ink-500">{k}</span><span className="text-ink-900 font-medium text-right">{v}</span></div>)}
          </div>
        )}
        {p.desc && <p className="text-[13px] text-ink-500 leading-relaxed">{p.desc}</p>}
      </div>
      <div className="p-3 border-t border-line shrink-0"><Btn tone="soft" icon="plus" className="w-full" disabled={!line.skuId} onClick={() => onAdd(line)}>Agregar a la venta</Btn></div>
      {label && <LabelModal sku={p} color={color} size={size} onClose={() => setLabel(false)} />}
    </Card>
  );
}
const plainDash = (v) => (v === "—" ? "" : v);
function VariantPick({ label, value, set, options }) {
  return (
    <div role="radiogroup" aria-label={label}>
      <div className="text-[13px] text-ink-500 mb-1.5">{label}: <span className="text-ink-900 font-medium">{plain(value) || "Única"}</span></div>
      <div className="flex flex-wrap gap-2">{options.map((v) => (
        <button key={v} type="button" role="radio" aria-checked={v === value} onClick={() => set(v)}
          className={"min-h-[48px] min-w-[48px] px-3 rounded-xl border text-[13px] font-medium inline-flex items-center gap-2 transition duration-100 active:scale-95 " + (v === value ? "border-brand-600 ring-1 ring-brand-600 bg-brand-50 text-brand-700" : "border-line text-ink-700 hover:bg-surf")}>
          {swatch[v] && <span style={{ background: swatch[v] }} className="w-5 h-5 rounded-full border border-black/20" />}{v}</button>))}</div>
    </div>
  );
}

/** Resultados del buscador de arriba: un toque agrega y se puede seguir. */
export function SearchResults({ results, total, active, pending = [], query, onPick, onAll, onPending, onCreate }) {
  return (
    <div role="listbox" aria-label="Productos encontrados" className="a-rise absolute inset-x-0 top-full mt-2 z-40 max-h-[64dvh] overflow-y-auto bg-card border border-line rounded-2xl shadow-pop p-1.5">
      {results.map((p, i) => (
        <button key={p.id} type="button" role="option" aria-selected={i === active} onClick={() => onPick(p)}
          className={"w-full flex items-center gap-3 px-2.5 py-1.5 min-h-[58px] text-left rounded-xl transition-colors active:bg-brand-100 " + (i === active ? "bg-brand-50" : "hover:bg-surf")}>
          <Thumb p={p} size={44} />
          <span className="min-w-0 flex-1"><span className="block text-[14px] font-semibold text-ink-900 truncate">{p.name}{p.variantLabel && <span className="font-normal text-ink-500"> · {p.variantLabel}</span>}</span>
            <span className="flex items-center gap-2 text-[12px] text-ink-500"><span className="tnum">{p.sku}</span><Stock qty={p.stock} unit={unitLabel(p.unit)} low={Retail.isLowStock(p)} /></span></span>
          <span className="fig text-[16px] text-ink-900">{mx(p.price)}</span><span className="w-9 h-9 grid place-items-center rounded-lg bg-brand-100 text-brand-700"><Icon n="plus" s={18} sw={2.3} /></span>
        </button>
      ))}
      {pending.map((p) => (
        <button key={p.skuId} type="button" onClick={() => onPending(p)} className="w-full flex items-center gap-3 px-2.5 py-1.5 min-h-[58px] text-left rounded-xl transition-colors hover:bg-surf active:bg-brand-100">
          <span className="min-w-0 flex-1"><span className="block text-[14px] font-semibold text-ink-900 truncate">{p.name}</span><span className="block text-[12px] text-ink-500">Le falta el precio</span></span>
          <span className="shrink-0 min-h-[40px] px-3 rounded-lg bg-brand-100 text-brand-700 text-[13px] font-semibold inline-flex items-center">Poner precio</span>
        </button>
      ))}
      {results.length === 0 && pending.length === 0 && <div className="px-4 py-5 text-[14px] text-ink-500 text-center">No hay productos con ese texto o código.</div>}
      {total > results.length && <button type="button" onClick={onAll} className="w-full min-h-[48px] text-[14px] font-semibold text-brand-700">Ver los {total} resultados</button>}
      {onCreate && results.length === 0 && <button type="button" onClick={onCreate} className="w-full min-h-[48px] px-3 rounded-xl text-[14px] font-semibold text-brand-700 inline-flex items-center justify-center gap-2 hover:bg-surf"><Icon n="plus" s={18} sw={2.3} cls="shrink-0" /><span className="truncate">Agregar «{query.trim()}»</span></button>}
    </div>
  );
}
