// Impresión térmica ESC/POS de MRTPV Retail (recibo 80mm + etiqueta de SKU con código
// de barras CODE128). Despacha por plataforma:
//   · Windows (Tauri) → comando Rust `print_escpos` (TCP puerto 9100).
//   · Android (Capacitor) → plugin capacitor-tcp-socket (TCP 9100).
//   · Web/dev → no hay socket TCP; el caller cae a window.print() de la vista.
// Mismo enfoque que el TPV (apps/tpv/src/lib/printer-tcp.ts).

import { getDevice } from "./device";
import { isBulkUnit, unitLabel } from "./giro";

const ESC = "\x1B";
const GS = "\x1D";

const CMD = {
  INIT: ESC + "@",
  ALIGN_L: ESC + "a" + "\x00",
  ALIGN_C: ESC + "a" + "\x01",
  BOLD_ON: ESC + "E" + "\x01",
  BOLD_OFF: ESC + "E" + "\x00",
  BIG: GS + "!" + "\x11", // doble alto+ancho
  NORMAL: GS + "!" + "\x00",
  CUT: GS + "V" + "\x42" + "\x00", // corte parcial con avance
  // Pulso al cajón (pin 2). Todos los bytes < 0x80: el plugin TCP manda UTF-8 y
  // un byte alto saldría partido en dos.
  DRAWER: ESC + "p" + "\x00" + "\x32" + "\x78",
  feed: (n: number) => ESC + "d" + String.fromCharCode(Math.max(0, Math.min(255, n))),
};

// CODE128 nativo de la impresora: GS k 73 n {B<datos}. Altura GS h, ancho GS w,
// HRI (texto bajo el código) apagado con GS H 0 (lo imprimimos nosotros).
function code128(data: string): string {
  const payload = "{B" + data;
  return (
    GS + "h" + "\x50" + // altura 80 dots
    GS + "w" + "\x02" + // ancho módulo 2
    GS + "H" + "\x00" + // sin HRI
    GS + "k" + "\x49" + String.fromCharCode(payload.length) + payload
  );
}

// Las térmicas no rinden acentos en la página de códigos por defecto → los quito.
function ascii(s: string): string {
  return (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\x00-\x7F]/g, "");
}

const money = (n: number) =>
  new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" }).format(n || 0);

// Renglón izquierda/derecha ajustado al ancho (80mm Font A = 48 cols).
function row(left: string, right: string, width = 48): string {
  left = ascii(left);
  right = ascii(right);
  const space = Math.max(1, width - left.length - right.length);
  if (left.length + right.length >= width) {
    return left.slice(0, width - right.length - 1) + " " + right + "\n";
  }
  return left + " ".repeat(space) + right + "\n";
}

const sep = (width = 48) => "-".repeat(width) + "\n";

export interface ReceiptInput {
  folio: string;
  /** Fecha de la VENTA (no la de impresión): en una reimpresión no es hoy. */
  date?: string | number | Date;
  items: { name: string; qty: number; price: number; amount?: number; color?: string; size?: string; unit?: string }[];
  subtotal: number;
  desc?: number;
  deliveryFee?: number;
  deliveryAddress?: string;
  customerName?: string;
  customerPhone?: string;
  total: number;
  ivaRate?: number;
  payments?: { label: string; amount: number }[];
  received?: number;
  change?: number;
  /** Lo que el cliente queda debiendo tras una venta a crédito. */
  customerBalance?: number;
  returned?: number;
  cashier?: string;
  copy?: boolean;
  isQuote?: boolean;
  quoteValidUntil?: string;
}

export interface PrinterConfig {
  ip: string;
  port: number;
  storeName: string;
  branchName: string;
  subheader: string;
  address: string;
  rfcTel: string;
  footer: string;
  /** Columnas de texto del papel (80 mm = 48, 58 mm = 32). */
  cols: number;
}

export function getPrinterConfig(): PrinterConfig {
  const g = (k: string, d = "") =>
    (typeof window !== "undefined" && window.localStorage.getItem(k)) || d;
  let storeInfo: Record<string, unknown> | null = null;
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem("moda-store-info");
      if (raw) storeInfo = JSON.parse(raw);
    } catch { /* ignore */ }
  }
  const linkedRest = g("moda-restaurant-name");
  const linkedLoc = g("moda-location-name");
  const storeName = String(storeInfo?.businessName || linkedRest || g("moda-store-name", "MRTPV Retail"));
  const branchName = String(storeInfo?.branchName || linkedLoc || "");
  const subheader = String(storeInfo?.subheader || "");
  const address = String(storeInfo?.address || g("moda-store-address", ""));
  const rfc = String(storeInfo?.rfc || "").trim();
  const phone = String(storeInfo?.phone || storeInfo?.whatsappNumber || "").trim();
  const rfcTelParts = [rfc ? `RFC ${rfc}` : "", phone ? `Tel/WA ${phone}` : ""].filter(Boolean);
  const rfcTel = rfcTelParts.length ? rfcTelParts.join(" · ") : g("moda-store-rfctel", "");
  const footer = String(storeInfo?.footer || "Gracias por su preferencia");
  return {
    ip: g("moda-printer-ip"),
    port: Number(g("moda-printer-port", "9100")) || 9100,
    storeName,
    branchName,
    subheader,
    address,
    rfcTel,
    footer,
    cols: getDevice().paper === 58 ? 32 : 48,
  };
}

export const isPrinterIp = (ip: string) =>
  /^(\d{1,3}\.){3}\d{1,3}$/.test(ip.trim()) && ip.trim().split(".").every((n) => Number(n) <= 255);

export function setPrinterIp(ip: string, port?: number): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem("moda-printer-ip", ip.trim());
  if (port) window.localStorage.setItem("moda-printer-port", String(port));
}

const when = (d?: string | number | Date) =>
  (d ? new Date(d) : new Date()).toLocaleString("es-MX", { dateStyle: "short", timeStyle: "short" });

const qtyText = (qty: number, unit?: string) => `${qty}${unit && unit !== "PZA" ? " " + ascii(unitLabel(unit)) : ""}`;

export function buildReceipt(sale: ReceiptInput, cfg = getPrinterConfig()): string {
  const W = cfg.cols;
  const line = (l: string, r: string) => row(l, r, W);
  const rate = sale.ivaRate ?? 16;
  // IVA INCLUIDO en el total (el precio de catálogo ya lo trae); informativo.
  const iva = Math.round((sale.total - sale.total / (1 + rate / 100)) * 100) / 100;
  let r = CMD.INIT + CMD.ALIGN_C;
  r += CMD.BOLD_ON + CMD.BIG + ascii(cfg.storeName).slice(0, W) + "\n" + CMD.NORMAL + CMD.BOLD_OFF;
  for (const t of [cfg.branchName, cfg.subheader, cfg.address, cfg.rfcTel]) if (t) r += ascii(t) + "\n";
  if (sale.isQuote) r += CMD.BOLD_ON + "*** COTIZACION ***\nNO ES COMPROBANTE DE PAGO\n" + CMD.BOLD_OFF;
  if (sale.copy) r += CMD.BOLD_ON + "*** REIMPRESION ***\n" + CMD.BOLD_OFF;
  r += CMD.ALIGN_L + sep(W);
  r += line(sale.isQuote ? "Cotizacion" : "Folio", sale.folio);
  if (sale.customerName) r += line("Cliente", sale.customerName);
  if (sale.customerPhone) r += line("Tel", sale.customerPhone);
  r += line("Atendio", sale.cashier || "-") + line("Fecha", when(sale.date));
  if (sale.quoteValidUntil) r += line("Vigencia", sale.quoteValidUntil);
  r += sep(W);
  for (const it of sale.items) {
    r += ascii(it.name) + "\n";
    const variant = [it.color !== "Único" ? it.color : "", it.size !== "Única" ? it.size : ""].filter(Boolean).join("/");
    r += line(`${qtyText(it.qty, it.unit)} x ${money(it.price)}${variant ? " " + variant : ""}`, money(it.amount ?? it.price * it.qty));
  }
  r += sep(W);
  r += line("Subtotal", money(sale.subtotal));
  if (sale.desc) r += line("Descuento", "-" + money(sale.desc));
  if (sale.deliveryFee && sale.deliveryFee > 0) r += line("Envio a domicilio", money(sale.deliveryFee));
  r += CMD.BOLD_ON + CMD.BIG + row("TOTAL", money(sale.total), W / 2) + CMD.NORMAL + CMD.BOLD_OFF;
  if (rate > 0) r += line(`IVA ${rate}% incluido`, money(iva));
  if (!sale.isQuote) for (const p of sale.payments || []) r += line(p.label, money(p.amount));
  if (sale.received) r += line("Recibido", money(sale.received)) + line("Cambio", money(sale.change || 0));
  if (sale.customerBalance !== undefined) r += line("Saldo pendiente", money(sale.customerBalance));
  if (sale.returned) r += line("Devuelto", "-" + money(sale.returned));
  if (sale.deliveryAddress) r += sep(W) + "Entrega: " + ascii(sale.deliveryAddress) + "\n";
  r += sep(W);
  if (/^[\x20-\x7e]{1,30}$/.test(sale.folio)) r += CMD.ALIGN_C + code128(sale.folio) + "\n" + sale.folio + "\n\n";
  r += CMD.ALIGN_C + ascii(cfg.footer) + "\n";
  r += CMD.feed(4) + CMD.CUT;
  return r;
}

/** Hoja de pares concepto/importe: corte de caja, abono, devolución. */
export function buildSlip(title: string, rows: [string, string][], note = "", cfg = getPrinterConfig()): string {
  let r = CMD.INIT + CMD.ALIGN_C + CMD.BOLD_ON + ascii(cfg.storeName) + "\n" + CMD.BOLD_OFF;
  if (cfg.branchName) r += ascii(cfg.branchName) + "\n";
  r += CMD.BOLD_ON + ascii(title).toUpperCase() + "\n" + CMD.BOLD_OFF + when() + "\n" + CMD.ALIGN_L + sep(cfg.cols);
  for (const [l, v] of rows) r += l === "-" ? sep(cfg.cols) : row(l, v, cfg.cols);
  r += sep(cfg.cols);
  if (note) r += ascii(note) + "\n";
  return r + CMD.feed(4) + CMD.CUT;
}

/** Comprueba papel, ancho y código de barras de una sola vez. */
export const buildTest = (cfg = getPrinterConfig()) =>
  buildSlip("Prueba de impresion", [["Impresora", cfg.ip], ["Papel", `${cfg.cols} columnas`]], "0123456789".repeat(5).slice(0, cfg.cols), cfg)
    .replace(CMD.feed(4) + CMD.CUT, CMD.ALIGN_C + code128("PRUEBA-1") + "\nPRUEBA-1\n" + CMD.feed(4) + CMD.CUT);

/** Abre el cajón conectado a la impresora. */
export const openDrawer = () => printEscpos(CMD.INIT + CMD.DRAWER);

export interface LabelInput {
  name: string;
  /** Atributos ya resueltos por el giro y en su orden ("Acero · 1/2\""). La
   *  etiqueta no sabe de talla ni color: el llamador decide qué imprimir. */
  attrs?: (string | null | undefined)[];
  /** Unidad de venta (PZA|MTS|KG|LTS|CAJA). Se omite en PZA por ser el default. */
  unit?: string | null;
  price: number;
  code: string;
  sku: string;
}

export function buildLabel(label: LabelInput, copies = 1, cfg = getPrinterConfig()): string {
  let r = "";
  const variant = (label.attrs || []).filter(Boolean).join(" / ");
  const priceLine = isBulkUnit(label.unit)
    ? `${money(label.price)} / ${ascii(unitLabel(label.unit))}`
    : money(label.price);
  for (let i = 0; i < Math.max(1, copies); i++) {
    r += CMD.INIT + CMD.ALIGN_C;
    r += CMD.BOLD_ON + ascii(cfg.storeName) + CMD.BOLD_OFF + "\n";
    r += ascii(label.name).slice(0, 32) + "\n";
    if (variant) r += ascii(variant).slice(0, 32) + "\n";
    r += CMD.BIG + priceLine + CMD.NORMAL + "\n";
    r += code128(label.code) + "\n" + ascii(label.code) + "\n";
    r += ascii(label.sku) + "\n";
    r += CMD.feed(3) + CMD.CUT;
  }
  return r;
}

// ── Despacho por plataforma ──────────────────────────────────────────────────
function isTauri(): boolean {
  return typeof window !== "undefined" && !!((window as any).__TAURI__ || (window as any).__TAURI_INTERNALS__);
}

interface TcpPlugin {
  connect(o: { ipAddress: string; port?: number }): Promise<{ client: number }>;
  send(o: { client: number; data: string; encoding?: string }): Promise<unknown>;
  disconnect(o: { client: number }): Promise<unknown>;
}

async function getTcpPlugin(): Promise<TcpPlugin | null> {
  try {
    const cap = (window as any).Capacitor;
    if (!cap?.isNativePlatform?.()) return null;
    const mod: any = await import("capacitor-tcp-socket");
    return mod.TcpSocket ?? mod.TCPSocket ?? mod.default ?? null;
  } catch {
    return null;
  }
}

export interface PrintResult {
  ok: boolean;
  channel: "tauri" | "tcp" | "web";
  error?: string;
}

// Una IP equivocada deja la conexión colgada minutos: el cajero no puede esperar.
const CONNECT_MS = 6000;
const withTimeout = <T,>(p: Promise<T>): Promise<T> =>
  Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("La impresora no contesta. Revisa que esté encendida y su IP.")), CONNECT_MS)),
  ]);

// Envía el ESC/POS a la impresora. Devuelve channel:"web" cuando no hay socket
// nativo (el caller debe caer a window.print()).
export async function printEscpos(data: string): Promise<PrintResult> {
  const cfg = getPrinterConfig();

  if (isTauri()) {
    if (!cfg.ip) return { ok: false, channel: "tauri", error: "Configura la IP de la impresora" };
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = Array.from(data, (ch) => ch.charCodeAt(0) & 0xff);
      await withTimeout(invoke("print_escpos", { host: cfg.ip, port: cfg.port, bytes }));
      return { ok: true, channel: "tauri" };
    } catch (e) {
      return { ok: false, channel: "tauri", error: String((e as Error)?.message || e) };
    }
  }

  const tcp = await getTcpPlugin();
  if (tcp) {
    if (!cfg.ip) return { ok: false, channel: "tcp", error: "Configura la IP de la impresora" };
    let client: number | null = null;
    try {
      const conn = await withTimeout(tcp.connect({ ipAddress: cfg.ip, port: cfg.port }));
      client = conn.client;
      const CHUNK = 512;
      for (let i = 0; i < data.length; i += CHUNK) {
        await tcp.send({ client, data: data.slice(i, i + CHUNK), encoding: "utf8" });
      }
      return { ok: true, channel: "tcp" };
    } catch (e) {
      return { ok: false, channel: "tcp", error: String((e as Error)?.message || e) };
    } finally {
      if (client !== null) try { await tcp.disconnect({ client }); } catch { /* noop */ }
    }
  }

  return { ok: false, channel: "web" };
}

export const isNativePrinter = () =>
  isTauri() || (typeof window !== "undefined" && !!(window as any).Capacitor?.isNativePlatform?.());
