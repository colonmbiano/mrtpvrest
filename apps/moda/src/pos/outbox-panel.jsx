"use client";
import { useState } from "react";
import * as Retail from "@/lib/retail";
import * as Outbox from "@/lib/outbox";
import * as Products from "@/lib/product-queue";
import { itemOf, salesOf } from "@/lib/offline-products";
import { photoUrl } from "@/lib/photo-store";
import { isAdmin, useData, usePerm } from "./context";
import { Btn, Confirm, Empty, Modal, Note, mx, useAction, when } from "./ui";

const read = () => ({ sales: Outbox.loadOutbox(), ops: Products.loadOps() });
const plural = (n) => (n === 1 ? "su venta" : `sus ${n} ventas`);
const Head = ({ children }) => <h3 className="text-[13px] font-semibold text-ink-500 mb-2">{children}</h3>;

/** Lo que se hizo en esta caja y el servidor todavía no tiene. */
export function OutboxPanel({ onClose, onEdit }) {
  const { online, flushOutbox, refreshOutbox, rebuildCatalog, notify, session } = useData();
  const { authorize } = usePerm();
  const { busy, error, run } = useAction();
  const [{ sales, ops }, setList] = useState(read);
  const [drop, setDrop] = useState(null);
  const canEdit = isAdmin(session);
  const reload = () => { setList(read()); refreshOutbox(); };
  const send = async () => {
    Products.opsHere().filter((o) => o.photoOnly).forEach((o) => Products.patchOp(o.key, { attempts: 0 })); // a mano no se espera turno
    await flushOutbox();
    reload();
  };
  const retry = (s) => run(async () => { if (s) Outbox.requeue(s.clientSaleId); await send(); });
  const force = (s) => authorize("cancel_items", (token) => run(async () => {
    try { await Outbox.forceSale(s.clientSaleId, token); notify("Venta registrada"); } finally { reload(); }
  }));
  const retryOp = (o) => run(async () => { Products.patchOp(o.key, { rejected: false }); await send(); });
  const merge = (o, keep) => run(async () => {
    if (!Products.mergeOp(o, keep)) throw new Error("Este equipo no tiene espacio para guardar el cambio.");
    await Retail.absorb(o.existing);
    rebuildCatalog();
    notify(keep === "mine" ? `«${o.existing.name}» queda con lo que capturaste` : `Se conservó «${o.existing.name}»`);
    await send();
  });
  const waits = (s) => Products.isWaiting(s.payload.lines.map((l) => l.skuId));
  const ready = sales.some((s) => !s.rejected && !waits(s)) || (canEdit && ops.some((o) => !o.rejected));

  const productCard = (o) => {
    const p = itemOf(o, photoUrl);
    const n = salesOf(sales, o.skuId).length;
    const other = o.kind === "new" && o.existing;
    return (
      <div key={o.key} className="rounded-xl border border-line p-3">
        <div className="flex justify-between gap-3"><span className="text-[14px] text-ink-900 font-semibold min-w-0">{p.name}</span><span className="tnum font-bold text-ink-900">{mx(p.price)}</span></div>
        <p className="tnum text-[13px] text-ink-500 mt-0.5">{[when(o.at), o.author, p.barcode && `código ${p.barcode}`, n > 0 && (n === 1 ? "1 venta" : `${n} ventas`)].filter(Boolean).join(" · ")}</p>
        {o.photoOnly ? <p className="text-[13px] text-ink-500 mt-1">Ya está registrado. Falta subir su foto.</p>
          : !Products.opIsHere(o) ? <Note type="warn" className="mt-2">Se capturó en otra sucursal. Se enviará cuando esta caja vuelva a ligarse a ella.</Note>
          : other ? <Note type="error" className="mt-2">Ese código ya es de «{other.name}»{other.price > 0 && ` a ${mx(other.price)}`}. ¿Es el mismo producto?{n > 0 && ` Al unirlos, ${plural(n)} ${n === 1 ? "pasa" : "pasan"} a «${other.name}».`}</Note>
          : o.rejected ? <Note type="error" className="mt-2">El servidor no lo aceptó: {o.lastError || "motivo desconocido"}.</Note>
          : <p className="text-[13px] text-ink-500 mt-1">{canEdit ? "En espera" : "Espera a que un encargado entre con su PIN"}{o.attempts > 0 && ` · ${o.attempts} intento(s)`}</p>}
        {canEdit && Products.opIsHere(o) && (
          <div className="flex flex-wrap gap-2 mt-2">
            {other && <>
              <Btn tone="soft" disabled={busy} className="flex-1 basis-[200px]" onClick={() => merge(o, "mine")}>Sí, con mis datos</Btn>
              {other.price > 0 && <Btn tone="soft" disabled={busy} className="flex-1 basis-[200px]" onClick={() => merge(o, "theirs")}>Sí, dejar el que ya estaba</Btn>}
            </>}
            {!o.photoOnly && <Btn disabled={busy} className="flex-1 basis-[130px]" onClick={() => onEdit(p)}>{other ? "No, cambiar el código" : "Corregir"}</Btn>}
            {o.rejected && !other && <Btn disabled={!online || busy} className="flex-1 basis-[130px]" onClick={() => retryOp(o)}>Reintentar</Btn>}
            {/* Con ventas hechas no se descarta: esas ventas se quedarían sin producto. */}
            {(o.photoOnly || n === 0) && <Btn disabled={busy} className="flex-1 basis-[130px] !text-red-700" onClick={() => setDrop({ op: o, name: p.name })}>{o.photoOnly ? "Quitar foto" : "Descartar"}</Btn>}
          </div>
        )}
      </div>
    );
  };

  const saleCard = (s) => (
    <div key={s.clientSaleId} className="rounded-xl border border-line p-3">
      <div className="flex justify-between gap-3"><span className="text-[14px] text-ink-900 font-semibold">{when(s.createdAt)}<span className="font-normal text-ink-500">{s.cashier && ` · ${s.cashier}`}</span></span><span className="tnum font-bold text-ink-900">{mx(s.total)}</span></div>
      {s.items?.length > 0 && <p className="text-[13px] text-ink-500 mt-0.5">{s.items.map((i) => `${i.qty} × ${i.name}`).join(", ")}</p>}
      {!Outbox.isHere(s) ? <Note type="warn" className="mt-2">Se cobró en otra sucursal. Se enviará cuando esta caja vuelva a ligarse a ella.</Note>
        : s.rejected ? <>
          <Note type="error" className="mt-2">El servidor no la aceptó: {s.lastError || "motivo desconocido"}. El dinero ya se cobró.</Note>
          <div className="grid sm:grid-cols-3 gap-2 mt-2">
            <Btn disabled={!online || busy} onClick={() => retry(s)}>Reintentar</Btn>
            <Btn tone="soft" disabled={!online || busy} onClick={() => force(s)}>Registrar como se cobró</Btn>
            <Btn disabled={busy} className="!text-red-700" onClick={() => authorize("cancel_items", () => setDrop({ sale: s }))}>Descartar</Btn>
          </div></>
        : <p className="text-[13px] text-ink-500 mt-1">{waits(s) ? "Espera a que se registre su producto" : "En espera"}{s.attempts > 0 && ` · ${s.attempts} intento(s)`}</p>}
    </div>
  );

  return (
    <Modal wide title="Por sincronizar" onClose={onClose} footer={<>
      <Btn className="flex-1" onClick={onClose}>Cerrar</Btn>
      <Btn tone="primary" icon="refresh" className="flex-1" busy={busy} disabled={!online || !ready} onClick={() => retry()}>Enviar ahora</Btn></>}>
      {!online && (sales.length > 0 || ops.length > 0) && <Note type="warn" className="mb-3">Sin conexión. Se envía solo al volver el internet. Mientras tanto esto existe solo en esta caja: no borres la app ni la desligues.</Note>}
      {error && <Note type="error" className="mb-3">{error}</Note>}
      {!sales.length && !ops.length && <Empty icon="check" title="Todo está sincronizado" text="No queda nada guardado solo en esta caja." />}
      <div className="space-y-5">
        {ops.length > 0 && <section><Head>Productos</Head><div className="space-y-3">{ops.map(productCard)}</div></section>}
        {sales.length > 0 && <section><Head>Ventas</Head><div className="space-y-3">{sales.map(saleCard)}</div></section>}
      </div>
      {drop?.sale && <Confirm title="¿Descartar esta venta?" action="Descartar" onClose={() => setDrop(null)} onOk={() => { Outbox.remove(drop.sale.clientSaleId); setDrop(null); rebuildCatalog(); reload(); }}>
        Es de {mx(drop.sale.total)}. No quedará en ningún reporte ni bajará la existencia, y no se puede recuperar. Hazlo solo si ya la registraste de otra forma o devolviste el dinero.</Confirm>}
      {drop?.op && <Confirm title={drop.op.photoOnly ? "¿Quitar la foto?" : "¿Descartar lo que capturaste?"} action={drop.op.photoOnly ? "Quitar" : "Descartar"} onClose={() => setDrop(null)} onOk={() => { Products.discardOp(drop.op); setDrop(null); rebuildCatalog(); reload(); }}>
        {drop.op.photoOnly ? `«${drop.name}» se queda sin la foto que tomaste.` : drop.op.kind === "new" ? `«${drop.name}» se borra de esta caja y de las ventas en curso. No se puede recuperar.` : `«${drop.name}» queda como estaba antes de editarlo.`}</Confirm>}
    </Modal>
  );
}
