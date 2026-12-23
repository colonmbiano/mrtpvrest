"use client";
import { useDeferredValue, useMemo, useState } from "react";
import * as Retail from "@/lib/retail";
import { giroConfig, isBulkUnit, unitLabel } from "@/lib/giro";
import { useData, useGiro, useProducts } from "./context";
import { ProductPanel } from "./sale";
import { Btn, Card, Empty, Modal, Thumb, mx, swatch } from "./ui";

const PAGE = 48;
const selCls = "min-h-[48px] px-3 rounded-xl border border-line bg-card text-[14px] text-ink-900 outline-none focus:border-brand-500";

export function CatalogScreen({ query, onAdd }) {
  const products = useProducts();
  const { online } = useData();
  const cfg = giroConfig(useGiro());
  const [cat, setCat] = useState("");
  const [color, setColor] = useState("");
  const [stock, setStock] = useState("");
  const [sort, setSort] = useState("name");
  const [detail, setDetail] = useState(null);
  // La página se reinicia al cambiar cualquier filtro.
  const q = useDeferredValue(query);
  const filter = [q, cat, color, stock, sort].join("|");
  const [page, setPage] = useState({ filter, n: PAGE });
  const shown = page.filter === filter ? page.n : PAGE;
  const cats = useMemo(() => [...new Set(products.map((p) => p.cat))].sort((a, b) => a.localeCompare(b, "es")), [products]);
  const colors = useMemo(() => (cfg.attrs.some((a) => a.swatch) ? [...new Set(products.flatMap((p) => p.colors))] : []), [products, cfg]);
  const list = useMemo(() => {
    const l = Retail.searchProducts(products, q).filter((p) => (!cat || p.cat === cat) && (!color || p.colors.includes(color))
      && (stock === "low" ? Retail.isLowStock(p) : stock === "out" ? p.stock <= 0 : stock === "in" ? p.stock > 0 : true));
    const by = { name: (a, b) => a.name.localeCompare(b.name, "es", { numeric: true }), low: (a, b) => a.price - b.price, high: (a, b) => b.price - a.price };
    return [...l].sort(by[sort]);
  }, [products, q, cat, color, stock, sort]);
  // Ferretería: un toque agrega. Ropa: primero hay que elegir talla y color.
  const pick = (p) => (cfg.useVariantMatrix ? setDetail(p) : onAdd(Retail.lineOf(p)));
  return (
    <div className="flex flex-col gap-3 pos:h-full pos:min-h-0">
      <div className="flex items-center gap-2 flex-wrap shrink-0">
        <h1 className="text-lg font-semibold text-ink-900 mr-auto">Catálogo <span className="tnum text-[13px] font-normal text-ink-500">{list.length} productos</span></h1>
        <select aria-label="Categoría" value={cat} onChange={(e) => setCat(e.target.value)} className={selCls + " max-w-[190px]"}><option value="">Todas las categorías</option>{cats.map((c) => <option key={c}>{c}</option>)}</select>
        {colors.length > 1 && <select aria-label="Color" value={color} onChange={(e) => setColor(e.target.value)} className={selCls}><option value="">Todos los colores</option>{colors.map((c) => <option key={c}>{c}</option>)}</select>}
        <select aria-label="Existencia" value={stock} onChange={(e) => setStock(e.target.value)} className={selCls}><option value="">Toda existencia</option><option value="in">Con existencia</option><option value="low">Por agotarse</option><option value="out">Agotados</option></select>
        <select aria-label="Orden" value={sort} onChange={(e) => setSort(e.target.value)} className={selCls}><option value="name">Por nombre</option><option value="low">Menor precio</option><option value="high">Mayor precio</option></select>
      </div>
      <div className="flex-1 min-h-0 pos:overflow-y-auto">
        {list.length === 0 ? (
          <Card><Empty icon="tag" title={products.length ? "Nada coincide" : "Sin productos para vender"}
            text={products.length ? "Cambia el texto o los filtros." : online ? "Captura precio y existencia en el panel del negocio para que aparezcan aquí." : "Conéctate una vez para descargar el catálogo a este equipo."} /></Card>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 pos:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-2.5">
            {list.slice(0, shown).map((p) => (
              <Card key={p.id} className="p-3 flex flex-col gap-2">
                <button type="button" onClick={() => setDetail(p)} aria-label={`Ver ${p.name}`} className="flex gap-3 text-left min-w-0 rounded-lg focus-visible:ring-2 focus-visible:ring-brand-500">
                  <Thumb p={p} size={56} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] font-semibold text-ink-900 leading-tight line-clamp-2">{p.name}</span>
                    <span className="tnum block text-[12px] text-ink-500 truncate">{[p.variantLabel, p.sku].filter(Boolean).join(" · ")}</span>
                    {colors.length > 1 && <span className="flex gap-1 mt-1">{p.colors.slice(0, 6).map((c) => <span key={c} title={c} style={{ background: swatch[c] || "#ccc" }} className="w-3.5 h-3.5 rounded-full border border-black/20" />)}</span>}
                  </span>
                </button>
                <div className="flex items-center gap-2 mt-auto">
                  <div className="min-w-0 flex-1"><div className="tnum text-[17px] font-bold text-ink-900">{mx(p.price)}{isBulkUnit(p.unit) && <span className="text-[12px] font-normal text-ink-500">/{unitLabel(p.unit)}</span>}</div>
                    <div className={"text-[12px] font-medium " + (p.stock <= 0 ? "text-red-700" : Retail.isLowStock(p) ? "text-amber-800" : "text-ink-500")}>{p.stock <= 0 ? "Agotado" : `${p.stock} ${unitLabel(p.unit)}${Retail.isLowStock(p) ? " · por agotarse" : ""}`}</div></div>
                  <Btn tone="soft" icon="plus" aria-label={`Agregar ${p.name}`} onClick={() => pick(p)}>Agregar</Btn>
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
