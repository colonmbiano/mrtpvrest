"use client";
import { useState } from "react";
import * as Retail from "@/lib/retail";
import BarcodeScannerModal from "@/components/BarcodeScannerModal";
import PhotoPicker from "@/components/admin/PhotoPicker";
import { UNITS, giroConfig, isBulkUnit, unitLabel } from "@/lib/giro";
import { fieldsOf } from "@/lib/offline-products";
import { isTransient } from "@/lib/outbox";
import { keepPhoto, photoIdOf } from "@/lib/photo-store";
import { keepProduct, opsHere, uuid } from "@/lib/product-queue";
import { useData } from "./context";
import { Icon } from "./icons";
import { PICKER_VARS, Btn, Fld, IconBtn, Modal, Note, decimal, inputCls, mx, newId, useAction } from "./ui";

const NEW_CAT = "__otra";
const blank = { name: "", category: "", brand: null, price: "", qty: "", unit: "PZA", barcode: "", imageUrl: null };
const fromItem = (p) => ({ ...blank, name: p.name, category: p.category || "", brand: p.brand || null, price: p.price > 0 ? String(p.price) : "", unit: p.unitOfMeasure || "PZA", barcode: p.barcode || "", imageUrl: p.imageUrl || null });

/**
 * Dar de alta un producto, o ponerle precio a uno que ya existe (`target.item`),
 * sin salir de la caja. Los campos van arriba y los botones en el encabezado:
 * con el teclado de Android abierto queda media tablet y todo sigue a la vista.
 *
 * Sin internet se guarda en esta caja, se puede vender al momento y se manda solo.
 *
 * onSaved(producto, "sell" | "close" | "next", enEspera): "next" deja la hoja abierta.
 */
export function ProductSheet({ target, categories, onClose, onSaved }) {
  const { giro, products, pending, online, offlineProducts, session } = useData();
  const cfg = giroConfig(giro);
  const [item, setItem] = useState(target.item || null);
  const [f, setF] = useState(() => (target.item ? fromItem(target.item) : { ...blank, name: target.name || "", barcode: target.barcode || "" }));
  const [otherCat, setOtherCat] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [ai, setAi] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [found, setFound] = useState("");
  const [saved, setSaved] = useState("");
  const { busy, error, setError, run } = useAction();
  // Ya guardados en esta hoja: `pending` tarda en enterarse.
  const [done, setDone] = useState([]);
  const [attempt, setAttempt] = useState({ body: "", key: "" });
  const [newSku, setNewSku] = useState(uuid);
  const set = (c) => { setF((x) => ({ ...x, ...c })); setError(""); };
  const focus = (k) => document.querySelector(`[data-field="${k}"]`)?.focus();

  const cats = [...new Set([...categories, ...pending.map((p) => p.category)].filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
  const typing = otherCat || cats.length === 0 || (f.category !== "" && !cats.includes(f.category));
  const waiting = item && !(item.price > 0) ? pending.filter((p) => p.skuId !== item.skuId && !done.includes(p.skuId)) : [];
  // Mismo nombre que otro: casi siempre es el mismo producto a punto de duplicarse.
  const twin = item ? null : pending.find((p) => !done.includes(p.skuId) && Retail.sameText(p.name, f.name)) || null;
  const sold = item || twin ? null : products.find((p) => Retail.sameText(p.name, f.name)) || null;

  const open = (p, keep = {}) => { setItem(p); setF({ ...fromItem(p), ...keep }); setOtherCat(false); setAi(false); setError(""); };

  const save = (action) => {
    const price = Number(f.price);
    const qty = f.qty === "" ? undefined : Number(f.qty);
    const bad = !f.name.trim() ? ["name", "Escribe el nombre del producto."]
      : !(Math.round(price * 100) > 0) ? ["price", "Ponle un precio mayor a $0."]
      : qty !== undefined && !Number.isFinite(qty) ? ["qty", "Revisa la existencia."]
      : qty % 1 && !isBulkUnit(f.unit) ? ["qty", `Por ${unitLabel(f.unit)} la existencia va en números enteros.`] : null;
    if (uploading) { setError("Espera a que termine de subir la foto."); return; }
    if (bad) { setError(bad[1]); focus(bad[0]); return; }
    run(async () => {
      const photoId = photoIdOf(f.imageUrl);
      const skuId = item?.skuId || newSku;
      const kind = item ? "edit" : "new";
      const input = { name: f.name.trim(), category: f.category.trim() || null, brand: f.brand, barcode: f.barcode.trim() || null, imageUrl: photoId ? (item ? fieldsOf(item).imageUrl : null) : f.imageUrl, price, unitOfMeasure: f.unit, qty };
      // El código ya es de alguien: se abre ESE producto con lo que se capturó.
      const openOther = (other) => { open(other, other.price > 0 ? {} : { price: f.price, qty: f.qty }); setFound(other.name); };
      const keep = () => {
        const other = Retail.codeOwner(input.barcode, skuId);
        if (other && !item) { openOther(other); return null; }
        if (other) throw new Error(`Ese código ya es de «${other.name}».`);
        if (!keepProduct({ skuId, kind, input, base: item, photoId, author: session?.name })) throw new Error("Este equipo no tiene espacio para guardarlo. Libera espacio o espera a tener internet.");
        return { ...item, ...input, skuId, qty: qty ?? item?.qty ?? 0 };
      };
      // Una foto sin subir o un cambio que sigue en la fila: va por la misma fila.
      let queued = !online || Boolean(photoId) || opsHere().some((o) => o.skuId === skuId);
      let row;
      if (queued) row = keep();
      else {
        // Mismo contenido = misma llave: si se perdió la respuesta, reintentar no duplica.
        const body = JSON.stringify([skuId, input]);
        const key = attempt.body === body ? attempt.key : `alta-${newId()}`;
        setAttempt({ body, key });
        try { row = await Retail.sendProduct({ key, skuId, kind, input, base: item, countedAt: Date.now() }); await Retail.absorb(row); }
        catch (e) {
          if (e?.data?.existing && !item) { openOther(e.data.existing); return; }
          if (!isTransient(e) || !offlineProducts) throw new Error(e?.status === 0 ? "No hay conexión. Lo que escribiste sigue aquí: inténtalo de nuevo." : e?.status === 403 ? "Tu usuario no puede dar de alta productos." : e?.message);
          queued = true;
          row = keep();
        }
      }
      if (!row) return;
      setAttempt({ body: "", key: "" });
      setNewSku(uuid());
      setDone((d) => [...d, row.skuId]);
      onSaved(row, action, queued);
      if (action !== "next") return;
      setSaved(row.name); setFound(""); setAi(false);
      const i = item ? pending.findIndex((p) => p.skuId === item.skuId) : -1;
      const next = waiting.find((p) => pending.indexOf(p) > i) || waiting[0];
      if (item && next) { open(next); focus("price"); }
      else { setItem(null); setF({ ...blank, category: f.category, unit: f.unit }); focus("name"); }
    });
  };

  const buttons = target.sell ? [["close", "Guardar"], ["sell", "Guardar y vender"]]
    : waiting.length ? [["close", "Guardar"], ["next", "Guardar y siguiente"]]
    : [["next", "Guardar y agregar otro"], ["close", "Guardar"]];

  const onKeyDown = (e) => {
    if (e.key !== "Enter" || e.target.tagName !== "INPUT") return;
    e.preventDefault();
    const k = e.target.dataset.field;
    // El lector de códigos escribe donde esté el cursor: si cayó en el nombre, se acomoda.
    if (k === "name" && /^\d{8,14}$/.test(f.name.trim()) && !f.barcode) { set({ barcode: f.name.trim(), name: "" }); return; }
    if (k === "name") focus("price");
    else if (k === "price") focus("qty");
    else if (k === "qty") save(buttons[1][0]);
    else e.target.blur(); // un código escaneado no guarda solo
  };

  const label = item && Retail.variantLabelFor(item, giro);
  const title = `${item ? (item.price > 0 ? "Editar producto" : "Poner precio") : "Nuevo producto"}${label ? ` · ${label}` : ""}`;
  return (
    <Modal wide bar title={title} onClose={onClose}
      status={saved && !error && <span role="status" className="inline-flex items-center gap-1 text-[13px] font-medium text-emerald-700 min-w-0"><Icon n="check" s={15} cls="shrink-0" /><span className="truncate">{saved}</span></span>
        || !online && <span className="inline-flex items-center gap-1.5 text-[13px] text-amber-800 min-w-0"><Icon n="offline" s={15} cls="shrink-0" /><span className="hidden sm:inline truncate">Se guarda en esta caja</span></span>}
      footer={buttons.map(([action, text], i) => (
        // Sin soltar el campo: así el teclado no se cierra y se abre entre un producto y otro.
        <Btn key={action} tone={i ? "primary" : "ghost"} busy={busy && i === 1} disabled={busy || uploading} className="flex-1 pos:flex-none whitespace-nowrap" onMouseDown={(e) => e.preventDefault()} onClick={() => save(action)}>{text}</Btn>
      ))}>
      <div className="grid grid-cols-2 pos:grid-cols-12 gap-3" onKeyDown={onKeyDown}>
        {error ? <Note type="error" className="col-span-full">{error}</Note>
          : found ? <Note type="warn" className="col-span-full">Ese código ya es de «{found}». {item?.price > 0 ? "Aquí puedes corregirlo." : "Complétalo aquí: no hace falta crear otro."}</Note>
          : twin ? <Note type="warn" className="col-span-full"><span className="flex items-center gap-3 flex-wrap">Ya tienes «{twin.name}», solo le falta el precio.<button type="button" onClick={() => { open(twin, { price: f.price, qty: f.qty, barcode: f.barcode || twin.barcode || "" }); focus("price"); }} className="min-h-[44px] -my-2.5 px-2 font-semibold underline">Usar ese</button></span></Note>
          : sold ? <Note className="col-span-full">Ya vendes «{sold.name}» a {mx(sold.price)}. Si es otro, distínguelo en el nombre.</Note> : null}
        <Fld label="Nombre" className={"col-span-2 " + (cfg.unitOfMeasure ? "pos:col-span-5" : "pos:col-span-8")}>
          <input data-field="name" data-autofocus={item ? undefined : true} value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder={cfg.productPlaceholder} autoComplete="off" enterKeyHint="next" maxLength={200} className={inputCls} />
        </Fld>
        <Fld label="Precio" className="pos:col-span-2">
          <input data-field="price" data-autofocus={item ? true : undefined} value={f.price} onChange={(e) => set({ price: decimal(e.target.value) })} inputMode="decimal" autoComplete="off" enterKeyHint="next" placeholder="0.00" className={inputCls + " tnum"} />
        </Fld>
        <Fld label="Existencia" className="pos:col-span-2">
          <input data-field="qty" value={f.qty} onChange={(e) => set({ qty: decimal(e.target.value) })} inputMode="decimal" autoComplete="off" enterKeyHint="done" placeholder={item?.qty ? `Hay ${item.qty}` : "0"} className={inputCls + " tnum"} />
        </Fld>
        {cfg.unitOfMeasure && (
          <Fld label="Se vende por" className="pos:col-span-3">
            <select value={f.unit} onChange={(e) => set({ unit: e.target.value })} className={inputCls}>{UNITS.map((u) => <option key={u} value={u}>{unitLabel(u)}</option>)}</select>
          </Fld>
        )}
        {/* En tablet el código va a la izquierda: el teclado flotante de Android sale a la
            derecha y lo tapaba. La categoría se elige de una lista, sin teclado. */}
        <Fld label="Categoría" className={(cfg.unitOfMeasure ? "" : "col-span-2 ") + "pos:col-span-7 pos:order-1"}>
          {typing ? (
            <span className="relative block">
              <input data-field="category" value={f.category} onChange={(e) => set({ category: e.target.value })} placeholder="Opcional" autoComplete="off" maxLength={120} className={inputCls + (cats.length ? " pr-12" : "")} />
              {cats.length > 0 && <IconBtn icon="x" s={16} label="Elegir de la lista" onClick={() => { setOtherCat(false); set({ category: "" }); }} className="!absolute right-0 top-0" />}
            </span>
          ) : (
            <select value={f.category} onChange={(e) => { if (e.target.value === NEW_CAT) { setOtherCat(true); set({ category: "" }); setTimeout(() => focus("category")); } else set({ category: e.target.value }); }} className={inputCls}>
              <option value="">Sin categoría</option>{cats.map((c) => <option key={c}>{c}</option>)}<option value={NEW_CAT}>Otra…</option>
            </select>
          )}
        </Fld>
        <Fld label="Código de barras (opcional)" className="col-span-2 pos:col-span-5">
          <span className="relative block">
            <input data-field="barcode" value={f.barcode} onChange={(e) => set({ barcode: e.target.value })} inputMode="numeric" autoComplete="off" maxLength={64} className={inputCls + " tnum pr-12"} />
            <IconBtn icon="camera" label="Leer código con la cámara" onClick={() => setScanning(true)} className="!absolute right-0 top-0" />
          </span>
        </Fld>
        <div className="col-span-full pos:order-2" style={PICKER_VARS}>
          <PhotoPicker auth="caja" value={f.imageUrl} onChange={(imageUrl) => set({ imageUrl })} onUploadingChange={setUploading}
            keepLocal={offlineProducts ? keepPhoto : undefined} offline={!online}
            suggest={{ giro, categories: cats, onSuggestion: (s) => {
              // Llega tarde y solo llena lo que siga vacío.
              setF((x) => ({ ...x, name: x.name.trim() ? x.name : s.name || "", category: x.category.trim() ? x.category : s.category || "", brand: x.brand || s.brand || null }));
              if (s.name || s.category) setAi(true);
            } }} />
          {ai && <Note className="mt-2">Sugerido por la foto. Revísalo antes de guardar.</Note>}
        </div>
      </div>
      {scanning && <BarcodeScannerModal onClose={() => setScanning(false)} onScan={(c) => { setScanning(false); set({ barcode: String(c).trim() }); }} />}
    </Modal>
  );
}

/** Tarjeta de un producto que existe pero no se puede vender: le falta precio. */
export function PendingCard({ p, onOpen }) {
  const { giro } = useData();
  return (
    <button type="button" onClick={() => onOpen(p)} className="w-full p-2.5 min-h-[76px] flex items-center gap-3 text-left bg-card border border-dashed border-ink-400/60 rounded-2xl transition duration-100 hover:bg-field active:scale-[.98] outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold text-ink-900 leading-[1.2] line-clamp-2">{p.name}</span>
        <span className="tnum block text-[12px] text-ink-500 truncate">{[Retail.variantLabelFor(p, giro), p.sku].filter(Boolean).join(" · ")}</span>
      </span>
      <span className="shrink-0 min-h-[44px] px-3 rounded-xl bg-brand-100 text-brand-700 text-[14px] font-semibold inline-flex items-center">Poner precio</span>
    </button>
  );
}
