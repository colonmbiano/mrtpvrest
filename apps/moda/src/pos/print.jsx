"use client";
import { useState } from "react";
import * as Retail from "@/lib/retail";
import { attrLabel, giroConfig, isBulkUnit, unitLabel } from "@/lib/giro";
import { code128Widths } from "@/lib/code128";
import { getDevice } from "@/lib/device";
import { buildLabel, buildReceipt, buildSlip, getPrinterConfig, isNativePrinter, openDrawer, printEscpos } from "@/lib/printer";
import { useData, useGiro } from "./context";
import { Btn, IconBtn, Modal, Note, mx, num, when } from "./ui";

export function Barcode({ value, height = 44, className = "" }) {
  const widths = code128Widths(String(value || ""));
  if (!widths) return null;
  const bars = [];
  let x = 10; // zona de silencio: sin ella el lector no encuentra el inicio
  widths.forEach((w, i) => { if (i % 2 === 0) bars.push(<rect key={i} x={x} y={0} width={w} height={height} />); x += w; });
  return (
    <svg viewBox={`0 0 ${x + 10} ${height}`} height={height} preserveAspectRatio="none" role="img" aria-label={`Código de barras ${value}`}
      className={"w-full max-w-[220px] " + className} fill="#000" shapeRendering="crispEdges">{bars}</svg>
  );
}

/** Datos del ticket a partir de la venta GUARDADA: la reimpresión de hace un mes
 *  lleva su fecha, su cajero y sus pagos reales, no los de este momento. */
export function receiptOf(sale, { ivaRate, copy = false, balance } = {}) {
  const goods = num(sale.subtotal) - num(sale.discount);
  const delivery = Math.round((num(sale.total) - goods - num(sale.tax)) * 100) / 100;
  return {
    folio: sale.folio || "Por enviar",
    date: sale.createdAt,
    items: (sale.lines || []).map((l) => ({
      name: [l.productName, l.variantLabel].filter(Boolean).join(" · "), qty: num(l.quantity), unit: l.unit, price: num(l.unitPrice), amount: num(l.subtotal),
    })),
    subtotal: num(sale.subtotal),
    desc: num(sale.discount),
    deliveryFee: Math.max(0, delivery),
    deliveryAddress: /\[ENVÍO \$[\d.]+ · (.+)\]/.exec(sale.notes || "")?.[1] || "",
    customerName: sale.customerName || "",
    customerPhone: sale.customerPhone || "",
    total: num(sale.total),
    ivaRate,
    payments: (sale.payments || []).filter((p) => num(p.amount) > 0).map((p) => ({ label: Retail.paymentLabel(p), amount: num(p.amount) })),
    received: num(sale.cashReceived),
    change: num(sale.cashChange),
    customerBalance: balance,
    returned: num(sale.returnedTotal),
    cashier: sale.createdByName || "",
    copy,
  };
}

/** Manda a la térmica. Sin impresora nativa (navegador), usa la del sistema. */
export async function sendToPrinter(data, copies = 1) {
  if (!isNativePrinter()) { window.print(); return { ok: true, msg: "Se abrió la impresión del sistema." }; }
  for (let i = 0; i < copies; i++) {
    const r = await printEscpos(data);
    if (!r.ok) return { ok: false, msg: r.error || "No se pudo imprimir." };
  }
  return { ok: true, msg: "Enviado a la impresora." };
}
export const printSale = (sale, opts) => sendToPrinter(buildReceipt(receiptOf(sale, opts)), getDevice().copies);

/** Abre el cajón si esta caja tiene uno. Devuelve el error, o "" si abrió. */
export async function kickDrawer() {
  if (!getDevice().drawer) return "Esta caja no tiene cajón configurado. Actívalo en Configuración › Impresora y cajón.";
  const r = await openDrawer();
  return r.ok ? "" : r.channel === "web" ? "El cajón solo se abre desde la app instalada." : r.error || "No se pudo abrir el cajón.";
}

function PrintBar({ data, copies, label = "Imprimir", onClose }) {
  const [state, setState] = useState(null);
  const print = async () => { setState({ busy: true }); setState(await sendToPrinter(data(), copies)); };
  return (
    <div className="w-full space-y-2">
      {state?.msg && <Note type={state.ok ? "ok" : "error"}>{state.msg}</Note>}
      <div className="flex gap-2">
        <Btn className="flex-1" onClick={onClose}>Cerrar</Btn>
        <Btn tone="primary" icon="printer" className="flex-1" busy={state?.busy} onClick={print}>{label}</Btn>
      </div>
    </div>
  );
}

const Dash = () => <div className="border-t border-dashed border-black/50 my-2" />;
const Line = ({ l, r, b }) => <div className={"flex justify-between gap-2 " + (b ? "font-bold text-[15px] mt-1" : "")}><span>{l}</span><span className="text-right">{r}</span></div>;
// Papel: siempre negro sobre blanco, también con el tema oscuro.
const Paper = ({ children }) => <div className="print-area mx-auto w-full max-w-[300px] bg-white text-black border border-black/15 rounded-md px-4 py-4 font-mono text-[12px] leading-relaxed">{children}</div>;
const PaperHead = ({ cfg }) => (
  <div className="text-center">
    <div className="text-[15px] font-bold">{cfg.storeName}</div>
    {[cfg.branchName, cfg.subheader, cfg.address, cfg.rfcTel].filter(Boolean).map((t) => <div key={t}>{t}</div>)}
  </div>
);

export function ReceiptModal({ sale, copy, balance, onClose }) {
  const { settings } = useData();
  const cfg = getPrinterConfig();
  const t = receiptOf(sale, { ivaRate: settings.ivaRate, copy, balance });
  const iva = t.total - t.total / (1 + settings.ivaRate / 100);
  return (
    <Modal title={copy ? "Reimprimir ticket" : "Ticket de venta"} onClose={onClose}
      footer={<PrintBar data={() => buildReceipt(t)} copies={getDevice().copies} label="Imprimir ticket" onClose={onClose} />}>
      <Paper>
        <PaperHead cfg={cfg} />
        {copy && <div className="text-center font-bold mt-1">*** REIMPRESIÓN ***</div>}
        <Dash />
        <Line l="Folio" r={t.folio} />
        {t.customerName && <Line l="Cliente" r={t.customerName} />}
        <Line l="Atendió" r={t.cashier || "—"} />
        <Line l="Fecha" r={when(t.date)} />
        <Dash />
        {t.items.map((it, i) => (
          <div key={i} className="mb-1">
            <div>{it.name}</div>
            <Line l={`${it.qty}${it.unit && it.unit !== "PZA" ? " " + unitLabel(it.unit) : ""} × ${mx(it.price)}`} r={mx(it.amount)} />
          </div>
        ))}
        <Dash />
        <Line l="Subtotal" r={mx(t.subtotal)} />
        {t.desc > 0 && <Line l="Descuento" r={"-" + mx(t.desc)} />}
        {t.deliveryFee > 0 && <Line l="Envío a domicilio" r={mx(t.deliveryFee)} />}
        <Line b l="TOTAL" r={mx(t.total)} />
        {settings.ivaRate > 0 && <Line l={`IVA ${settings.ivaRate}% incluido`} r={mx(iva)} />}
        {t.payments.map((p, i) => <Line key={i} l={p.label} r={mx(p.amount)} />)}
        {t.received > 0 && <><Line l="Recibido" r={mx(t.received)} /><Line l="Cambio" r={mx(t.change)} /></>}
        {balance !== undefined && <Line l="Saldo pendiente" r={mx(balance)} />}
        {t.returned > 0 && <Line l="Devuelto" r={"-" + mx(t.returned)} />}
        {t.deliveryAddress && <><Dash /><div>Entrega: {t.deliveryAddress}</div></>}
        <Dash />
        {sale.folio && <><Barcode value={t.folio} height={36} className="mx-auto" /><div className="text-center">{t.folio}</div></>}
        <div className="text-center mt-2">{cfg.footer}</div>
      </Paper>
    </Modal>
  );
}

/** Comprobante de pares: corte de caja, abono o devolución. */
export function SlipModal({ title, rows, note, children, onClose }) {
  const cfg = getPrinterConfig();
  return (
    <Modal title={title} onClose={onClose} footer={<PrintBar data={() => buildSlip(title, rows, note)} onClose={onClose} />}>
      {children}
      <Paper>
        <PaperHead cfg={cfg} />
        <div className="text-center font-bold uppercase mt-1">{title}</div>
        <div className="text-center">{when(new Date())}</div>
        <Dash />
        {rows.map(([l, r], i) => (l === "-" ? <Dash key={i} /> : <Line key={i} l={l} r={r} />))}
        {note && <><Dash /><div>{note}</div></>}
      </Paper>
    </Modal>
  );
}

export function LabelModal({ sku, color = sku.color, size = sku.size, onClose }) {
  const giro = useGiro();
  const [qty, setQty] = useState(1);
  // El código de la VARIANTE elegida, no el de la primera talla del producto.
  const key = `${color}::${size}`;
  const code = sku.barcodeByVariant?.[key] || sku.barcode || sku.sku;
  const price = sku.pricing?.[key]?.price ?? sku.price;
  const attrs = giroConfig(giro).useVariantMatrix
    ? [color, size].filter((v) => v && v !== "Único" && v !== "Única")
    : [sku.variantLabel].filter(Boolean);
  return (
    <Modal title="Etiqueta de producto" onClose={onClose}
      footer={<PrintBar data={() => buildLabel({ name: sku.name, attrs, unit: sku.unit, price, code, sku: sku.sku }, qty)} label={`Imprimir ${qty}`} onClose={onClose} />}>
      <div className="flex flex-col sm:flex-row gap-5 items-center justify-center">
        <div className="print-area w-[240px] bg-white text-black border border-black/20 rounded-md p-3 text-center">
          <div className="text-[13px] font-semibold">{sku.name}</div>
          {attrs.length > 0 && <div className="text-[12px]">{attrs.join(" / ")}</div>}
          <div className="tnum text-2xl font-bold my-1">{mx(price)}{isBulkUnit(sku.unit) && <span className="text-[13px]">/{unitLabel(sku.unit)}</span>}</div>
          <Barcode value={code} height={52} className="mx-auto" />
          <div className="tnum text-[12px] mt-1">{code}</div>
        </div>
        <div>
          <div className="text-[13px] font-medium text-ink-700 mb-1">Cantidad</div>
          <div className="flex items-center border border-line rounded-xl">
            <IconBtn icon="minus" label="Una menos" disabled={qty <= 1} onClick={() => setQty(qty - 1)} />
            <span className="tnum w-10 text-center text-[16px] font-semibold text-ink-900">{qty}</span>
            <IconBtn icon="plus" label="Una más" disabled={qty >= 100} onClick={() => setQty(qty + 1)} />
          </div>
          {attrLabel(giro, "size") && attrs.length === 0 && <p className="text-[12px] text-ink-500 mt-2">Sin {attrLabel(giro, "size").toLowerCase()} capturada.</p>}
        </div>
      </div>
    </Modal>
  );
}
