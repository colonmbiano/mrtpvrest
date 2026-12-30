"use client";
import { useDeferredValue, useMemo, useState } from "react";
import * as Retail from "@/lib/retail";
import { giroConfig, isBulkUnit, unitLabel } from "@/lib/giro";
import { useData, useGiro, useProducts } from "./context";
import { PendingCard } from "./product-sheet";
import { ProductPanel } from "./sale";
import { Icon } from "./icons";
import { Btn, Card, Empty, Modal, Stock, Thumb, family, mx, swatch } from "./ui";

const PAGE = 48;
const selCls = "flex-1 sm:flex-none min-w-0 min-h-[48px] px-3 rounded-xl border border-line bg-card shadow-card text-[14px] text-ink-900 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-200";

export function CatalogScreen({ query, onAdd, onCreate, onPending }) {
  const products = useProducts();
  const { online, pending: allPending, offlineProducts } = useData();
  const waiting = onPending ? allPending : [];
  const cfg = giroConfig(useGiro());
  const [cat, setCat] = useState("");
  const [color, setColor] = useState("");
  const [stock, setStock] = useState("");
  const [sort, setSort] = useState("name");
  const [detail, setDetail] = useState(null);
  // null = sin elegir: con el catálogo vacío se abre directo en lo que falta por capturar.
  const [onlyPending, setOnlyPending] = useState(null);
  const showPending = waiting.length > 0 && (onlyPending ?? products.length === 0);
  // La página se reinicia al cambiar cualquier filtro.
  const q = useDeferredValue(query);
  const filter = [q, cat, color, stock, sort].join("|");
  const [page, setPage] = useState({ filter, n: PAGE });
  const shown = page.filter === filter ? page.n : PAGE;
  const cats = useMemo(() => [...new Set(products.map((p) => p.cat))].sort((a, b) => a.localeCompare(b, "es")), [products]);
  const colors = useMemo(() => (cfg.attrs.some((a) => a.swatch) ? [...new Set(products.flatMap((p) => p.colors))] : []), [products, cfg]);
  const pend = showPending || q.trim() ? Retail.searchPending(waiting, q) : [];
  const matches = useMemo(() => {
    const l = Retail.searchProducts(products, q).filter((p) => (!cat || p.cat === cat) && (!color || p.colors.includes(color))
      && (stock === "low" ? Retail.isLowStock(p) : stock === "out" ? p.stock <= 0 : stock === "in" ? p.stock > 0 : true));
    const by = { name: (a, b) => a.name.localeCompare(b.name, "es", { numeric: true }), low: (a, b) => a.price - b.price, high: (a, b) => b.price - a.price };
    return [...l].sort(by[sort]);
  }, [products, q, cat, color, stock, sort]);
  const list = showPending ? [] : matches;
  const count = showPending ? pend.length : list.length;
  // Ferretería: un toque agrega. Ropa: primero hay que elegir talla y color.
  const pick = (p) => (cfg.useVariantMatrix ? setDetail(p) : onAdd(Retail.lineOf(p)));
  return (
    <div className="flex flex-col gap-3 pos:h-full pos:min-h-0">
      <div className="flex items-center gap-2 flex-wrap shrink-0">
        <h1 className="font-display text-[22px] font-bold text-ink-900 mr-auto basis-full sm:basis-auto">Catálogo <span className="tnum font-sans text-[13px] tracking-normal font-normal text-ink-500">{count} {showPending ? "sin precio" : count === 1 ? "producto" : "productos"}</span></h1>
        {onCreate && <Btn tone="primary" icon="plus" onClick={() => onCreate("")} className="basis-full sm:basis-auto">Agregar producto</Btn>}
        {!showPending && products.length > 0 && <>{colors.length > 1 && <select aria-label="Color" value={color} onChange={(e) => setColor(e.target.value)} className={selCls}><option value="">Todos los colores</option>{colors.map((c) => <option key={c}>{c}</option>)}</select>}
        <select aria-label="Existencia" value={stock} onChange={(e) => setStock(e.target.value)} className={selCls}><option value="">Toda existencia</option><option value="in">Con existencia</option><option value="low">Por agotarse</option><option value="out">Agotados</option></select>
        <select aria-label="Orden" value={sort} onChange={(e) => setSort(e.target.value)} className={selCls}><option value="name">Por nombre</option><option value="low">Menor precio</option><option value="high">Mayor precio</option></select></>}
      </div>
      {(cats.length > 1 || waiting.length > 0) && (
        <div role="radiogroup" aria-label="Categoría" className="flex gap-2 overflow-x-auto shrink-0 -mx-3 px-3 py-0.5 [scrollbar-width:none]">
          {(products.length || !waiting.length ? ["", ...cats] : []).map((c) => {
            const on = c === cat && !showPending;
            const f = family(c);
            return (
              <button key={c} type="button" role="radio" aria-checked={on} onClick={() => { setCat(c); setOnlyPending(false); }}
                className={"shrink-0 h-12 rounded-xl border flex items-center gap-2 text-[14px] whitespace-nowrap transition duration-100 active:scale-95 outline-none focus-visible:ring-2 focus-visible:ring-brand-500 " + (c ? "pl-1.5 pr-3.5 " : "px-4 ") + (on ? "border-brand-600 ring-1 ring-brand-600 bg-brand-50 text-brand-700 font-semibold" : "border-line bg-card text-ink-700 font-medium hover:bg-field")}>
                {c && <span className={"w-9 h-9 grid place-items-center rounded-lg fam-" + f.tone}><Icon n={f.icon} s={19} /></span>}{c || "Todo"}</button>
            );
          })}
          {waiting.length > 0 && (
            <button type="button" role="radio" aria-checked={showPending} onClick={() => setOnlyPending(true)}
              className={"order-first shrink-0 h-12 px-3.5 rounded-xl border flex items-center gap-2 text-[14px] whitespace-nowrap transition duration-100 active:scale-95 outline-none focus-visible:ring-2 focus-visible:ring-brand-500 " + (showPending ? "border-brand-600 ring-1 ring-brand-600 bg-brand-50 text-brand-700 font-semibold" : "border-line bg-card text-ink-700 font-medium hover:bg-field")}>
              <Icon n="alert" s={18} cls="text-amber-800" />Sin precio <span className="tnum font-semibold">{waiting.length}</span></button>
          )}
        </div>
      )}
      <div className="flex-1 min-h-0 pos:overflow-y-auto -mx-3 px-3 pb-1">
        {pend.length > 0 && (
          <div className={"grid grid-cols-1 sm:grid-cols-2 pos:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-2.5 " + (list.length ? "mb-2.5" : "")}>
            {pend.map((p) => <PendingCard key={p.skuId} p={p} onOpen={onPending} />)}
          </div>
        )}
        {list.length === 0 && pend.length > 0 ? null : list.length === 0 ? (
          <Card><Empty icon="tag" title={products.length || q.trim() ? "Nada coincide" : "Sin productos para vender"}
            text={products.length || q.trim() ? "Cambia el texto o los filtros." : online || (onCreate && offlineProducts) ? (onCreate ? "Agrega el primero: con nombre y precio basta." : "Pide a un encargado que dé de alta los productos.") : "Conéctate una vez para descargar el catálogo a este equipo."}>
            {onCreate && q.trim() && <Btn icon="plus" onClick={() => onCreate(q.trim())} className="max-w-full"><span className="truncate">Agregar «{q.trim()}»</span></Btn>}
          </Empty></Card>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 pos:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-2.5">
            {list.slice(0, shown).map((p) => (
              <Card key={p.id} className={"p-2.5 flex flex-col gap-2 " + (p.stock <= 0 ? "opacity-75" : "")}>
                <button type="button" onClick={() => setDetail(p)} aria-label={`Ver ${p.name}`} className="flex gap-3 text-left min-w-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                  <Thumb p={p} size={54} />
                  <span className="min-w-0 flex-1 pt-0.5">
                    <span className="block text-[15px] font-semibold text-ink-900 leading-[1.2] line-clamp-2">{p.name}</span>
                    <span className="tnum block text-[12px] text-ink-500 truncate">{[p.variantLabel, p.sku].filter(Boolean).join(" · ")}</span>
                    {colors.length > 1 && <span className="flex gap-1 mt-1">{p.colors.slice(0, 6).map((c) => <span key={c} title={c} style={{ background: swatch[c] || "#ccc" }} className="w-3.5 h-3.5 rounded-full border border-black/20" />)}</span>}
                  </span>
                </button>
                <div className="flex items-end gap-2 mt-auto pl-0.5">
                  <div className="min-w-0 flex-1"><div className="fig text-[21px] leading-6 text-ink-900">{mx(p.price)}{isBulkUnit(p.unit) && <span className="font-sans text-[12px] tracking-normal font-normal text-ink-500">/{unitLabel(p.unit)}</span>}</div>
                    <Stock qty={p.stock} unit={unitLabel(p.unit)} low={Retail.isLowStock(p)} />
                    {p.unsynced && <span className={"flex items-center gap-1 text-[12px] font-medium " + (p.unsynced === "review" ? "text-red-700" : "text-amber-800")}><Icon n={p.unsynced === "review" ? "alert" : "clock"} s={13} />{p.unsynced === "review" ? "Por revisar" : "Por sincronizar"}</span>}</div>
                  <Btn tone="soft" aria-label={`Agregar ${p.name}`} title={`Agregar ${p.name}`} onClick={() => pick(p)} className="!w-14 !px-0 active:!bg-brand-600 active:!text-white"><Icon n="plus" s={24} sw={2.4} /></Btn>
                </div>
              </Card>
            ))}
          </div>
        )}
        {list.length > shown && <div className="py-4 text-center"><Btn onClick={() => setPage({ filter, n: shown + PAGE })}>Mostrar más ({list.length - shown} restantes)</Btn></div>}
      </div>
      {detail && <Modal title="Detalle del producto" onClose={() => setDetail(null)}><ProductPanel p={detail} onAdd={(line) => { onAdd(line); setDetail(null); }} /></Modal>}
    </div>
  );
}
