// Impresión térmica ESC/POS de MRTPV Retail (recibo 80mm + etiqueta de SKU con código
// de barras CODE128). Despacha por plataforma:
//   · Windows (Tauri) → comando Rust `print_escpos` (TCP puerto 9100).
//   · Android (Capacitor) → plugin capacitor-tcp-socket (TCP 9100).
//   · Web/dev → no hay socket TCP; el caller cae a window.print() de la vista.
// Mismo enfoque que el TPV (apps/tpv/src/lib/printer-tcp.ts).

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
  items: { name: string; qty: number; price: number; color?: string; size?: string; unit?: string }[];
  subtotal: number;
  desc?: number;
  deliveryFee?: number;
  deliveryAddress?: string;
  customerName?: string;
  customerPhone?: string;
  total: number;
  method?: string;
  cashier?: string;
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
  };
}

export function setPrinterIp(ip: string, port?: number): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem("moda-printer-ip", ip.trim());
  if (port) window.localStorage.setItem("moda-printer-port", String(port));
}

export function buildReceipt(sale: ReceiptInput, cfg = getPrinterConfig()): string {
  // IVA desglosado COMO INCLUIDO en el total (el precio de catálogo ya lo trae); informativo.
  const iva = Math.round((sale.total - sale.total / 1.16) * 100) / 100;
  const now = new Date().toLocaleString("es-MX", { dateStyle: "short", timeStyle: "short" });
  let r = CMD.INIT + CMD.ALIGN_C;
  r += CMD.BOLD_ON + CMD.BIG + ascii(cfg.storeName) + "\n" + CMD.NORMAL + CMD.BOLD_OFF;
  if (cfg.branchName) r += ascii(cfg.branchName) + "\n";
  if (cfg.subheader) r += ascii(cfg.subheader) + "\n";
  if (cfg.address) r += ascii(cfg.address) + "\n";
  if (cfg.rfcTel) r += ascii(cfg.rfcTel) + "\n";
  if (sale.isQuote) r += CMD.BOLD_ON + "*** COTIZACION (NO ES COMPROBANTE DE PAGO) ***\n" + CMD.BOLD_OFF;
  r += CMD.ALIGN_L + sep();
  r += row(sale.isQuote ? "Cotizacion" : "Folio", sale.folio);
  if (sale.customerName) r += row("Cliente", sale.customerName);
  if (sale.customerPhone) r += row("Tel", sale.customerPhone);
  r += row("Atendio", sale.cashier || "-") + row("Fecha", now);
  if (sale.quoteValidUntil) r += row("Vigencia", sale.quoteValidUntil);
  r += sep();
  for (const it of sale.items) {
    r += ascii(it.name) + "\n";
    const unitStr = it.unit === "M3" ? "m3" : (it.unit || "");
    const variant = [it.color !== "Único" ? it.color : "", it.size !== "Única" ? it.size : ""].filter(Boolean).join("/");
    r += row(`${it.qty}${unitStr ? " " + unitStr : ""} x ${money(it.price)}${variant ? " " + variant : ""}`, money(it.price * it.qty));
  }
  r += sep();
  r += row("Subtotal", money(sale.subtotal));
  if (sale.desc) r += row("Descuento", "-" + money(sale.desc));
  if (sale.deliveryFee && sale.deliveryFee > 0) r += row("Envio a domicilio", money(sale.deliveryFee));
  r += CMD.BOLD_ON + CMD.BIG + row("TOTAL", money(sale.total), 24) + CMD.NORMAL + CMD.BOLD_OFF;
  r += row("IVA 16% incluido", money(iva));
  if (!sale.isQuote) r += row(sale.method || "Efectivo", money(sale.total));
  if (sale.deliveryAddress) {
    r += sep();
    r += "Entrega: " + ascii(sale.deliveryAddress) + "\n";
  }
  r += sep();
  r += CMD.ALIGN_C + code128(sale.folio) + "\n" + sale.folio + "\n\n";
  r += ascii(cfg.footer) + "\n";
  r += CMD.feed(4) + CMD.CUT;
  return r;
}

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
  const priceLine = label.unit && label.unit !== "PZA"
    ? `${money(label.price)} / ${label.unit}`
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

// Envía el ESC/POS a la impresora. Devuelve channel:"web" cuando no hay socket
// nativo (el caller debe caer a window.print()).
export async function printEscpos(data: string): Promise<PrintResult> {
  const cfg = getPrinterConfig();

  if (isTauri()) {
    if (!cfg.ip) return { ok: false, channel: "tauri", error: "Configura la IP de la impresora" };
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = Array.from(data, (ch) => ch.charCodeAt(0) & 0xff);
      await invoke("print_escpos", { host: cfg.ip, port: cfg.port, bytes });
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
      const conn = await tcp.connect({ ipAddress: cfg.ip, port: cfg.port });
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
