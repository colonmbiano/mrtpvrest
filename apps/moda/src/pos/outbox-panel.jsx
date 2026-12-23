"use client";
import { useState } from "react";
import * as Outbox from "@/lib/outbox";
import { useData, usePerm } from "./context";
import { Btn, Confirm, Empty, Modal, Note, mx, useAction, when } from "./ui";

/** Ventas cobradas en esta caja que el servidor todavía no tiene. */
export function OutboxPanel({ onClose }) {
  const { online, flushOutbox, refreshOutbox, notify } = useData();
  const { authorize } = usePerm();
  const { busy, error, run } = useAction();
  const [list, setList] = useState(Outbox.loadOutbox);
  const [drop, setDrop] = useState(null);
  const reload = () => { setList(Outbox.loadOutbox()); refreshOutbox(); };
  const retry = (s) => run(async () => { if (s) Outbox.requeue(s.clientSaleId); await flushOutbox(); reload(); });
  const force = (s) => authorize("cancel_items", (token) => run(async () => {
    try { await Outbox.forceSale(s.clientSaleId, token); notify("Venta registrada"); } finally { reload(); }
  }));
  return (
    <Modal wide title="Ventas por enviar" onClose={onClose} footer={<>
      <Btn className="flex-1" onClick={onClose}>Cerrar</Btn>
      <Btn tone="primary" icon="refresh" className="flex-1" busy={busy} disabled={!online || !list.some((s) => !s.rejected)} onClick={() => retry()}>Enviar ahora</Btn></>}>
      {!online && <Note type="warn" className="mb-3">Sin conexión. Se enviarán solas al volver el internet; no apagues ni desligues esta caja mientras tanto.</Note>}
      {error && <Note type="error" className="mb-3">{error}</Note>}
      {!list.length && <Empty icon="check" title="Todo está enviado" text="No queda ninguna venta guardada solo en esta caja." />}
      <div className="space-y-3">
        {list.map((s) => (
          <div key={s.clientSaleId} className="rounded-xl border border-line p-3">
            <div className="flex justify-between gap-3"><span className="text-[14px] text-ink-900 font-semibold">{when(s.createdAt)}<span className="font-normal text-ink-500">{s.cashier && ` · ${s.cashier}`}</span></span><span className="tnum font-bold text-ink-900">{mx(s.total)}</span></div>
            {s.items?.length > 0 && <p className="text-[13px] text-ink-500 mt-0.5">{s.items.map((i) => `${i.qty} × ${i.name}`).join(", ")}</p>}
            {!Outbox.isHere(s) ? <Note type="warn" className="mt-2">Se cobró en otra sucursal. Se enviará cuando esta caja vuelva a ligarse a ella.</Note>
              : s.rejected ? <>
                <Note type="error" className="mt-2">El servidor no la aceptó: {s.lastError || "motivo desconocido"}. El dinero ya se cobró.</Note>
                <div className="grid sm:grid-cols-3 gap-2 mt-2">
                  <Btn disabled={!online || busy} onClick={() => retry(s)}>Reintentar</Btn>
                  <Btn tone="soft" disabled={!online || busy} onClick={() => force(s)}>Registrar como se cobró</Btn>
                  <Btn disabled={busy} className="!text-red-700" onClick={() => authorize("cancel_items", () => setDrop(s))}>Descartar</Btn>
                </div></>
              : <p className="text-[13px] text-ink-500 mt-1">En espera{s.attempts > 0 && ` · ${s.attempts} intento(s)`}</p>}
          </div>
        ))}
      </div>
      {drop && <Confirm title="¿Descartar esta venta?" action="Descartar" onClose={() => setDrop(null)} onOk={() => { Outbox.remove(drop.clientSaleId); setDrop(null); reload(); }}>
        Es de {mx(drop.total)}. No quedará en ningún reporte ni bajará la existencia, y no se puede recuperar. Hazlo solo si ya la registraste de otra forma o devolviste el dinero.</Confirm>}
    </Modal>
  );
}
