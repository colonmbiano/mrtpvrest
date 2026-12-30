"use client";
import { useState } from "react";
import * as Retail from "@/lib/retail";
import { useData } from "./context";
import { Btn, Fld, Modal, Note, inputCls, mx, useAction } from "./ui";

// Catálogos del SAT que un mostrador realmente usa.
export const TAX_REGIMES = [["601", "General de Ley Personas Morales"], ["603", "Personas Morales sin fines de lucro"], ["605", "Sueldos y salarios"], ["606", "Arrendamiento"], ["612", "Personas Físicas con Actividad Empresarial"], ["616", "Sin obligaciones fiscales"], ["621", "Incorporación Fiscal"], ["625", "Plataformas tecnológicas"], ["626", "RESICO"]];
export const CFDI_USES = [["G01", "Adquisición de mercancías"], ["G03", "Gastos en general"], ["I01", "Construcciones"], ["I02", "Mobiliario y equipo de oficina"], ["I08", "Otra maquinaria y equipo"], ["S01", "Sin efectos fiscales"]];
export const EMPTY_FISCAL = { rfc: "", legalName: "", taxRegime: "", postalCode: "", cfdiUse: "G03", email: "" };

export function FiscalFields({ v, set }) {
  const on = (k, f = (x) => x) => (e) => set({ ...v, [k]: f(e.target.value) });
  return (
    <div className="grid sm:grid-cols-2 gap-3">
      <Fld label="RFC"><input value={v.rfc} onChange={on("rfc", (x) => x.toUpperCase().replace(/[^A-ZÑ&0-9]/g, "").slice(0, 13))} autoCapitalize="characters" autoComplete="off" className={inputCls + " tnum"} /></Fld>
      <Fld label="Código postal fiscal"><input value={v.postalCode} onChange={on("postalCode", (x) => x.replace(/\D/g, "").slice(0, 5))} inputMode="numeric" className={inputCls + " tnum"} /></Fld>
      <Fld label="Nombre o razón social" hint="Tal como aparece en su constancia" className="sm:col-span-2"><input value={v.legalName} onChange={on("legalName")} maxLength={250} className={inputCls} /></Fld>
      <Fld label="Régimen fiscal"><select value={v.taxRegime} onChange={on("taxRegime")} className={inputCls}><option value="">Elegir…</option>{TAX_REGIMES.map(([c, t]) => <option key={c} value={c}>{c} · {t}</option>)}</select></Fld>
      <Fld label="Uso de la factura"><select value={v.cfdiUse} onChange={on("cfdiUse")} className={inputCls}>{CFDI_USES.map(([c, t]) => <option key={c} value={c}>{c} · {t}</option>)}</select></Fld>
      <Fld label="Correo para enviarla" className="sm:col-span-2"><input type="email" value={v.email} onChange={on("email")} autoCapitalize="none" className={inputCls} /></Fld>
    </div>
  );
}

/** Captura los datos fiscales. NO timbra: la venta queda en la lista "por
 *  facturar" del panel, y ahí se guarda el folio fiscal cuando ya existe. */
export function InvoiceModal({ sale, onClose, onDone }) {
  const { notify } = useData();
  const [v, setV] = useState({ ...EMPTY_FISCAL, legalName: sale.customerName || "" });
  const { busy, error, run } = useAction();
  const fill = () => run(async () => {
    const { customer: c } = await Retail.fetchCustomer(sale.customerId);
    setV(Object.fromEntries(Object.entries(EMPTY_FISCAL).map(([k, d]) => [k, c[k] || d])));
  });
  const save = () => run(async () => {
    await Retail.requestInvoice(sale.id, v);
    notify(`Factura solicitada para ${sale.folio}`);
    onDone();
  });
  return (
    <Modal title={`Factura de ${sale.folio} · ${mx(sale.total)}`} onClose={onClose} footer={<>
      <Btn className="flex-1" onClick={onClose}>Cancelar</Btn>
      <Btn tone="primary" className="flex-1" busy={busy} disabled={!v.rfc || !v.legalName || !v.taxRegime || v.postalCode.length < 5} onClick={save}>Guardar solicitud</Btn>
    </>}>
      <Note className="mb-3">La caja guarda los datos para que tu contador o tu portal emita la factura. No la timbra.</Note>
      {sale.customerId && <Btn icon="users" className="w-full mb-3" busy={busy} onClick={fill}>Usar los datos guardados del cliente</Btn>}
      <FiscalFields v={v} set={setV} />
      {error && <Note type="error" className="mt-3">{error}</Note>}
    </Modal>
  );
}
