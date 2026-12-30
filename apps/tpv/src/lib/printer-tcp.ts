/**
 * Cliente de impresión ESC/POS por TCP nativo (Capacitor).
 *
 * Imprimir desde el backend Railway no funciona porque las impresoras
 * térmicas viven en la LAN del cliente y Railway no tiene ruta a esas
 * IPs privadas. La tablet TPV sí está en la misma LAN, así que la
 * impresión real se ejecuta aquí, no en el server.
 *
 * El plugin @deedarb/capacitor-tcp-socket abre un Socket TCP nativo
 * (Java OkHttp/Socket) y permite enviar buffers ESC/POS crudos.
 *
 * En navegador (dev / web build) el plugin no está disponible — hace
 * fallback a fetch HTTP por si la impresora expone un endpoint /print.
 * Si ninguno funciona, lanza error con mensaje claro.
 */

import { money as fmtMoney } from "@/lib/format";
import type { Plugin } from "@capacitor/core";
import { ORDER_TYPE_ACTION } from "@/lib/orderTypes";
import { parseKitchenLayout, legacyKitchenLayout } from "@/lib/kitchen-layout";

// API del plugin `capacitor-tcp-socket` v7+. Tipo local — no exponemos
// el namespace completo del paquete para no acoplarnos.
interface TCPSocketPlugin extends Plugin {
  connect(opts: { ipAddress: string; port?: number }): Promise<{ client: number }>;
  send(opts: { client: number; data: string; encoding?: "utf8" | "base64" | "hex" }): Promise<void>;
  disconnect(opts: { client: number }): Promise<{ client: number }>;
}

// ── Comandos ESC/POS estándar ────────────────────────────────────────────

const ESC = "\x1B";
const GS  = "\x1D";

export const CMD = {
  INIT:         ESC + "@",
  ALIGN_LEFT:   ESC + "a" + "\x00",
  ALIGN_CENTER: ESC + "a" + "\x01",
  ALIGN_RIGHT:  ESC + "a" + "\x02",
  BOLD_ON:      ESC + "E" + "\x01",
  BOLD_OFF:     ESC + "E" + "\x00",
  // Doble golpe (ESC G) — refuerza el negro del texto ("líneas más negras")
  // sin agrandar el carácter. Se combina con BOLD para el modo "marcado".
  DBLSTRIKE_ON:  ESC + "G" + "\x01",
  DBLSTRIKE_OFF: ESC + "G" + "\x00",
  DOUBLE_ON:    GS  + "!" + "\x11",
  DOUBLE_OFF:   GS  + "!" + "\x00",
  // Inverted text mode (blanco sobre negro)
  INVERT_ON:    GS  + "B" + "\x01",
  INVERT_OFF:   GS  + "B" + "\x00",
  // Tamaño triple (3x ancho, 3x alto). Algunas impresoras no soportan
  // más allá de DOUBLE — si no responde, el firmware lo ignora y queda igual.
  TRIPLE_ON:    GS  + "!" + "\x22",
  // Fuentes internas: A = estándar (12x24), B = compacta (9x17, más chars
  // por línea). ESC M n.
  FONT_A:       ESC + "M" + "\x00",
  FONT_B:       ESC + "M" + "\x01",
  // Interlineado. ESC 2 = default del firmware; ESC 3 n = n puntos.
  SPACING_TIGHT:  ESC + "3" + "\x12", // 18 dots
  SPACING_NORMAL: ESC + "2",
  SPACING_LOOSE:  ESC + "3" + "\x30", // 48 dots
  LF:           "\n",
  LINE:         "------------------------------\n",
  CUT:          GS  + "V" + "\x42" + "\x00",
};

// ── Resolución de tipografía (config admin → comandos ESC/POS) ────────────
//
// Compartido por recibo y comanda. La fuente B y el ancho de papel cambian
// cuántos caracteres caben por línea, lo que importa para alinear importes.

export type FontKey = "monospace" | "sans-serif" | "serif";
export type SizeKey = "small" | "medium" | "large" | "xlarge";
export type SpacingKey = "tight" | "normal" | "loose";
export type WeightKey = "light" | "normal" | "bold";

/** Caracteres por línea según fuente (A/B) y ancho de papel (58/80mm). */
export function lineWidthFor(fontFamily?: string | null, paperWidth?: string | null): number {
  const base = paperWidth === "58mm" ? 32 : 48; // Font A
  // sans-serif → Font B (compacta) ≈ +33% de caracteres.
  return fontFamily === "sans-serif" ? Math.round(base * 1.33) : base;
}

const fontCmd = (f?: string | null) => (f === "sans-serif" ? CMD.FONT_B : CMD.FONT_A);
const spacingCmd = (s?: string | null) =>
  s === "tight" ? CMD.SPACING_TIGHT : s === "loose" ? CMD.SPACING_LOOSE : CMD.SPACING_NORMAL;
// Tamaño = SOLO alto (nibble bajo de GS !), el ancho queda 1x para no romper
// la alineación por conteo de caracteres. "medium" (default histórico) y
// "small" quedan en 1x → no cambia el look actual; large=2x alto, xlarge=3x.
const sizeCmd = (s?: string | null) =>
  s === "xlarge" ? GS + "!" + "\x02" : s === "large" ? GS + "!" + "\x01" : GS + "!" + "\x00";

const LINE_WIDTH = 32;

function normalizeThermalText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[¡¿]/g, "")
    .replace(/[·•]/g, "-")
    .replace(/[–—]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/…/g, "...")
    .replace(/[^\x00-\x7F]/g, "");
}

export function row(left: string, right: string, width: number = LINE_WIDTH): string {
  const max = width;
  const r = right ?? "";
  const space = max - left.length - r.length;
  return left + " ".repeat(Math.max(1, space)) + r + "\n";
}

// ── Builders de tickets ──────────────────────────────────────────────────

export type PrinterStation = "CASHIER" | "KITCHEN" | "BAR";

export function buildTestTicket(station: PrinterStation): string {
  const now = new Date().toLocaleString("es-MX", { timeZone: "America/Mexico_City" });
  let d = CMD.INIT + CMD.ALIGN_CENTER;
  d += CMD.BOLD_ON + "PRUEBA DE IMPRESION\n" + CMD.BOLD_OFF;
  d += station + "\n" + now + "\n";
  d += CMD.LINE;

  if (station === "CASHIER") {
    d += CMD.ALIGN_LEFT;
    d += row("1x Hamburguesa", "$120.00");
    d += row("2x Refresco", "$60.00");
    d += CMD.LINE;
    d += CMD.BOLD_ON + row("TOTAL:", "$180.00") + CMD.BOLD_OFF;
  } else {
    d += CMD.DOUBLE_ON + CMD.BOLD_ON;
    d += "2x Hamburguesa\n1x Papas\n";
    d += CMD.DOUBLE_OFF + CMD.BOLD_OFF;
    d += CMD.BOLD_ON + "*** Sin cebolla ***\n" + CMD.BOLD_OFF;
  }
  d += CMD.LINE + CMD.ALIGN_CENTER + "OK\n" + CMD.LF + CMD.LF + CMD.CUT;
  return d;
}

// ── Detección de plugin ──────────────────────────────────────────────────
//
// IMPORTANTE: el objeto que devuelve `registerPlugin` de @capacitor/core es
// un Proxy que intercepta TODO acceso a propiedades, incluido `.then`. Si
// devolvemos esa instancia desde una función `async` (o la pasamos a
// `Promise.resolve`/`new Promise(res => res(p))`), el runtime la trata como
// "thenable" e invoca `plugin.then(resolve, reject)` como parte del unwrap.
// Capacitor Android responde con el error nativo:
//
//     "TcpSocket.then() is not implemented on android"
//
// y la promesa que la envuelve se rechaza para SIEMPRE → el botón "Test
// impresión" se queda en "conectando" sin disparar nada útil.
//
// Solución: separar la inicialización (async, vía dynamic import) de la
// consulta del plugin (sync, lee de un wrapper { plugin } que NO es
// thenable). Así en `sendRawTcp` hacemos `await ensurePlugin()` y luego
// `const plugin = getPluginSync()` que devuelve la instancia sin pasar por
// ningún Promise.

let cachedBox: { plugin: TCPSocketPlugin | null } | null = null;
let initPromise: Promise<void> | null = null;

function getPluginSync(): TCPSocketPlugin | null {
  return cachedBox?.plugin ?? null;
}

async function ensurePlugin(): Promise<void> {
  if (cachedBox) return;
  if (!initPromise) {
    initPromise = (async () => {
      try {
        const mod = await import("capacitor-tcp-socket");
        const exported = mod as unknown as {
          TcpSocket?: TCPSocketPlugin;
          TCPSocket?: TCPSocketPlugin;
          default?: TCPSocketPlugin;
        };
        // OJO: leemos en variable local para que el resto de esta función
        // no devuelva el plugin directamente. Lo guardamos detrás del box.
        const plugin = exported.TcpSocket ?? exported.TCPSocket ?? exported.default ?? null;
        cachedBox = { plugin };
      } catch {
        cachedBox = { plugin: null };
      }
    })();
  }
  await initPromise;
}

// ── Validación de IP ──────────────────────────────────────────────────────

/**
 * IPv4 estricta (4 octetos 0-255). Si al plugin TCP nativo le llega algo que
 * no es una IP numérica (un hostname, o una IP con espacios/typos), Android
 * intenta resolverlo por DNS y falla con el críptico "No address associated
 * with hostname". Validamos antes para dar un mensaje accionable.
 */
export function isValidIPv4(value: string): boolean {
  const m = value.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  return m.slice(1).every((octet) => Number(octet) <= 255);
}

/** Quita TODO el whitespace (no solo bordes) — registros viejos pudieron guardarse con espacios internos. */
export function sanitizeIp(value: string | null | undefined): string {
  return String(value ?? "").replace(/\s+/g, "");
}

// ── Envío TCP ────────────────────────────────────────────────────────────

const DEFAULT_PORT = 9100;
const SOCKET_TIMEOUT_MS = 6000;

// Resiliencia de impresión (ver "comanda intermitente"):
//
// La impresión de PRUEBA siempre jala porque abre UNA conexión aislada y
// manual. La comanda en cambio se dispara por código vía Promise.all (varias
// impresoras KITCHEN/BAR) y puede solaparse con otra comanda/recibo. Las
// térmicas en el puerto 9100 (raw/JetDirect) aceptan UNA sola sesión TCP a la
// vez: una segunda conexión simultánea a la misma IP se rechaza o se queda
// colgada hasta el timeout de 6s → la comanda se pierde de forma intermitente.
// Además, un microcorte de Wi-Fi sin reintento = comanda perdida.
//
// Mitigación, contenida 100% aquí (no cambia call-sites ni UI):
//   1. MUTEX POR IP — serializamos los envíos a una misma impresora para que
//      nunca haya dos sockets abiertos a la vez. Impresoras DISTINTAS siguen
//      en paralelo (cada IP tiene su propia cola), preservando el Promise.all.
//   2. REINTENTOS con backoff — los fallos transitorios (printer ocupada por
//      el socket anterior, hipo de Wi-Fi) se reintentan en vez de perderse.
//   3. SETTLE tras desconectar — pausa breve antes de liberar la cola para
//      darle tiempo a la impresora de cerrar su sesión antes del siguiente job.
const PRINT_RETRIES = 3;
const RETRY_BACKOFF_MS = [200, 500];
const SETTLE_AFTER_PRINT_MS = 150;

// Troceado para pedidos grandes (ver attemptSendRawTcp). Las térmicas en el
// puerto 9100 tienen un buffer de entrada chico (~4KB típico) y sin control de
// flujo: mandar un ticket grande en un solo send desborda el buffer y el socket
// se queda colgado hasta el timeout → "no imprime". Mandamos en chunks con una
// pausa entre cada uno para darle tiempo a la impresora de drenar.
const PRINT_CHUNK_BYTES = 1024;
const CHUNK_DELAY_MS = 30;

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Corre `p` con un límite de tiempo; rechaza con `msg` si se excede. */
function raceTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(msg)), ms);
  });
  return Promise.race([
    p.then(
      (v) => { clearTimeout(timer); return v; },
      (e) => { clearTimeout(timer); throw e; },
    ),
    timeout,
  ]);
}

// Cola serializada por clave `ip:port`. Cada nuevo envío encadena tras el
// anterior (haya tenido éxito o no) para garantizar exclusión por impresora.
const ipLocks = new Map<string, Promise<void>>();

function withIpLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = ipLocks.get(key) ?? Promise.resolve();
  // `prev.then(fn, fn)` corre `fn` cuando el anterior termina, sin importar si
  // resolvió o rechazó (no queremos que un fallo previo rompa la cadena).
  const run = prev.then(fn, fn);
  // El tail almacenado nunca rechaza, así la cola sobrevive a errores.
  ipLocks.set(key, run.then(() => {}, () => {}));
  return run;
}

export interface PrintTarget {
  ip: string;
  port?: number | null;
}

// Un payload de impresión es texto (caso normal → se envía utf8, como siempre)
// o una lista de segmentos texto/binario (para incrustar bytes crudos como el
// raster del logo, que NO sobreviven a utf8/normalizeThermalText). Los arrays
// se serializan a HEX, que transporta los 256 valores de byte sin pérdida.
export type PrintPayload = string | Array<string | Uint8Array>;

/** Concatena segmentos a bytes: strings → ASCII (tras normalizar); Uint8Array tal cual. */
function segmentsToBytes(segments: Array<string | Uint8Array>): Uint8Array {
  const parts: number[] = [];
  for (const seg of segments) {
    if (typeof seg === "string") {
      const norm = normalizeThermalText(seg);
      for (let i = 0; i < norm.length; i += 1) parts.push(norm.charCodeAt(i) & 0xff);
    } else {
      for (let i = 0; i < seg.length; i += 1) parts.push(seg[i]!);
    }
  }
  return Uint8Array.from(parts);
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) hex += bytes[i]!.toString(16).padStart(2, "0");
  return hex;
}

/**
 * Convierte un PrintPayload a bytes crudos ESC/POS. Es la representación que
 * consume el transporte WebUSB (transferOut espera un buffer). Reusa la misma
 * semántica del envío TCP: los strings se normalizan a ASCII (1 byte/char) y
 * los segmentos binarios (raster del logo) se preservan tal cual.
 */
export function payloadToBytes(payload: PrintPayload): Uint8Array {
  return typeof payload === "string" ? segmentsToBytes([payload]) : segmentsToBytes(payload);
}

// ── Transporte de navegador (WebUSB, "desde Chrome") ──────────────────────
//
// En el APK la impresión es TCP nativo al puerto 9100 (LAN). Un navegador NO
// puede abrir sockets TCP, así que en Chrome/Edge la impresora térmica se maneja
// por WebUSB (ver printer-usb.ts). Detectamos la plataforma con Capacitor:
// nativo → seguimos con TCP como siempre; web → intentamos WebUSB.

let cachedIsNative: boolean | null = null;
async function isNativePlatform(): Promise<boolean> {
  if (cachedIsNative !== null) return cachedIsNative;
  try {
    // Import dinámico (mismo patrón que haptics.ts) para no inflar el bundle
    // web ni fallar en SSR/export de Next.
    const { Capacitor } = await import("@capacitor/core");
    cachedIsNative = Boolean(Capacitor.isNativePlatform());
  } catch {
    cachedIsNative = false;
  }
  return cachedIsNative;
}

/**
 * Intenta enviar el payload por WebUSB cuando corremos en navegador. Devuelve
 * el mismo shape ok/failed de dispatchToStations, o `null` cuando NO aplica el
 * transporte USB (estamos en el APK nativo, o el navegador no tiene WebUSB) para
 * que el orquestador caiga al transporte TCP de siempre. Nunca lanza: los fallos
 * se reportan en `failed` para no romper el flujo del POS.
 */
async function tryBrowserUsb(
  payload: PrintPayload,
): Promise<{ ok: number; failed: Array<{ name: string; error: string }> } | null> {
  // APK nativo → conserva TCP 9100 (LAN). Solo los navegadores usan WebUSB.
  if (await isNativePlatform()) return null;
  let usb: typeof import("./printer-usb");
  try {
    usb = await import("./printer-usb");
  } catch {
    return null;
  }
  if (!usb.isWebUsbAvailable()) return null;
  try {
    await usb.sendRawUsb(payloadToBytes(payload));
    return { ok: 1, failed: [] };
  } catch (e) {
    const err = e as { message?: string };
    return { ok: 0, failed: [{ name: "Impresora USB (Chrome)", error: err?.message || "fallo USB" }] };
  }
}

/** Un único intento de conexión + envío + desconexión. */
async function attemptSendRawTcp(
  plugin: TCPSocketPlugin,
  ip: string,
  port: number,
  payload: PrintPayload,
): Promise<void> {
  let clientId: number | null = null;
  try {
    const conn = await raceTimeout(
      plugin.connect({ ipAddress: ip, port }),
      SOCKET_TIMEOUT_MS,
      "Timeout de conexión (6s) — impresora no responde",
    );
    clientId = conn.client;

    // Caso normal (string): ESC/POS de texto, todo ≤0x7F tras normalizar →
    // se envía utf8 como siempre. Caso binario (segmentos, p.ej. logo raster):
    // se serializa a HEX para no perder los bytes >0x7F.
    let data: string;
    let encoding: "utf8" | "hex";
    let chunkLen: number; // longitud del chunk medida en chars de `data`
    if (typeof payload === "string") {
      data = normalizeThermalText(payload);
      encoding = "utf8";
      chunkLen = PRINT_CHUNK_BYTES; // 1 char ≤0x7F = 1 byte
    } else {
      data = bytesToHex(segmentsToBytes(payload));
      encoding = "hex";
      chunkLen = PRINT_CHUNK_BYTES * 2; // 2 chars hex = 1 byte
    }

    // Troceo: cada chunk con su PROPIO timeout (un ticket grande no debe
    // morir por un solo límite de 6s sobre todo el envío) y una pausa entre
    // chunks para no desbordar el buffer de la impresora.
    for (let offset = 0; offset < data.length; offset += chunkLen) {
      const chunk = data.slice(offset, offset + chunkLen);
      await raceTimeout(
        plugin.send({ client: clientId, data: chunk, encoding }),
        SOCKET_TIMEOUT_MS,
        "Timeout de envío (6s) — impresora no responde",
      );
      if (offset + chunkLen < data.length) await delay(CHUNK_DELAY_MS);
    }
  } finally {
    if (clientId !== null) {
      try { await plugin.disconnect({ client: clientId }); } catch { /* noop */ }
    }
  }
}

/**
 * Envía un payload ESC/POS al puerto raw de la impresora.
 * Resuelve cuando la escritura completa; rechaza con mensaje claro si
 * la conexión falla, hay timeout o el plugin no está disponible.
 *
 * Serializa por IP y reintenta para sobrevivir colisiones y transitorios
 * (ver nota de resiliencia arriba).
 */
export async function sendRawTcp(target: PrintTarget, payload: PrintPayload): Promise<void> {
  const ip = sanitizeIp(target.ip);
  const port = Number(target.port) || DEFAULT_PORT;
  if (!ip || ip === "0.0.0.0") {
    throw new Error("IP de impresora no configurada");
  }
  if (!isValidIPv4(ip)) {
    throw new Error(`IP de impresora invalida ("${ip}") — usa solo numeros y puntos, ej. 192.168.1.84`);
  }

  await ensurePlugin();
  const plugin = getPluginSync();
  if (!plugin) {
    throw new Error("Plugin TCP no disponible (corre el APK; en web usa el TPV nativo).");
  }

  return withIpLock(`${ip}:${port}`, async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt < PRINT_RETRIES; attempt += 1) {
      try {
        await attemptSendRawTcp(plugin, ip, port, payload);
        // Settle: dale tiempo a la impresora de liberar su sesión TCP antes
        // de que el siguiente job en la cola intente conectarse.
        await delay(SETTLE_AFTER_PRINT_MS);
        return;
      } catch (e) {
        lastError = e;
        // No esperamos tras el último intento.
        if (attempt < PRINT_RETRIES - 1) {
          await delay(RETRY_BACKOFF_MS[attempt] ?? 500);
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("Fallo de impresión TCP tras reintentos");
  });
}

/**
 * Imprime un ticket de prueba en la estación dada.
 * Es la función que dispara el botón "Test de Impresión" del admin.
 */
export async function printTestTicket(
  target: PrintTarget & { connectionType?: string; bluetoothAddress?: string | null },
  station: PrinterStation,
): Promise<void> {
  const payload = buildTestTicket(station);
  if (target.connectionType === "BLUETOOTH") {
    const { sendRawBluetooth } = await import("./printer-bluetooth");
    return sendRawBluetooth(target.bluetoothAddress, payloadToBytes(payload));
  }
  // Chrome/Edge (WebUSB): prueba contra la térmica USB local. Lanza en error
  // para que el botón "Test de impresión" del admin muestre el motivo.
  const usbRes = await tryBrowserUsb(payload);
  if (usbRes) {
    if (usbRes.ok > 0) return;
    throw new Error(usbRes.failed[0]?.error || "Fallo de impresión USB");
  }
  return sendRawTcp(target, payload);
}

// ── Tipos para builders de tickets reales ─────────────────────────────────

export interface PrinterRecord {
  id: string;
  name: string;
  type: PrinterStation | string;
  ip: string | null;
  port: number | null;
  connectionType: "USB" | "NETWORK" | "BLUETOOTH" | string;
  bluetoothAddress?: string | null;
  isActive: boolean;
  isVirtual?: boolean;
  // Estaciones que cubre. Cuando vacío, se usa solo `type` como
  // fallback (impresora térmica tradicional con un único rol).
  // Cuando tiene contenido, dispatchToStations considera la unión:
  // un Printer con stations=[KITCHEN,BAR] recibirá comandas de
  // ambas estaciones aunque su `type` siga siendo KITCHEN.
  stations?: string[];
  // Printer Groups de los que este Printer es miembro. Llenado por el
  // caller cuando GET /api/printers regrese los joins (ver
  // SidebarTicket.fetchPrinters). Vacío = el printer no participa del
  // enrutamiento por groups y solo le llegan tickets si está en el
  printerGroupIds?: string[];
  printerGroupRefs?: Array<{ id: string; name: string }>;
}

export interface TicketModifier {
  name: string;
  priceAdd?: number;
  isKitchenNote?: boolean;
}

// Una parte de combo lista para rutear a su estación en la comanda de cocina.
// Estructuralmente compatible con ComboPart de ticketStore (no se importa para
// no acoplar el cliente de impresión al store).
export interface ComboPart {
  name: string;
  quantity: number;
  printerGroupIds: string[];
}

export interface TicketItem {
  name: string;
  quantity: number;
  // Peso en kg para líneas por báscula. Cuando está presente, `price` es por
  // kg y el total de la línea = price × weightKg (no price × quantity).
  weightKg?: number | null;
  // Importe de línea por peso persistido por el servidor (ya redondeado).
  subtotal?: number | null;
  // Unidad de medida mostrada (pz/orden/bolsa/…). Cosmética: "$X / unit".
  unit?: string | null;
  price: number;
  notes?: string | null;
  modifiers?: TicketModifier[] | null;
  /** Desglose del producto a imprimir SOLO en la comanda de cocina (no en el
   *  recibo). Pensado para combos/promos: el nombre queda limpio ("Botana de
   *  Papás") y cocina ve el contenido en una sub-línea entre paréntesis. Se
   *  puebla con comboKitchenDetail(); null = no imprimir nada. */
  kitchenDetail?: string | null;
  // En DINE_IN: a qué comensal pertenece. null = compartido.
  seatNumber?: number | null;
  // Printer Groups resueltos para este item — override item-level si
  // existe, default heredado de la categoría si no. El dispatcher usa
  // este array para enrutar la comanda a las impresoras correctas.
  printerGroupIds?: string[];
  // Partes de un combo configurable, cada una con su propia estación. Si viene
  // con ≥1 parte (todas con estación resuelta), printKitchenTickets EXPLOTA el
  // combo: manda cada componente a su área (Freidora/Cocina/Barra) como línea
  // propia en vez de una sola. Solo afecta la comanda de cocina; el recibo del
  // cliente sigue con una sola línea y el precio del combo.
  comboParts?: ComboPart[] | null;
  // Nombre del combo al que pertenece una línea ya explotada. Se imprime como
  // sub-línea SIEMPRE (sin gate de config) para que cocina sepa que es parte de
  // un combo. Ej: "Alitas BBQ" con "(Combo: Combo Alitas)" debajo.
  comboOf?: string | null;
}

/** Normaliza los importes de un OrderItem de la API/local DB para imprimir.
 * Prisma Decimal puede serializar weightKg como string (p.ej. "1.500").
 * Reusar este helper evita que la reimpresión pierda el peso.
 */
export function receiptItemPricing(item: {
  quantity?: number | string | null;
  weightKg?: number | string | null;
  unitPrice?: number | string | null;
  price?: number | string | null;
  subtotal?: number | string | null;
  unit?: string | null;
  menuItem?: { unit?: string | null } | null;
}): Pick<TicketItem, "quantity" | "weightKg" | "price" | "subtotal" | "unit"> {
  const weight = item.weightKg != null ? Number(item.weightKg) : null;
  const subtotal = item.subtotal != null ? Number(item.subtotal) : null;
  return {
    quantity: Number(item.quantity ?? 1),
    weightKg: weight != null && Number.isFinite(weight) && weight > 0 ? weight : null,
    price: Number(item.unitPrice ?? item.price ?? 0),
    subtotal: subtotal != null && Number.isFinite(subtotal) && subtotal >= 0 ? subtotal : null,
    unit: item.menuItem?.unit ?? item.unit ?? null,
  };
}

/** El precio incluye modificadores; no se suman de nuevo. */
export function receiptItemLineTotal(item: TicketItem): number {
  if (item.weightKg != null) {
    if (item.subtotal != null && Number.isFinite(item.subtotal)) return item.subtotal;
    return item.price * Number(item.weightKg);
  }
  return item.price * item.quantity;
}

/**
 * Desglose de cocina para combos/promos. Devuelve la `description` SOLO cuando
 * el producto es promo/combo (`isPromo`), para que la comanda muestre qué trae
 * sin ensuciar el resto del menú (las descripciones de productos normales —p.ej.
 * "todas las hamburguesas vienen con papas…"— NO se imprimen). Fuente: el item
 * del catálogo (carrito) o el `menuItem` de la orden; ambos traen isPromo +
 * description. null = no imprimir sub-línea.
 */
export function comboKitchenDetail(
  src: { isPromo?: boolean | null; description?: string | null } | null | undefined,
): string | null {
  if (!src || !src.isPromo) return null;
  const d = (src.description ?? "").trim();
  return d ? d : null;
}

/**
 * Config aplicable al render de la comanda. Se carga desde
 * TicketConfig (locationId) y se pasa al builder. Cualquier campo
 * undefined cae al default — el builder funciona sin config en
 * absoluto, manteniendo compatibilidad con call-sites legacy.
 */
export interface KitchenTicketConfig {
  header?: string;
  footer?: string;
  showOrderNumber?: boolean;
  showTime?: boolean;
  showOrderType?: boolean;
  showTableNumber?: boolean;
  showCustomerName?: boolean;
  showModifiers?: boolean;
  showNotes?: boolean;
  // Imprime el desglose de combos/promos (kitchenDetail) como sub-línea en
  // cocina. Opt-in (default false); se activa desde /admin/tickets.
  showItemDescription?: boolean;
  groupBySeat?: boolean;
  separateByGroup?: boolean;
  // Granularidad de la comanda: "consolidated" (default) imprime todos los
  // productos del pedido en una sola comanda; "per_item" imprime una comanda
  // independiente por cada producto. Ortogonal al ruteo por Printer Groups —
  // se aplica a los items que ya le tocan a cada impresora destino.
  kitchenPrintMode?: "consolidated" | "per_item";
  fontSize?: "normal" | "large" | "xlarge";
  // Tipografía de la comanda (espejo del recibo).
  fontFamily?: string | null;
  lineSpacing?: string | null;
  lineWeight?: string | null;
  paperWidth?: string | null;
  // Tamaño del nombre del ticket (Mesa/cliente) — elemento principal.
  ticketNameSize?: "normal" | "large" | "xlarge";
  kitchenInvertModifiers?: boolean;
  kitchenModifiersFontSize?: "normal" | "large";
  kitchenItemSeparator?: boolean;
  kitchenLayout?: string;
  kitchenFooter?: string;
}

export interface KitchenTicketInput {
  orderNumber?: string | null;
  orderType?: "DINE_IN" | "TAKEOUT" | "DELIVERY" | string | null;
  tableNumber?: string | null;
  customerName?: string | null;
  items: TicketItem[];
  /** Si true, prepende un banner "*** REIMPRESION ***" al ticket para
   *  que cocina identifique la duplicación y no prepare 2 veces. */
  isReprint?: boolean;
  /** Si true, marca el ticket como "ARTICULO ANULADO" — el/los items ya
   *  no van a prepararse (o hay que descartarlos si ya se hicieron). Tiene
   *  prioridad visual sobre isReprint. */
  isCancel?: boolean;
  /** Si true, marca el ticket como "PARCIAL" — se está reimprimiendo
   *  solo un subset de los items originales. */
  isPartial?: boolean;
  assignmentName?: string | null;
  /** Estado de pago para comandas web/delivery: imprime un banner visible
   *  "PAGADO" o "PENDIENTE DE PAGO" para que caja/cocina sepan si hay que
   *  cobrar. undefined = no mostrar nada (comportamiento histórico, p.ej.
   *  dine-in que se cobra al final). */
  paid?: boolean | null;
  /** Método de pago a mostrar bajo el banner (Efectivo/Transferencia/...). */
  paymentMethod?: string | null;
  /** Configuración admin para mostrar/ocultar campos y ajustar tamaño. */
  config?: KitchenTicketConfig;
}

export interface ReceiptInput {
  orderNumber?: string | null;
  orderType?: "DINE_IN" | "TAKEOUT" | "DELIVERY" | string | null;
  tableNumber?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  items: TicketItem[];
  subtotal: number;
  discount?: number | null;
  /** Descuento automático por promo NxM (3x2). Server-side; informativo en el recibo. */
  promoDiscount?: number | null;
  tax?: number | null;
  tip?: number | null;
  // Costo de envío (DELIVERY). Se imprime como renglón "Envío:" para que los
  // productos + envío − descuento cuadren con el TOTAL a la vista. El backend
  // ya lo sumó dentro de `total` (ver store.routes/orders.routes), aquí solo
  // se DESGLOSA — no se vuelve a sumar.
  deliveryFee?: number | null;
  // ¿El envío causa IVA? Default true (envío con IVA incluido, igual que el
  // resto del ticket). Si false, el envío se excluye de la base gravable del
  // desglose de IVA. Configurable desde Tickets (admin).
  deliveryFeeTaxed?: boolean;
  total: number;
  paymentMethod?: string | null;
  /** Cobro mixto (split-tender): desglose por método. Se imprime bajo "Pago:". */
  paymentBreakdown?: { method: string; amount: number }[] | null;
  businessName?: string | null;
  businessFooter?: string | null;
  // Nuevos campos de configuración
  showLogo?: boolean;
  logoUrl?: string | null;
  showAddress?: boolean;
  address?: string | null;
  showPhone?: boolean;
  phone?: string | null;
  showOrderNumber?: boolean | null;  // imprimir "Pedido: #folio" en el recibo (default true)
  showCustomerData?: boolean | null; // imprimir "Cliente: <nombre>" en el recibo (default true)
  // WiFi para clientes al pie del recibo (red + contraseña).
  showWifi?: boolean | null;
  wifiSsid?: string | null;
  wifiPassword?: string | null;
  // Datos para pagar por TRANSFERENCIA (banco/titular/CLABE). Solo se imprimen
  // en la cuenta PENDIENTE de pago (paid=false) — el recibo pagado los omite.
  showTransferData?: boolean | null;
  transferBank?: string | null;
  transferAccountName?: string | null;
  transferAccountNumber?: string | null;
  // ── Identidad de negocio extendida (encabezado fiscal) ──────────────────
  // Si el tenant aún no define estos campos, el builder los omite (no imprime
  // líneas vacías). Ver reporte "campos del tenant a agregar".
  businessType?: string | null;   // giro comercial (ej. "Restaurante")
  rfc?: string | null;            // RFC del emisor
  // ── Auditoría de caja ───────────────────────────────────────────────────
  cashierName?: string | null;    // cajero/empleado que cobró
  terminalName?: string | null;   // terminal/dispositivo
  // ── Lugar ───────────────────────────────────────────────────────────────
  numberOfGuests?: number | null; // para "Comensales: N" cuando no hay mesa
  // ── Bloque de factura (QR) ──────────────────────────────────────────────
  showInvoiceQr?: boolean;
  invoiceUrl?: string | null;     // destino del QR (ej. facturacion.masterburguers.com)
  invoiceFolio?: string | null;   // folio fiscal (ej. MB-00123)
  // ── Propina sugerida (informativa, típico dine-in) ──────────────────────
  suggestedTipPercents?: number[];
  // Tipografía (config admin). fontFamily decide Font A/B; fontSize el alto;
  // lineSpacing el interlineado; lineWeight qué tan marcadas las líneas.
  fontFamily?: string | null;
  fontSize?: string | null;
  lineSpacing?: string | null;
  lineWeight?: string | null;
  paperWidth?: string | null;
  // Recibo compacto: interlineado apretado + sin renglones en blanco (ahorra papel).
  compactMode?: boolean;
  // ── Opciones POR LÍNEA (de-clutter del recibo, /admin/tickets) ───────────
  showItemsPrice?: boolean | null;    // false = oculta importes por línea (deja solo el total)
  showModifiers?: boolean | null;     // imprimir modificadores en el recibo (default true)
  showNotes?: boolean | null;         // imprimir notas del producto (opt-in, default false)
  itemSpacing?: string | null;        // "tight" | "normal" | "loose" (loose = línea en blanco entre ítems)
  showItemSeparator?: boolean | null; // línea punteada entre productos
  modifierIndent?: string | null;     // "none" | "normal" | "wide" — sangría de modificadores/notas
  // ── Estado de cobro ──────────────────────────────────────────────────────
  // paid===false → cuenta sin pagar: título "CUENTA" + "Pendiente de cobro".
  // true o undefined → recibo normal: "RECIBO" + "TOTAL".
  paid?: boolean | null;
  // ── QR de lealtad (registro de cliente para acumular puntos) ─────────────
  showLoyaltyQr?: boolean | null;
  loyaltyUrl?: string | null;         // destino del QR (tienda en línea / registro)
}

// Etiqueta de tipo de orden para el recibo — fuente única en lib/orderTypes.
const ORDER_TYPE_LABEL = ORDER_TYPE_ACTION;

// Método de pago → español. Mapa explícito (no hardcode en el render) para que
// agregar un método nuevo sea una sola línea. Cubre todo el enum PaymentMethod.
const PAYMENT_LABEL: Record<string, string> = {
  CASH:             "EFECTIVO",
  CASH_ON_DELIVERY: "EFECTIVO",
  CARD:             "TARJETA",
  CARD_PRESENT:     "TARJETA",
  TRANSFER:         "TRANSFERENCIA",
  SPEI:             "TRANSFERENCIA",
  OXXO:             "OXXO",
  COURTESY:         "CORTESIA",
  PENDING:          "PENDIENTE",
  EMPLOYEE_ACCOUNT: "A CUENTA (EMPLEADO)",
  MIXED:            "MIXTO",
};

/** Traduce el método de pago a español; desconocido → se muestra tal cual (upper). */
export function paymentLabel(method?: string | null): string {
  if (!method) return "";
  const key = String(method).toUpperCase();
  return PAYMENT_LABEL[key] ?? key;
}

/**
 * Antepone una etiqueta SÓLO si el valor no la trae ya, evitando duplicados
 * tipo "Mesa Mesa 12". `withLabel("Mesa", "Mesa 12") → "Mesa 12"`;
 * `withLabel("Mesa", "12") → "Mesa 12"`.
 */
export function withLabel(label: string, value: string): string {
  const v = String(value ?? "").trim();
  if (!v) return label;
  return new RegExp(`^${label}\\b`, "i").test(v) ? v : `${label} ${v}`;
}

/**
 * Núcleo de envoltura: imprime `<prefix><nombre> ....... <importe>`, quebrando
 * el nombre a líneas siguientes con sangría (en vez de truncar con "...") para
 * no perder información. El importe va sólo en la primera línea. Compartido por
 * `formatProductLine` (con prefijo "Nx ") y `formatNameAmountLine` (sin prefijo,
 * estilo Loyverse donde la cantidad va en un renglón aparte).
 */
function wrapLineWithAmount(
  prefix: string,
  name: string,
  amount: string,
  width: number,
  indent: string,
): string {
  const firstNameMax = Math.max(1, width - amount.length - 1 - prefix.length);
  const contMax = Math.max(1, width - indent.length);

  const lines: string[] = [];
  let cur = "";
  let max = firstNameMax;
  const flush = () => { lines.push(cur); cur = ""; max = contMax; };
  for (let word of String(name ?? "").split(/\s+/).filter(Boolean)) {
    // Palabra más larga que el ancho disponible → corte duro.
    while (word.length > max) {
      if (cur) flush();
      lines.push(word.slice(0, max));
      word = word.slice(max);
      max = contMax;
    }
    const cand = cur ? `${cur} ${word}` : word;
    if (cand.length > max && cur) { flush(); cur = word; }
    else cur = cand;
  }
  if (cur) lines.push(cur);
  if (lines.length === 0) lines.push("");

  let out = row(prefix + lines[0], amount, width);
  for (let i = 1; i < lines.length; i += 1) out += indent + lines[i] + "\n";
  return out;
}

/**
 * Renderiza una línea de producto: `Nx Nombre .......  $importe`. Si el nombre
 * no cabe, lo envuelve a líneas siguientes con sangría.
 */
export function formatProductLine(
  quantity: number,
  name: string,
  amount: string,
  width: number,
  indent = "   ",
): string {
  return wrapLineWithAmount(`${quantity}x `, name, amount, width, indent);
}

/**
 * Renderiza el renglón `Nombre ........ $importe` SIN prefijo de cantidad
 * (estilo Loyverse): la cantidad y el precio unitario van debajo en otra línea.
 */
export function formatNameAmountLine(
  name: string,
  amount: string,
  width: number,
  indent = "  ",
): string {
  return wrapLineWithAmount("", name, amount, width, indent);
}

/**
 * Bloque ESC/POS para imprimir un QR (modelo 2). Lo soportan la mayoría de
 * térmicas modernas (Epson y compatibles, incl. las del puerto 9100). Si el
 * firmware no lo entiende, ignora los comandos y el resto del ticket sale igual.
 * Todos los bytes son ≤ 0x7F, así que sobreviven a normalizeThermalText().
 */
export function qrCode(data: string, moduleSize = 6): string {
  const c = (n: number) => String.fromCharCode(n);
  const payload = String(data ?? "");
  const len = payload.length + 3;
  const pL = len & 0xff;
  const pH = (len >> 8) & 0xff;
  const size = Math.min(15, Math.max(1, moduleSize));
  return (
    // Modelo 2
    GS + "(k" + c(4) + c(0) + c(49) + c(65) + c(50) + c(0) +
    // Tamaño de módulo
    GS + "(k" + c(3) + c(0) + c(49) + c(67) + c(size) +
    // Nivel de corrección de errores = M
    GS + "(k" + c(3) + c(0) + c(49) + c(69) + c(48) +
    // Cargar datos en el símbolo
    GS + "(k" + c(pL) + c(pH) + c(49) + c(80) + c(48) + payload +
    // Imprimir el símbolo
    GS + "(k" + c(3) + c(0) + c(49) + c(81) + c(48)
  );
}

// ── Builders ──────────────────────────────────────────────────────────────

export function buildKitchenTicket(input: KitchenTicketInput): string {
  const time = new Date().toLocaleTimeString("es-MX", { timeZone: "America/Mexico_City", hour: "2-digit", minute: "2-digit" });
  const cfg = {
    header:           input.config?.header           ?? "",
    footer:           input.config?.footer           ?? "",
    showOrderNumber:  input.config?.showOrderNumber  ?? true,
    showTime:         input.config?.showTime         ?? true,
    showOrderType:    input.config?.showOrderType    ?? true,
    showTableNumber:  input.config?.showTableNumber  ?? true,
    showCustomerName: input.config?.showCustomerName ?? true,
    showModifiers:    input.config?.showModifiers    ?? true,
    showNotes:        input.config?.showNotes        ?? true,
    showItemDescription: input.config?.showItemDescription ?? false,
    groupBySeat:      input.config?.groupBySeat      ?? true,
    separateByGroup:  input.config?.separateByGroup  ?? false,
    fontSize:         input.config?.fontSize         ?? "large",
    fontFamily:       input.config?.fontFamily       ?? "monospace",
    lineSpacing:      input.config?.lineSpacing      ?? "normal",
    lineWeight:       input.config?.lineWeight       ?? "bold",
    paperWidth:       input.config?.paperWidth       ?? "80mm",
    ticketNameSize:   input.config?.ticketNameSize   ?? "large",
    kitchenInvertModifiers: input.config?.kitchenInvertModifiers ?? false,
    kitchenModifiersFontSize: input.config?.kitchenModifiersFontSize ?? "normal",
    kitchenItemSeparator: input.config?.kitchenItemSeparator ?? false,
    kitchenLayout:    input.config?.kitchenLayout    ?? "",
    kitchenFooter:    input.config?.kitchenFooter    ?? "",
  };

  const savedBlocks = parseKitchenLayout(cfg.kitchenLayout);
  const blocks = savedBlocks.length ? savedBlocks : legacyKitchenLayout(cfg);

  const heavy = cfg.lineWeight === "bold";
  let d =
    CMD.INIT +
    fontCmd(cfg.fontFamily) +
    spacingCmd(cfg.lineSpacing) +
    (heavy ? CMD.DBLSTRIKE_ON : "") +
    CMD.ALIGN_CENTER;

  if (input.isCancel) {
    d += CMD.BOLD_ON + CMD.DOUBLE_ON;
    d += "*** ARTICULO ANULADO ***\n";
    d += "*** NO PREPARAR ***\n";
    d += CMD.DOUBLE_OFF + CMD.BOLD_OFF;
    d += CMD.LINE;
  }
  if (input.isReprint && !input.isCancel) {
    d += CMD.BOLD_ON + CMD.DOUBLE_ON;
    d += "*** REIMPRESION ***\n";
    d += CMD.DOUBLE_OFF + CMD.BOLD_OFF;
    if (input.isPartial) {
      d += CMD.BOLD_ON + "(parcial)\n" + CMD.BOLD_OFF;
    }
    d += CMD.LINE;
  }
  if (input.paid === true || input.paid === false) {
    d += CMD.BOLD_ON + CMD.DOUBLE_ON;
    d += (input.paid ? "** PAGADO **" : "** PENDIENTE DE PAGO **") + "\n";
    d += CMD.DOUBLE_OFF + CMD.BOLD_OFF;
    if (input.paymentMethod) {
      d += paymentLabel(input.paymentMethod) + "\n";
    }
    d += CMD.LINE;
  }

  // Iterar por cada bloque
  for (const b of blocks) {
    if (b.type === "DIVIDER") {
      d += CMD.ALIGN_CENTER + (b.char || "-").repeat(32) + "\n";
    }
    else if (b.type === "TEXT") {
      d += CMD.ALIGN_CENTER + CMD.BOLD_ON + (b.text || "") + "\n" + CMD.BOLD_OFF;
    }
    else if (b.type === "TITLE") {
      d += CMD.ALIGN_CENTER;
      const nameSizeOn = b.size === "normal" ? "" : b.size === "xlarge" ? CMD.TRIPLE_ON : CMD.DOUBLE_ON;
      const nameSizeOff = b.size === "normal" ? "" : CMD.DOUBLE_OFF;
      const mesaLabel = b.showTable && input.tableNumber ? withLabel("Mesa", String(input.tableNumber)) : "";
      const rawName = b.showCustomer && input.customerName ? String(input.customerName).trim() : "";
      const nameIsReal = !!rawName && rawName.toLowerCase() !== mesaLabel.toLowerCase() && rawName.toLowerCase() !== String(input.tableNumber ?? "").trim().toLowerCase();
      const hasTitle = mesaLabel || nameIsReal || (b.showStation && cfg.separateByGroup);
      if (hasTitle) {
        d += CMD.BOLD_ON + "==============================\n" + CMD.BOLD_OFF;
        if (mesaLabel) {
          d += nameSizeOn + CMD.BOLD_ON + mesaLabel + "\n" + CMD.BOLD_OFF + nameSizeOff;
          if (nameIsReal) d += CMD.BOLD_ON + rawName + "\n" + CMD.BOLD_OFF;
        } else if (nameIsReal) {
          d += nameSizeOn + CMD.BOLD_ON + rawName + "\n" + CMD.BOLD_OFF + nameSizeOff;
        }
        if (b.showStation && cfg.separateByGroup && input.assignmentName?.trim()) {
          d += CMD.BOLD_ON + CMD.DOUBLE_ON;
          d += input.assignmentName.trim().toUpperCase() + "\n";
          d += CMD.DOUBLE_OFF + CMD.BOLD_OFF;
        }
        d += CMD.BOLD_ON + "==============================\n" + CMD.BOLD_OFF;
      }
      if (cfg.header.trim()) {
        d += CMD.BOLD_ON + cfg.header.trim() + "\n" + CMD.BOLD_OFF;
      }
    }
    else if (b.type === "ORDER_INFO") {
      d += CMD.ALIGN_CENTER;
      if (b.showOrderNumber && input.orderNumber) d += "#" + input.orderNumber + "\n";
      if (b.showTime) d += time + "\n";
      if (b.showType && input.orderType) d += (ORDER_TYPE_LABEL[input.orderType] || input.orderType) + "\n";
    }
    else if (b.type === "ITEMS") {
      d += CMD.ALIGN_LEFT;
      const isDineIn = input.orderType === "DINE_IN";
      const seatBuckets = new Map<number | "shared", TicketItem[]>();
      if (isDineIn && b.groupBySeat) {
        for (const it of input.items) {
          const key: number | "shared" = typeof it.seatNumber === "number" ? it.seatNumber : "shared";
          const arr = seatBuckets.get(key) ?? [];
          arr.push(it);
          seatBuckets.set(key, arr);
        }
      }
      const shouldGroupBySeat = isDineIn && b.groupBySeat && seatBuckets.size >= 2;

      const itemSizeOn = b.size === "normal" ? "" : b.size === "xlarge" ? CMD.TRIPLE_ON : CMD.DOUBLE_ON;
      const itemSizeOff = b.size === "normal" ? "" : CMD.DOUBLE_OFF;
      const itemBoldOn = b.weight === "light" ? "" : CMD.BOLD_ON;
      const itemBoldOff = b.weight === "light" ? "" : CMD.BOLD_OFF;
      const modifierSizeOn =
        cfg.kitchenModifiersFontSize === "large" ? CMD.DOUBLE_ON : "";
      const modifierSizeOff =
        cfg.kitchenModifiersFontSize === "large" ? CMD.DOUBLE_OFF : "";
      const renderItem = (item: TicketItem) => {
        let s = itemSizeOn + itemBoldOn;
        const qtyLabel = item.weightKg != null ? `${Number(item.weightKg).toFixed(3).replace(/\.?0+$/, "")} kg` : `${item.quantity}x`;
        s += `>> ${qtyLabel} ${item.name}\n`;
        if (item.comboOf && item.comboOf.trim()) {
          s += itemSizeOff + `  (Combo: ${item.comboOf.trim()})\n` + itemSizeOn;
        }
        if (cfg.showItemDescription && item.kitchenDetail && item.kitchenDetail.trim()) {
          s += itemSizeOff + `  (${item.kitchenDetail.trim()})\n` + itemSizeOn;
        }
        if (b.showModifiers && item.modifiers && item.modifiers.length > 0) {
          s += itemSizeOff;
          for (const m of item.modifiers) {
            const isRemoval = /^sin\s/i.test(m.name);
            const nameText = isRemoval ? m.name.replace(/^sin\s/i, "[-] SIN ") : (m.priceAdd === 0 || m.isKitchenNote ? m.name : `[+] ${m.name}`);
            const modifierText = cfg.kitchenInvertModifiers && isRemoval ? CMD.INVERT_ON + ` ${nameText} ` + CMD.INVERT_OFF : nameText;
            s += `  ${modifierSizeOn}${modifierText}${modifierSizeOff}\n`;
          }
          s += itemSizeOn;
        }
        if (b.showNotes && item.notes && item.notes.trim()) {
          s += itemSizeOff + `  > Nota: ${item.notes.trim()}\n` + itemSizeOn;
        }
        s += itemBoldOff + itemSizeOff;
        s += "\n";
        return s;
      };

      let printedItems = 0;
      const appendItem = (item: TicketItem) => {
        if (cfg.kitchenItemSeparator && printedItems > 0) d += CMD.LINE;
        d += renderItem(item);
        printedItems += 1;
      };

      if (shouldGroupBySeat) {
        const sortedSeats = Array.from(seatBuckets.keys()).sort((a, b) => (a === "shared" ? -1 : b === "shared" ? 1 : a - b));
        for (const seat of sortedSeats) {
          const items = seatBuckets.get(seat)!;
          d += CMD.BOLD_ON + `--- COMENSAL ${seat === "shared" ? "COMPARTIDO" : seat} ---\n` + CMD.BOLD_OFF;
          for (const it of items) appendItem(it);
        }
      } else {
        for (const it of input.items) appendItem(it);
      }
    }
    else if (b.type === "FOOTER") {
      const footer = cfg.kitchenFooter || cfg.footer;
      if (footer.trim()) {
        d += CMD.ALIGN_CENTER + footer.trim() + "\n";
      }
    }
  }

  // Corte de papel + buzzer
  d += (heavy ? CMD.DBLSTRIKE_OFF : "") + "\n\n\n";
  d += CMD.CUT;
  if ((input as any).buzzer) {
    d += (CMD as any).BUZZER || '';
  }
  return d;
}

// IVA estándar MX (16%), modelo "IVA incluido": el precio que ve el cliente ya
// trae el impuesto, así que el subtotal sin IVA se DESGLOSA del total
// (subtotal = total / 1.16; iva = total − subtotal). Centralizado para que
// recibo y pantalla del TPV usen la misma aritmética.
const IVA_RATE = 0.16;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function ivaBreakdown(total: number, rate = IVA_RATE): { subtotal: number; iva: number } {
  const base = round2(total / (1 + rate));
  return { subtotal: base, iva: round2(total - base) };
}

// ── Logo (raster ESC/POS) ──────────────────────────────────────────────────
//
// El logo son bytes binarios (0x00–0xFF) que NO sobreviven al envío utf8 ni a
// normalizeThermalText. El builder (síncrono y puro) solo deja un MARKER donde
// va el logo; el orquestador async genera el raster, parte el texto en el marker
// e inyecta los bytes como segmentos (ver injectLogo + PrintPayload).
const LOGO_MARKER = "\x1F\x1FLOGO\x1F\x1F";

/** Ancho del cabezal en puntos según el papel (58mm≈384, 80mm≈512). */
function dotWidthFor(paperWidth?: string | null): number {
  return paperWidth === "58mm" ? 384 : 512;
}

/**
 * Empaqueta un bitmap monocromo (1 = punto negro, fila por fila, length
 * width*height) en el comando ESC/POS GS v 0 (raster bit image). El ancho se
 * agrupa en bytes (8 puntos/byte, MSB primero). Función PURA → testeable sin
 * canvas ni impresora.
 */
export function packRaster(mono: Uint8Array | number[], width: number, height: number): Uint8Array {
  const widthBytes = Math.ceil(width / 8);
  const out = new Uint8Array(8 + widthBytes * height);
  out[0] = 0x1d; out[1] = 0x76; out[2] = 0x30; out[3] = 0x00; // GS v 0 m=0
  out[4] = widthBytes & 0xff; out[5] = (widthBytes >> 8) & 0xff; // xL xH (bytes)
  out[6] = height & 0xff;     out[7] = (height >> 8) & 0xff;     // yL yH (dots)
  let p = 8;
  for (let y = 0; y < height; y += 1) {
    for (let bx = 0; bx < widthBytes; bx += 1) {
      let byte = 0;
      for (let bit = 0; bit < 8; bit += 1) {
        const x = bx * 8 + bit;
        if (x < width && mono[y * width + x]) byte |= 1 << (7 - bit);
      }
      out[p] = byte;
      p += 1;
    }
  }
  return out;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous"; // necesario para getImageData sin tainted canvas
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("logo: no se pudo cargar la imagen"));
    img.src = url;
  });
}

/**
 * Descarga el logo, lo escala al ancho del papel, lo umbraliza a 1 bit y lo
 * empaqueta como raster ESC/POS. Browser-only (usa canvas). Devuelve null y
 * NO lanza si algo falla (SSR, CORS/tainted, formato) — el recibo se imprime
 * igual sin logo.
 */
export async function renderLogoEscPos(
  url: string,
  targetWidth: number,
  threshold = 160,
): Promise<Uint8Array | null> {
  if (typeof document === "undefined" || typeof Image === "undefined") return null;
  try {
    const img = await loadImage(url);
    const srcW = img.width || targetWidth;
    const srcH = img.height || targetWidth;
    const w = Math.min(targetWidth, 512);
    const h = Math.max(1, Math.round((srcH / srcW) * w));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const mono = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i += 1) {
      const r = data[i * 4]!, g = data[i * 4 + 1]!, b = data[i * 4 + 2]!, a = data[i * 4 + 3]!;
      // Píxel transparente → blanco; si no, luminancia. Por debajo del umbral = negro.
      const lum = a < 128 ? 255 : 0.299 * r + 0.587 * g + 0.114 * b;
      mono[i] = lum < threshold ? 1 : 0;
    }
    return packRaster(mono, w, h);
  } catch {
    return null;
  }
}

/**
 * Resuelve el marker del logo en el texto del recibo: si hay logo configurado
 * y se pudo rasterizar, parte el texto y devuelve segmentos [pre, bytes, post];
 * si no, simplemente elimina el marker y devuelve el string (impresión normal).
 */
async function injectLogo(text: string, input: ReceiptInput): Promise<PrintPayload> {
  if (!text.includes(LOGO_MARKER)) return text;
  if (!(input.showLogo && input.logoUrl)) return text.split(LOGO_MARKER).join("");
  const logo = await renderLogoEscPos(input.logoUrl, dotWidthFor(input.paperWidth));
  if (!logo) return text.split(LOGO_MARKER).join(""); // fallback: sin logo
  const idx = text.indexOf(LOGO_MARKER);
  return [text.slice(0, idx), logo, text.slice(idx + LOGO_MARKER.length)];
}

export function buildCustomerReceipt(input: ReceiptInput): string {
  const now = new Date().toLocaleString("es-MX", { timeZone: "America/Mexico_City" });
  // Tipografía configurable (admin). lw = ancho real en caracteres según
  // fuente/papel; heavy/light controlan qué tan marcadas van las líneas.
  const lw = lineWidthFor(input.fontFamily, input.paperWidth);
  // Separadores punteados al ancho REAL del papel (estilo Loyverse: la imagen
  // de referencia usa líneas de puntos para dividir cada bloque).
  const sep = ".".repeat(lw) + "\n";
  const heavy = input.lineWeight === "bold";
  const light = input.lineWeight === "light";
  const boldOn = light ? "" : CMD.BOLD_ON;
  const boldOff = light ? "" : CMD.BOLD_OFF;

  // Estado de cobro: una cuenta sin pagar (paid===false) imprime título
  // "CUENTA" y total "Pendiente de cobro"; pagada o sin dato → "RECIBO"/"TOTAL".
  const isPending = input.paid === false;
  // Modo compacto: interlineado apretado + sin renglones en blanco entre
  // secciones/productos + menos avance al cortar. Ahorra papel térmico.
  const compact = input.compactMode === true;

  let d =
    CMD.INIT +
    fontCmd(input.fontFamily) +
    spacingCmd(compact ? "tight" : input.lineSpacing) +
    sizeCmd(input.fontSize) +
    (heavy ? CMD.BOLD_ON + CMD.DBLSTRIKE_ON : "") +
    CMD.ALIGN_CENTER;

  // LOGO — el builder es puro/síncrono, así que solo deja un marker centrado.
  // printCustomerReceipt (async) lo reemplaza por el raster real (o lo elimina
  // si no hay logo / falla la carga). Ver injectLogo + renderLogoEscPos.
  if (input.showLogo && input.logoUrl) {
    d += LOGO_MARKER + "\n";
  }

  // ── 1. ENCABEZADO DE NEGOCIO (del tenant, sin hardcode) ──────────────────
  if (input.businessName) {
    d += CMD.BOLD_ON + CMD.DOUBLE_ON + input.businessName + "\n" + CMD.DOUBLE_OFF + CMD.BOLD_OFF;
  }
  if (input.businessType) d += input.businessType + "\n";
  if (input.showAddress !== false && input.address) d += input.address + "\n";
  if (input.showPhone !== false && input.phone) d += "Tel: " + input.phone + "\n";
  if (input.rfc) d += "RFC: " + input.rfc + "\n";

  // Saludo arriba (estilo Loyverse) + título del documento (CUENTA/RECIBO).
  const greeting = (input.businessFooter && input.businessFooter.trim()) || "Gracias por su preferencia";
  d += (compact ? "" : CMD.LF) + greeting + "\n";
  d += (compact ? "" : CMD.LF) + boldOn + (isPending ? "CUENTA" : "RECIBO") + "\n" + boldOff;

  d += sep + CMD.ALIGN_LEFT;

  // ── 2. META (pedido, fecha, empleado, TPV, lugar, cliente) ───────────────
  if (input.showOrderNumber !== false && input.orderNumber) d += row("Pedido:", "#" + input.orderNumber, lw);
  d += row("Fecha:", now, lw);
  if (input.cashierName) d += row("Empleado:", input.cashierName, lw);
  if (input.terminalName) d += row("TPV:", input.terminalName, lw);
  // Lugar: Mesa N (sin duplicar el label) o, si no hay mesa, Comensales: N.
  if (input.tableNumber) {
    d += row("Lugar:", withLabel("Mesa", String(input.tableNumber)), lw);
  } else if (input.numberOfGuests && input.numberOfGuests > 0) {
    d += row("Comensales:", String(input.numberOfGuests), lw);
  }
  // "Cliente:" solo si es un nombre real: en DINE_IN sin nombre el customerName
  // puede venir como la mesa ("Mesa 9"), y ya se imprimió en "Lugar:" — evitamos
  // la línea redundante "Cliente: Mesa 9".
  {
    const custName = input.customerName ? String(input.customerName).trim() : "";
    const tbl = input.tableNumber ? withLabel("Mesa", String(input.tableNumber)) : "";
    const custIsReal =
      !!custName &&
      custName.toLowerCase() !== tbl.toLowerCase() &&
      custName.toLowerCase() !== String(input.tableNumber ?? "").trim().toLowerCase();
    if (input.showCustomerData !== false && custIsReal) d += row("Cliente:", custName, lw);
  }

  d += sep;

  // ── 2b. BANDA DE TIPO DE ORDEN (Comer aquí / Para llevar / A domicilio) ──
  if (input.orderType) {
    d += (ORDER_TYPE_LABEL[input.orderType] || String(input.orderType)) + "\n";
    d += sep;
  }

  // ── 3. LÍNEAS DE PRODUCTO (cantidad en renglón aparte, estilo Loyverse) ──
  // Opciones por línea (config admin /admin/tickets):
  //   showItemsPrice  → oculta importes (deja solo el TOTAL)
  //   showModifiers   → imprime/oculta los modificadores
  //   showNotes       → imprime las notas del producto (opt-in)
  //   modifierIndent  → sangría de modificadores/notas
  //   showItemSeparator / itemSpacing → separación entre productos (anti-amontonado)
  const showPrices = input.showItemsPrice !== false;
  const showMods   = input.showModifiers  !== false;
  const showNotes  = input.showNotes === true;
  const modIndent  = input.modifierIndent === "none" ? "" : input.modifierIndent === "wide" ? "    " : "  ";
  const itemSep    = input.showItemSeparator ? sep : "";
  // Por defecto deja una línea en blanco entre productos (look Loyverse); el
  // admin puede apretarlo a "tight" para juntarlos.
  const itemGap    = (compact || input.itemSpacing === "tight") ? "" : "\n";
  const lines = input.items || [];
  lines.forEach((item, idx) => {
    // El `price` del item YA incluye los modificadores de pago: el backend los
    // hornea en el precio unitario al crear la orden (order_item.price) y el
    // carrito local hace lo mismo en payload.unitPrice. Por eso NO se re-suma el
    // priceAdd aquí — hacerlo duplicaba el cargo del modificador en la línea
    // impresa: la línea salía inflada (p.ej. Alitas 110 → 115, KFC 115 → 145)
    // mientras el TOTAL —derivado de input.total/order.total— quedaba correcto,
    // dando un ticket cuyas líneas no cuadran con su total.
    // Línea por peso: total = price/kg × kg; renglón 2 muestra "kg x $/kg".
    const wKg = item.weightKg != null ? Number(item.weightKg) : null;
    const kgLabel = wKg != null ? `${wKg.toFixed(3).replace(/\.?0+$/, "")} kg` : null;
    const lineTotal = receiptItemLineTotal(item);
    // Renglón 1: nombre + total de la línea (alineado a la derecha).
    d += formatNameAmountLine(item.name, showPrices ? fmtMoney(lineTotal) : "", lw);
    // Sufijo de unidad en el precio unitario: "/kg" por peso, "/{unit}" si el
    // producto tiene una unidad distinta de pieza (orden/bolsa/…), nada si pz.
    const unitSuffix = kgLabel ? "/kg" : (item.unit && item.unit !== "pz" ? `/${item.unit}` : "");
    // Renglón 2: cantidad/peso × precio unitario (o solo cantidad si se ocultan).
    d += showPrices
      ? "  " + `${kgLabel ?? item.quantity} x ${fmtMoney(item.price)}${unitSuffix}` + "\n"
      : "  " + `x ${kgLabel ?? item.quantity}` + "\n";
    if (showMods) {
      for (const m of item.modifiers || []) {
        // Subline con sangría: "+ Nombre        +monto" alineado a la derecha.
        // Los "Sin X" (quitar) se imprimen como "SIN X" sin "+" ni monto.
        const isFree = m.isKitchenNote || m.priceAdd === 0;
        const isRemoval = /^sin\s/i.test(m.name);
        const right = showPrices && m.priceAdd ? "+" + fmtMoney(m.priceAdd) : "";
        const left = isRemoval ? modIndent + m.name.replace(/^sin\s/i, "SIN ") : (isFree ? modIndent + m.name : modIndent + "+ " + m.name);
        d += row(left, right, lw);
      }
    }
    if (showNotes && item.notes) {
      d += modIndent + "> " + String(item.notes).trim() + "\n";
    }
    // Separación entre productos (nunca tras el último, para no botar papel).
    if (idx < lines.length - 1) d += itemSep || itemGap;
  });

  d += sep;

  // ── 4. TOTALES (IVA incluido: subtotal/iva se desglosan del total) ───────
  // Los renglones de arriba ya suman el importe real de cada producto. Aquí se
  // muestran los ajustes (promo/descuento/envío) para que el cliente pueda seguir
  // la aritmética: productos − promo − descuento + envío = TOTAL.
  if (input.promoDiscount && input.promoDiscount > 0) {
    d += row("Promo:", "-" + fmtMoney(input.promoDiscount), lw);
  }
  if (input.discount && input.discount > 0) {
    d += row("Descuento:", "-" + fmtMoney(input.discount), lw);
  }
  const deliveryFee = Number(input.deliveryFee || 0);
  if (deliveryFee > 0) {
    d += row("Envío:", "+" + fmtMoney(deliveryFee), lw);
  }
  // Base gravable del IVA. Default: envío con IVA incluido (se desglosa del
  // total completo). Si el envío NO causa IVA, se excluye de la base y se
  // reincorpora al subtotal mostrado.
  const deliveryTaxed = input.deliveryFeeTaxed !== false;
  // La propina va dentro del total pero no causa IVA.
  const saleTotal = round2(input.total - Math.max(0, Number(input.tip) || 0));
  const taxableTotal = deliveryTaxed ? saleTotal : round2(saleTotal - deliveryFee);
  const { subtotal: taxBase, iva } = ivaBreakdown(taxableTotal);
  const subSinIva = deliveryTaxed ? taxBase : round2(taxBase + deliveryFee);
  d += boldOn + row("Subtotal:", fmtMoney(subSinIva), lw) + boldOff;
  d += row("IVA (16% incl.):", fmtMoney(iva), lw);
  if (input.tip && input.tip > 0) d += row("Propina:", fmtMoney(input.tip), lw);

  d += sep;
  // Total: "Pendiente de cobro" para cuentas sin pagar; "TOTAL:" para recibos.
  const totalLabel = isPending ? "Pendiente de cobro" : "TOTAL:";
  d += boldOn + CMD.DOUBLE_ON + row(totalLabel, fmtMoney(input.total), lw) + CMD.DOUBLE_OFF + boldOff;
  d += sep;

  // ── 5. PAGO (método traducido) + propina sugerida (informativa) ──────────
  if (input.paymentMethod) {
    d += row("Pago:", paymentLabel(input.paymentMethod), lw);
    // Cobro mixto: desglose por método debajo del "Pago: MIXTO".
    if (Array.isArray(input.paymentBreakdown) && input.paymentBreakdown.length > 0) {
      for (const p of input.paymentBreakdown) {
        d += row(`  ${paymentLabel(p.method)}:`, fmtMoney(Number(p.amount) || 0), lw);
      }
    }
  }
  const tipPcts = input.suggestedTipPercents
    ?? (input.orderType === "DINE_IN" ? [10] : []);
  if (tipPcts.length > 0) {
    d += (compact ? "" : "\n") + CMD.ALIGN_CENTER + "Propina sugerida\n" + CMD.ALIGN_LEFT;
    const { subtotal: baseForTip } = ivaBreakdown(saleTotal);
    for (const pct of tipPcts) {
      d += row(`  ${pct}%`, fmtMoney(round2(baseForTip * (pct / 100))), lw);
    }
  }

  // ── 6. BLOQUE DE FACTURA (QR) ────────────────────────────────────────────
  if (input.showInvoiceQr && input.invoiceUrl) {
    d += sep + CMD.ALIGN_CENTER;
    d += boldOn + "¿Quieres tu factura?\n" + boldOff;
    d += qrCode(input.invoiceUrl) + "\n";
    if (input.invoiceFolio) d += "Folio: " + input.invoiceFolio + "\n";
    d += CMD.ALIGN_LEFT;
  }

  // ── 6b. QR DE LEALTAD (registro del cliente para acumular puntos) ────────
  if (input.showLoyaltyQr && input.loyaltyUrl) {
    d += sep + CMD.ALIGN_CENTER;
    d += boldOn + "Acumula puntos\n" + boldOff;
    d += "Escanea y registrate\n";
    d += qrCode(input.loyaltyUrl) + "\n";
    d += CMD.ALIGN_LEFT;
  }

  // ── 6c. WIFI PARA CLIENTES (red + contraseña al pie del recibo) ──────────
  if (input.showWifi && input.wifiSsid) {
    d += sep + CMD.ALIGN_CENTER;
    d += boldOn + "WiFi" + "\n" + boldOff;
    d += "Red: " + input.wifiSsid + "\n";
    if (input.wifiPassword) d += "Clave: " + input.wifiPassword + "\n";
    d += CMD.ALIGN_LEFT;
  }

  // ── 6d. DATOS PARA TRANSFERENCIA (solo cuenta PENDIENTE de pago) ─────────
  // La cuenta sin pagar imprime banco/titular/CLABE al final para que el
  // cliente pueda transferir desde su app. El recibo ya pagado no los imprime.
  const hasTransferData = !!(
    input.transferBank || input.transferAccountName || input.transferAccountNumber
  );
  if (isPending && input.showTransferData && hasTransferData) {
    d += sep + CMD.ALIGN_CENTER;
    d += boldOn + "PAGA POR TRANSFERENCIA\n" + boldOff;
    if (input.transferBank) d += "Banco: " + input.transferBank + "\n";
    if (input.transferAccountName) d += "Titular: " + input.transferAccountName + "\n";
    if (input.transferAccountNumber) {
      // La CLABE/cuenta va sola y en negrita: es el dato que el cliente copia.
      d += "CLABE / Cuenta:\n";
      d += boldOn + input.transferAccountNumber + "\n" + boldOff;
    }
    d += CMD.ALIGN_LEFT;
  }

  // ── 7. PIE ───────────────────────────────────────────────────────────────
  d += sep;
  d += (heavy ? CMD.DBLSTRIKE_OFF + CMD.BOLD_OFF : "") + (compact ? CMD.LF : CMD.LF + CMD.LF) + CMD.CUT;
  return d;
}

// ── Ticket de CIERRE DE TURNO (corte de caja) ─────────────────────────────
//
// Resumen del turno para la impresora CASHIER: ventas por método, gastos
// línea por línea y arqueo de efectivo con el desfase (sobrante/faltante).
//
// Corte ciego: si `blindClose` y NO `reveal`, el ticket omite el efectivo
// esperado y el desfase — solo imprime lo contado y un aviso de "corte ciego".
// El supervisor revela el arqueo con su PIN (endpoint /shifts/:id/reveal) y
// se reimprime con `reveal: true`.

export interface ShiftCloseExpenseLine {
  description: string;
  amount: number;
  category?: string | null;
}

export interface ShiftCloseCashInLine {
  description: string;
  amount: number;
  category?: string | null;
}

export interface ShiftCloseTransferLine {
  orderNumber?: string | number | null;
  customerName?: string | null;
  amount: number;
  paidAt?: string | null; // ISO
}

export interface ShiftCloseTicketInput {
  shiftId?: string | null;
  businessName?: string | null;
  openedAt?: string | null; // ISO
  closedAt?: string | null; // ISO
  cashierName?: string | null;   // dueño del turno (quien lo abrió)
  closedByName?: string | null;  // quien lo cerró
  openingFloat: number;
  totalCash: number;
  totalCard: number;
  totalTransfer: number;
  totalCourtesy: number;
  totalExpenses: number;
  totalCashIn?: number;          // ingresos de efectivo a caja (cambio/feria)
  totalSales: number;
  ordersCount: number;
  closingFloat: number;          // efectivo contado al cierre
  expectedCash?: number | null;  // esperado; null/undefined → se calcula
  expenses?: ShiftCloseExpenseLine[];
  cashIns?: ShiftCloseCashInLine[];
  /** Transferencias del turno, una por una, para cotejarlas contra el banco. */
  transfers?: ShiftCloseTransferLine[];
  notes?: string | null;
  blindClose?: boolean;
  /** Imprime el arqueo (esperado + desfase) aunque sea ciego. Se activa tras
   *  revelar con PIN de admin. */
  reveal?: boolean;
  /** Banner "*** REIMPRESION ***" para reimpresiones manuales. */
  isReprint?: boolean;
  // Tipografía (config admin) — mismos campos que el recibo.
  fontFamily?: string | null;
  fontSize?: string | null;
  lineSpacing?: string | null;
  lineWeight?: string | null;
  paperWidth?: string | null;
}

export function buildShiftCloseTicket(input: ShiftCloseTicketInput): string {
  const lw = lineWidthFor(input.fontFamily, input.paperWidth);
  const sep = "-".repeat(lw) + "\n";
  const dsep = "=".repeat(lw) + "\n";
  const heavy = input.lineWeight === "bold";
  const light = input.lineWeight === "light";
  const boldOn = light ? "" : CMD.BOLD_ON;
  const boldOff = light ? "" : CMD.BOLD_OFF;

  const fmtDate = (iso?: string | null): string => {
    if (!iso) return "-";
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return "-";
    return dt.toLocaleString("es-MX", {
      timeZone: "America/Mexico_City", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
    });
  };

  let d =
    CMD.INIT +
    fontCmd(input.fontFamily) +
    spacingCmd(input.lineSpacing) +
    (heavy ? CMD.DBLSTRIKE_ON : "") +
    CMD.ALIGN_CENTER;

  if (input.isReprint) {
    d += boldOn + CMD.DOUBLE_ON + "*** REIMPRESION ***\n" + CMD.DOUBLE_OFF + boldOff;
  }
  d += boldOn + CMD.DOUBLE_ON + "CORTE DE TURNO\n" + CMD.DOUBLE_OFF + boldOff;
  if (input.businessName) d += input.businessName + "\n";
  d += dsep + CMD.ALIGN_LEFT;

  // Meta del turno
  if (input.shiftId) d += row("Turno:", "#" + String(input.shiftId).slice(-6), lw);
  d += row("Apertura:", fmtDate(input.openedAt), lw);
  d += row("Cierre:", fmtDate(input.closedAt), lw);
  if (input.cashierName) d += row("Cajero:", input.cashierName, lw);
  if (input.closedByName && input.closedByName !== input.cashierName) {
    d += row("Cerro:", input.closedByName, lw);
  }
  d += sep;

  // Ventas por método de pago
  d += boldOn + "VENTAS POR METODO\n" + boldOff;
  d += row("Efectivo:", fmtMoney(input.totalCash), lw);
  d += row("Tarjeta:", fmtMoney(input.totalCard), lw);
  d += row("Transferencia:", fmtMoney(input.totalTransfer), lw);
  if (input.totalCourtesy > 0) d += row("Cortesia:", fmtMoney(input.totalCourtesy), lw);
  d += sep;
  d += boldOn + CMD.DOUBLE_ON + row("TOTAL:", fmtMoney(input.totalSales), lw) + CMD.DOUBLE_OFF + boldOff;
  d += row("Ordenes:", String(input.ordersCount), lw);
  d += sep;

  // Gastos línea por línea
  const expenses = input.expenses ?? [];
  d += boldOn + "GASTOS DEL TURNO\n" + boldOff;
  if (expenses.length === 0) {
    d += "Sin gastos\n";
  } else {
    for (const e of expenses) {
      const amount = "-" + fmtMoney(Number(e.amount) || 0);
      const desc = String(e.description || "Gasto").slice(0, Math.max(1, lw - amount.length - 3));
      d += row("- " + desc, amount, lw);
    }
  }
  d += sep;
  d += boldOn + row("TOTAL GASTOS:", "-" + fmtMoney(input.totalExpenses), lw) + boldOff;
  d += sep;

  // Ingresos de efectivo (cambio/feria) línea por línea. Solo si hubo.
  const cashIns = input.cashIns ?? [];
  const totalCashIn = Number(input.totalCashIn ?? cashIns.reduce((s, c) => s + (Number(c.amount) || 0), 0));
  if (cashIns.length > 0 || totalCashIn > 0) {
    d += boldOn + "INGRESOS DE EFECTIVO\n" + boldOff;
    if (cashIns.length === 0) {
      d += row("Ingreso de efectivo", "+" + fmtMoney(totalCashIn), lw);
    } else {
      for (const c of cashIns) {
        const amount = "+" + fmtMoney(Number(c.amount) || 0);
        const desc = String(c.description || "Ingreso").slice(0, Math.max(1, lw - amount.length - 3));
        d += row("- " + desc, amount, lw);
      }
    }
    d += sep;
    d += boldOn + row("TOTAL INGRESOS:", "+" + fmtMoney(totalCashIn), lw) + boldOff;
    d += sep;
  }

  // Arqueo de efectivo
  const showArqueo = !input.blindClose || input.reveal === true;
  if (showArqueo) {
    const expected = Number(
      input.expectedCash ?? input.openingFloat + input.totalCash + totalCashIn - input.totalExpenses,
    );
    const variance = (Number(input.closingFloat) || 0) - expected;
    d += boldOn + "ARQUEO DE EFECTIVO\n" + boldOff;
    d += row("Fondo inicial:", fmtMoney(input.openingFloat), lw);
    d += row("+ Ventas efectivo:", fmtMoney(input.totalCash), lw);
    if (totalCashIn > 0) d += row("+ Ingresos efectivo:", fmtMoney(totalCashIn), lw);
    d += row("- Gastos:", "-" + fmtMoney(input.totalExpenses), lw);
    d += boldOn + row("= ESPERADO:", fmtMoney(expected), lw) + boldOff;
    d += row("Contado:", fmtMoney(input.closingFloat), lw);
    d += dsep;
    const label = variance === 0 ? "CAJA CUADRADA" : variance > 0 ? "SOBRANTE" : "FALTANTE";
    d += boldOn + CMD.DOUBLE_ON + row("DESFASE:", fmtMoney(variance), lw) + CMD.DOUBLE_OFF + boldOff;
    d += CMD.ALIGN_CENTER + boldOn + label + "\n" + boldOff + CMD.ALIGN_LEFT;
  } else {
    d += boldOn + "EFECTIVO CONTADO\n" + boldOff;
    d += row("Contado:", fmtMoney(input.closingFloat), lw);
    d += dsep;
    d += CMD.ALIGN_CENTER;
    d += boldOn + CMD.DOUBLE_ON + "** CORTE CIEGO **\n" + CMD.DOUBLE_OFF + boldOff;
    d += "Arqueo pendiente de supervisor\n";
    d += CMD.ALIGN_LEFT;
  }

  // Notas
  if (input.notes && input.notes.trim()) {
    d += sep + boldOn + "NOTAS\n" + boldOff + input.notes.trim() + "\n";
  }

  // Transferencias del turno, al final: folio + hora + monto, una por línea,
  // para cotejarlas una por una contra los movimientos de la app del banco.
  const transfers = input.transfers ?? [];
  if (transfers.length > 0) {
    const fmtTime = (iso?: string | null): string => {
      if (!iso) return "";
      const dt = new Date(iso);
      if (Number.isNaN(dt.getTime())) return "";
      return dt.toLocaleTimeString("es-MX", {
        timeZone: "America/Mexico_City", hour: "2-digit", minute: "2-digit",
      });
    };
    d += sep + boldOn + "TRANSFERENCIAS\n" + boldOff;
    let sumTransfers = 0;
    for (const t of transfers) {
      const amount = Number(t.amount) || 0;
      sumTransfers += amount;
      const folio = t.orderNumber != null && String(t.orderNumber).trim() !== ""
        ? "#" + String(t.orderNumber)
        : "Pedido";
      const time = fmtTime(t.paidAt);
      const money = fmtMoney(amount);
      const left = ("- " + folio + (time ? " " + time : ""))
        .slice(0, Math.max(1, lw - money.length - 1));
      d += row(left, money, lw);
    }
    d += boldOn + row("TOTAL TRANSFER:", fmtMoney(sumTransfers), lw) + boldOff;
  }

  d += (heavy ? CMD.DBLSTRIKE_OFF : "");
  d += CMD.ALIGN_CENTER + CMD.LF;
  d += "Impreso: " + new Date().toLocaleString("es-MX", { timeZone: "America/Mexico_City" }) + "\n";
  d += CMD.LF + CMD.LF + CMD.CUT;
  return d;
}

// ── Orquestadores: enviar a impresoras de la sucursal ────────────────────

function isPhysicalPrinter(p: PrinterRecord): boolean {
  if (p.connectionType === "BLUETOOTH") {
    return !p.isVirtual && Boolean(p.bluetoothAddress?.trim());
  }
  return p.connectionType === "NETWORK" && Boolean(p.ip) && p.ip !== "0.0.0.0";
}

function matchesStations(p: PrinterRecord, stations: PrinterStation[]): boolean {
  // Match por stations[] tiene prioridad cuando está definido (KDS
  // multi-estación); si no, fallback al `type` single.
  if (Array.isArray(p.stations) && p.stations.length > 0) {
    return p.stations.some((s) => stations.includes(s as PrinterStation));
  }
  return stations.includes(p.type as PrinterStation);
}

/**
 * Separa las impresoras que ESTA tablet puede usar de las Bluetooth vinculadas
 * a otra tablet. La lista de impresoras es de la sucursal, pero una BT solo la
 * alcanza el equipo donde está vinculada: las demás no deben mandarle trabajos
 * (ni ganar el reclamo de comandas web por ella). Red/USB siempre son locales.
 */
async function splitByDeviceReach(
  printers: PrinterRecord[],
): Promise<{ local: PrinterRecord[]; elsewhere: PrinterRecord[] }> {
  const bluetooth = printers.filter((p) => p.isActive && p.connectionType === "BLUETOOTH" && isPhysicalPrinter(p));
  if (bluetooth.length === 0) return { local: printers, elsewhere: [] };
  const { isBluetoothPrinterUsableHere } = await import("./printer-bluetooth");
  const unreachable = new Set<PrinterRecord>();
  await Promise.all(
    bluetooth.map(async (p) => {
      if (!(await isBluetoothPrinterUsableHere(p.bluetoothAddress))) unreachable.add(p);
    }),
  );
  return {
    local: printers.filter((p) => !unreachable.has(p)),
    elsewhere: printers.filter((p) => unreachable.has(p)),
  };
}

function hasKitchenGroups(p: PrinterRecord): boolean {
  const ids = (p as unknown as { printerGroupIds?: string[] }).printerGroupIds ?? [];
  return ids.length > 0 || (p.printerGroupRefs?.length ?? 0) > 0;
}

/**
 * ¿Esta tablet puede sacar comandas de cocina? Se consulta ANTES de reclamar
 * una comanda web: si la única impresora de cocina es Bluetooth vinculada a
 * otra tablet, esta no debe reclamarla (la dejaría sin imprimir en ningún lado).
 * Navegador con WebUSB → sí (la comanda sale por la térmica USB local).
 */
export async function canPrintKitchenHere(printers: PrinterRecord[]): Promise<boolean> {
  if (!(await isNativePlatform())) {
    try {
      const usb = await import("./printer-usb");
      if (usb.isWebUsbAvailable()) return true;
    } catch {
      /* sin WebUSB: se evalúan las impresoras de la sucursal */
    }
  }
  const { local } = await splitByDeviceReach(printers);
  return local.some(
    (p) => p.isActive && isPhysicalPrinter(p) && (matchesStations(p, ["KITCHEN", "BAR"]) || hasKitchenGroups(p)),
  );
}

async function sendToPrinter(printer: PrinterRecord, payload: PrintPayload): Promise<void> {
  if (printer.connectionType === "BLUETOOTH") {
    const { sendRawBluetooth } = await import("./printer-bluetooth");
    return sendRawBluetooth(printer.bluetoothAddress, payloadToBytes(payload));
  }
  return sendRawTcp({ ip: printer.ip || "", port: printer.port }, payload);
}

/**
 * Envía un payload a TODAS las impresoras activas de los tipos dados.
 * Las fallas individuales NO abortan el resto — cada impresora es
 * independiente y la cocina puede tener varias estaciones.
 */
async function dispatchToStations(
  printers: PrinterRecord[],
  stations: PrinterStation[],
  payload: PrintPayload
): Promise<{ ok: number; failed: Array<{ name: string; error: string }> }> {
  const wanted = (p: PrinterRecord) => p.isActive && isPhysicalPrinter(p) && matchesStations(p, stations);
  const { local, elsewhere } = await splitByDeviceReach(printers);
  const targets = local.filter(wanted);

  if (targets.length === 0) {
    const remote = elsewhere.filter(wanted);
    return {
      ok: 0,
      failed: [{
        name: "Impresoras",
        error: remote.length > 0
          ? `${remote.map((p) => p.name).join(", ")}: Bluetooth vinculada a otra tablet; desde esta no se puede imprimir`
          : `No hay impresoras ${stations.join("/")} activas configuradas`,
      }],
    };
  }

  let ok = 0;
  const failed: Array<{ name: string; error: string }> = [];
  await Promise.all(
    targets.map(async (p) => {
      try {
        await sendToPrinter(p, payload);
        ok += 1;
      } catch (e) {
        const err = e as { message?: string };
        failed.push({ name: p.name, error: err?.message || "Fallo de impresión" });
      }
    })
  );
  return { ok, failed };
}

// Pulso de apertura de cajón (ESC p m t1 t2). El cajón monedero va conectado
// al puerto RJ11 de la impresora de mostrador, así que el pulso se manda a la
// impresora CASHIER. Mantenemos t1/t2 ≤ 0x7F porque normalizeThermalText()
// descarta cualquier byte > 0x7F (se envía como utf8) — un 0xFA típico se
// borraría y corrompería el comando. Disparamos pin 0 y pin 1 para cubrir
// ambos cableados de cajón comunes (pin 2 / pin 5).
const DRAWER_KICK =
  ESC + "p" + "\x00" + "\x19" + "\x78" + ESC + "p" + "\x01" + "\x19" + "\x78";

/**
 * Abre el cajón monedero enviando el pulso ESC/POS a las impresoras CASHIER
 * activas. No lanza; devuelve el mismo conteo ok/failed que dispatchToStations
 * (failed con el motivo cuando no hay impresora CASHIER con IP configurada).
 */
export async function openCashDrawer(
  printers: PrinterRecord[],
): Promise<{ ok: number; failed: Array<{ name: string; error: string }> }> {
  // Chrome/Edge (WebUSB): el pulso ESC p viaja a la térmica USB del mostrador.
  const usbRes = await tryBrowserUsb(DRAWER_KICK);
  if (usbRes) return usbRes;
  return dispatchToStations(printers, ["CASHIER"], DRAWER_KICK);
}

/**
 * Abre el cajón solo si el cobro mueve efectivo (todo o una parte). Nunca falla
 * ni bloquea: sin impresora de caja, el cobro sigue igual.
 */
export function openDrawerForCash(
  printers: PrinterRecord[],
  method: string,
  payments?: { method: string }[] | null,
): void {
  const isCash = (m: string) => m === "CASH" || m === "CASH_ON_DELIVERY";
  if (!isCash(method) && !payments?.some((p) => isCash(p.method))) return;
  void openCashDrawer(printers).catch(() => {});
}

/** Lo que pagó cada persona, en el orden de los tickets. */
export interface SplitTicketPayments {
  amounts?: number[];
  methods?: string[];
  /** Asientos que pagan. Sin esto se asume 1..N. */
  seats?: number[];
}

/**
 * Imprime comandas en cocina (KITCHEN + BAR).
 *
 * Algoritmo de enrutamiento:
 *   1. Si CUALQUIER item del ticket tiene `printerGroupIds`, agrupamos
 *      items por printer destino (resuelto via PrinterGroupMember) y
 *      mandamos un ticket POR PRINTER con SOLO los items que le tocan.
 *      Multi-grupo: un item con N groups manda a printers de los N
 *      groups, deduplicado.
 *   2. Si NINGÚN item trae printerGroupIds → fallback al comportamiento
 *      legacy (dispatchToStations KITCHEN+BAR), igual que antes para no
 *      romper instalaciones que aún no han configurado groups.
 *
 * No lanza — la impresión no debe romper el flow del POS.
 */
// Explota los combos configurables SOLO en la comanda de cocina: cada parte
// (componente elegido) se vuelve su propia línea, ruteada a la estación de su
// producto y etiquetada con el nombre del combo. Guarda de seguridad: solo se
// explota si TODAS las partes tienen estación resuelta; si alguna no la tiene,
// se deja el combo como una sola línea (comportamiento de hoy) para no perder
// comida en cocina. El recibo del cliente no pasa por aquí.
export function explodeCombosForKitchen(items: TicketItem[]): TicketItem[] {
  const out: TicketItem[] = [];
  for (const it of items) {
    const parts = it.comboParts;
    const explodable =
      Array.isArray(parts) &&
      parts.length > 0 &&
      parts.every((p) => Array.isArray(p.printerGroupIds) && p.printerGroupIds.length > 0);
    if (explodable && parts) {
      for (const part of parts) {
        out.push({
          name: part.name,
          quantity: (it.quantity || 1) * (part.quantity || 1),
          price: 0,
          printerGroupIds: part.printerGroupIds,
          comboOf: it.name,
          notes: it.notes ?? null,
          seatNumber: it.seatNumber ?? null,
          modifiers: null,
        });
      }
    } else {
      out.push(it);
    }
  }
  return out;
}

/**
 * Decide cómo trocear los items de una comanda en tickets según
 * `config.kitchenPrintMode`:
 *   - "per_item": un ticket POR PRODUCTO (una línea por comanda).
 *   - cualquier otro / undefined ("consolidated", legacy): un solo ticket con
 *     todos los items juntos.
 * Siempre devuelve al menos un grupo (vacío incluido) para que el caller no
 * tenga que repetir el guard.
 */
function splitItemsForPrintMode(
  input: KitchenTicketInput,
  items: TicketItem[],
): TicketItem[][] {
  if (input.config?.kitchenPrintMode === "per_item") {
    return items.map((it) => [it]);
  }
  return [items];
}

/**
 * Construye uno o varios payloads de comanda para un conjunto de items,
 * respetando el modo de impresión (consolidado vs por producto). `extra`
 * permite inyectar campos por-ticket (p.ej. `assignmentName` al separar por
 * estación). Para el modo consolidado devuelve exactamente un payload, dejando
 * intacto el comportamiento histórico.
 */
function buildKitchenPayloads(
  input: KitchenTicketInput,
  items: TicketItem[],
  extra: Partial<KitchenTicketInput> = {},
): string[] {
  return splitItemsForPrintMode(input, items).map((group) =>
    buildKitchenTicket({ ...input, ...extra, items: group }),
  );
}

export async function printKitchenTickets(
  printers: PrinterRecord[],
  rawInput: KitchenTicketInput
): Promise<{ ok: number; failed: Array<{ name: string; error: string }> }> {
  // Explota combos por estación antes de rutear (fallback si no hay partes).
  const input: KitchenTicketInput = {
    ...rawInput,
    items: explodeCombosForKitchen(rawInput.items),
  };

  // Chrome/Edge (WebUSB): sin acceso a impresoras de cocina en red desde el
  // navegador, la comanda sale por la única térmica USB local. Es el fallback
  // razonable de un solo dispositivo; el ruteo por Printer Groups
  // (multi-impresora) solo aplica al APK nativo con TCP. En modo "per_item" se
  // mandan N tickets (uno por producto) a esa misma térmica.
  {
    const usbPayloads = buildKitchenPayloads(input, input.items);
    let usbAgg: { ok: number; failed: Array<{ name: string; error: string }> } | null = null;
    for (const payload of usbPayloads) {
      const res = await tryBrowserUsb(payload);
      if (res === null) { usbAgg = null; break; } // no aplica USB → cae a TCP
      usbAgg = usbAgg
        ? { ok: usbAgg.ok + res.ok, failed: [...usbAgg.failed, ...res.failed] }
        : res;
    }
    if (usbAgg) return usbAgg;
  }

  // Ruteo por Printer Groups: solo impresoras que ESTA tablet alcanza (las BT
  // vinculadas a otra tablet quedan fuera). dispatchToStations filtra solo.
  const { local: reachable } = await splitByDeviceReach(printers);

  const itemsWithGroups = input.items.filter(
    (it) => Array.isArray(it.printerGroupIds) && it.printerGroupIds.length > 0,
  );

  // Fallback legacy: ningún item asignado a Printer Groups → mandar
  // todo a KITCHEN+BAR como antes (una comanda, o una por producto en
  // modo "per_item").
  if (itemsWithGroups.length === 0) {
    // Consolidado → un payload (comportamiento histórico idéntico). per_item →
    // uno por producto; cada uno va a todas las KITCHEN/BAR activas.
    const payloads = buildKitchenPayloads(input, input.items);
    let ok = 0;
    const failed: Array<{ name: string; error: string }> = [];
    for (const payload of payloads) {
      const r = await dispatchToStations(printers, ["KITCHEN", "BAR"], payload);
      ok += r.ok;
      failed.push(...r.failed);
    }
    return { ok, failed };
  }

  // Mapa printerId → items[] que debe imprimir.
  if (input.config?.separateByGroup) {
    const jobs = new Map<
      string,
      { printer: PrinterRecord; assignmentName: string; items: TicketItem[] }
    >();

    for (const item of input.items) {
      const groupIds = item.printerGroupIds ?? [];
      for (const printer of reachable) {
        if (
          !printer.isActive ||
          !isPhysicalPrinter(printer)
        ) {
          continue;
        }
        for (const group of printer.printerGroupRefs ?? []) {
          if (!groupIds.includes(group.id)) continue;
          const key = `${printer.id}:${group.id}`;
          const job = jobs.get(key) ?? {
            printer,
            assignmentName: group.name,
            items: [],
          };
          job.items.push(item);
          jobs.set(key, job);
        }
      }
    }

    if (jobs.size > 0) {
      let okTotal = 0;
      const failed: Array<{ name: string; error: string }> = [];
      await Promise.all(
        Array.from(jobs.values()).map(async ({ printer, assignmentName, items }) => {
          const payloads = buildKitchenPayloads(input, items, { assignmentName });
          try {
            for (const payload of payloads) {
              await sendToPrinter(printer, payload);
            }
            okTotal += 1;
          } catch (e) {
            const err = e as { message?: string };
            failed.push({
              name: `${printer.name} - ${assignmentName}`,
              error: err?.message || "Fallo de impresión",
            });
          }
        }),
      );
      return { ok: okTotal, failed };
    }
  }

  const itemsByPrinter = new Map<string, TicketItem[]>();
  for (const item of input.items) {
    const groupIds = item.printerGroupIds ?? [];
    if (groupIds.length === 0) continue; // item sin ruta — se ignora con groups activos.

    // Resolver printers de cada group para este item, deduplicados.
    const seen = new Set<string>();
    for (const printer of reachable) {
      if (!printer.isActive) continue;
      if (!isPhysicalPrinter(printer)) continue;
      // El PrinterRecord debe traer una referencia a sus groups
      // (printerGroups[].printerGroup.id) — si el caller no la
      // proveyó, este printer no participa del enrutamiento por groups.
      const printerGroupIds = (printer as unknown as { printerGroupIds?: string[] }).printerGroupIds ?? [];
      if (printerGroupIds.length === 0) continue;
      if (printerGroupIds.some((gid) => groupIds.includes(gid))) {
        if (seen.has(printer.id)) continue;
        seen.add(printer.id);
        const arr = itemsByPrinter.get(printer.id) ?? [];
        arr.push(item);
        itemsByPrinter.set(printer.id, arr);
      }
    }
  }

  // Si la resolución por groups no encontró targets, revisamos primero si el
  // grupo tenía impresoras asignadas pero están desactivadas: mostramos el
  // motivo real en vez de caer al mensaje confuso "No hay impresoras KITCHEN/BAR".
  if (itemsByPrinter.size === 0) {
    const requestedGroups = new Set(
      input.items.flatMap((it) => it.printerGroupIds ?? []),
    );
    const inactiveMatching = printers.filter((p) => {
      if (p.isActive || !isPhysicalPrinter(p)) return false;
      const gids = (p as unknown as { printerGroupIds?: string[] }).printerGroupIds ?? [];
      return gids.some((gid) => requestedGroups.has(gid));
    });
    if (inactiveMatching.length > 0) {
      const names = inactiveMatching.map((p) => p.name).join(", ");
      return {
        ok: 0,
        failed: [{
          name: names,
          error: `${names}: impresora desactivada — actívala en Impresoras → Dispositivos`,
        }],
      };
    }
    const payload = buildKitchenTicket(input);
    return dispatchToStations(printers, ["KITCHEN", "BAR"], payload);
  }

  // Mandamos un ticket por printer con sus items asignados.
  let okTotal = 0;
  const failed: Array<{ name: string; error: string }> = [];

  await Promise.all(
    Array.from(itemsByPrinter.entries()).map(async ([printerId, items]) => {
      const printer = reachable.find((p) => p.id === printerId);
      if (!printer) return;
      const payloads = buildKitchenPayloads(input, items);
      try {
        for (const payload of payloads) {
          await sendToPrinter(printer, payload);
        }
        okTotal += 1;
      } catch (e) {
        const err = e as { message?: string };
        failed.push({ name: printer.name, error: err?.message || "Fallo de impresión" });
      }
    }),
  );

  return { ok: okTotal, failed };
}

/**
 * Imprime el recibo del cliente en impresoras CASHIER.
 */
export async function printCustomerReceipt(
  printers: PrinterRecord[],
  input: ReceiptInput
): Promise<{ ok: number; failed: Array<{ name: string; error: string }> }> {
  const text = buildCustomerReceipt(input);
  const payload = await injectLogo(text, input);
  const usbRes = await tryBrowserUsb(payload);
  if (usbRes) return usbRes;
  return dispatchToStations(printers, ["CASHIER"], payload);
}

/**
 * Imprime el ticket de cierre de turno (corte de caja) en impresoras CASHIER.
 * No lanza — la impresión no debe romper el flujo de cierre.
 */
export async function printShiftCloseTicket(
  printers: PrinterRecord[],
  input: ShiftCloseTicketInput
): Promise<{ ok: number; failed: Array<{ name: string; error: string }> }> {
  const payload = buildShiftCloseTicket(input);
  const usbRes = await tryBrowserUsb(payload);
  if (usbRes) return usbRes;
  return dispatchToStations(printers, ["CASHIER"], payload);
}

// ── Split por comensal (Fase 3) ─────────────────────────────────────────────

/**
 * Agrupa los items de una orden DINE_IN por seatNumber. Los items
 * `compartidos` (seatNumber null/undefined) se reparten en partes
 * iguales entre todos los comensales, prorrateando precio y cantidad
 * pero **conservando** la línea visible en el ticket de cada uno bajo
 * la etiqueta `(compartido x/N)` para que el cliente entienda por qué
 * paga una fracción.
 *
 * No genera nuevas órdenes en backend — el split aquí es puramente
 * para la impresión de N tickets visuales separados. El cobro real
 * sigue siendo una sola Order/PaymentTransaction (pendiente Fase 4
 * para multi-payment real).
 */
export interface SplitTicket {
  seatNumber: number;
  items: TicketItem[];
  subtotal: number;
}

export function splitItemsBySeat(
  items: TicketItem[],
  numberOfGuests: number,
  seatNumbers?: number[],
): SplitTicket[] {
  if (numberOfGuests < 1) return [];
  const seats: SplitTicket[] = Array.from({ length: numberOfGuests }, (_, i) => ({
    seatNumber: seatNumbers?.[i] ?? i + 1,
    items: [],
    subtotal: 0,
  }));

  // Usar el mismo importe que el recibo normal, incluyendo líneas por peso.
  const lineTotalOf = receiptItemLineTotal;

  // Items asignados a un seat específico.
  for (const it of items) {
    const seat = it.seatNumber;
    const target = seats.find((s) => s.seatNumber === seat);
    if (target) {
      target.items.push(it);
      target.subtotal += lineTotalOf(it);
    }
  }

  // Items compartidos: prorrateo. La cantidad se queda fija (1 línea
  // visual por seat) y el total (con modificadores) se divide entre N. Ej:
  // pizza $300 entre 4 → cada seat ve "1x Pizza (compartido) $75". Se limpian
  // los modificadores del clon porque su precio YA quedó dentro de `price`
  // (perSeat) — si no, el render los volvería a sumar (doble conteo).
  const shared = items.filter((it) => it.seatNumber == null);
  for (const sh of shared) {
    const perSeat = lineTotalOf(sh) / numberOfGuests;
    seats.forEach((s) => {
      s.items.push({
        ...sh,
        name: sh.name + " (compartido)",
        // Prorratear el peso, no la tarifa por kilo.
        price: sh.weightKg != null ? sh.price : perSeat,
        weightKg: sh.weightKg != null ? Number(sh.weightKg) / numberOfGuests : null,
        subtotal: perSeat,
        quantity: 1,
        modifiers: [],
        seatNumber: s.seatNumber,
      });
      s.subtotal += perSeat;
    });
  }

  return seats;
}

/**
 * Imprime N tickets separados (uno por comensal) en impresoras CASHIER.
 * Cada ticket muestra el nombre del seat ("Comensal 2 de 4") y solo
 * los items que le tocan + su parte de los compartidos.
 *
 * El total final puede no cuadrar exactamente con `input.total` por
 * redondeo del prorrateo de compartidos; conservamos la suma exacta
 * de cada seat como su propio total y dejamos un footer con el
 * total general de la orden a modo de referencia.
 */
export async function printSplitReceipts(
  printers: PrinterRecord[],
  input: ReceiptInput,
  numberOfGuests: number,
  split?: SplitTicketPayments,
): Promise<{ ok: number; failed: Array<{ name: string; error: string }>; tickets: number }> {
  if (numberOfGuests < 2) {
    // No hay split — una sola impresión normal.
    const res = await printCustomerReceipt(printers, input);
    return { ...res, tickets: 1 };
  }

  const splits = splitItemsBySeat(input.items, numberOfGuests, split?.seats);

  let okTotal = 0;
  const failedAll: Array<{ name: string; error: string }> = [];
  let printed = 0;

  // Descuentos y propina son de la cuenta completa: a cada comensal le toca su
  // parte proporcional (antes se repetían enteros en cada ticket).
  const splitSum = splits.reduce((acc, s) => acc + s.subtotal, 0);
  const cents2 = (n: number) => Math.round(n * 100) / 100;

  for (const [i, seat] of splits.entries()) {
    const share = splitSum > 0 ? seat.subtotal / splitSum : 1 / Math.max(1, splits.length);
    const discount = cents2((input.discount || 0) * share);
    const promoDiscount = cents2((input.promoDiscount || 0) * share);
    const tax = cents2((input.tax || 0) * share);
    const tip = cents2((input.tip || 0) * share);
    const seatInput: ReceiptInput = {
      ...input,
      items: seat.items,
      subtotal: seat.subtotal,
      // El envío es un cargo de la orden, no del comensal: no se prorratea por
      // asiento. Se anula para no imprimir un renglón "Envío" que descuadre el
      // total por asiento (los pedidos a domicilio no se dividen por comensal).
      deliveryFee: 0,
      discount,
      promoDiscount,
      tax,
      tip,
      total: split?.amounts?.[i] ?? cents2(seat.subtotal - discount - promoDiscount + tax + tip),
      ...(split?.methods?.[i] ? { paymentMethod: split.methods[i], paymentBreakdown: null } : {}),
      // El campo customerName se sobreescribe para distinguir al
      // imprimir; conserva el original como referencia.
      customerName: split?.seats
        ? `Asiento ${seat.seatNumber}`
        : `Comensal ${seat.seatNumber} de ${numberOfGuests}`,
    };
    const res = await printCustomerReceipt(printers, seatInput);
    okTotal += res.ok;
    failedAll.push(...res.failed);
    if (res.ok > 0) printed += 1;
  }

  return { ok: okTotal, failed: failedAll, tickets: printed };
}

/**
 * FASE 12 · SPLIT EQUITATIVO
 *
 * Imprime N recibos en impresoras CASHIER, todos con la misma lista
 * completa de items pero con el total dividido en partes iguales y un
 * encabezado "Parte X de N" para que cada cliente sepa cuál es la suya.
 *
 * Útil cuando los comensales piden dividir la cuenta sin haber asignado
 * asientos individuales a los items (lo que llamarían "vamos a partes
 * iguales sin importar quién pidió qué").
 *
 * El subtotal/discount/tax/tip que muestra cada ticket también se
 * dividen para que la suma cuadre exactamente con el input original.
 * Si la división deja decimales fraccionarios (ej. $100/3 = 33.33...),
 * el redondeo standard de toFixed(2) es el que se imprime — la
 * diferencia residual se acumula en el último ticket para que la suma
 * de los N tickets sea exactamente igual al total de la orden.
 */
export async function printEqualSplitReceipts(
  printers: PrinterRecord[],
  input: ReceiptInput,
  parts: number,
  split?: SplitTicketPayments,
): Promise<{ ok: number; failed: Array<{ name: string; error: string }>; tickets: number }> {
  const safeParts = Math.max(1, Math.floor(parts || 1));

  if (safeParts === 1) {
    const res = await printCustomerReceipt(printers, input);
    return { ...res, tickets: 1 };
  }

  const round2 = (n: number) => Math.round(n * 100) / 100;
  const totalCents = Math.round((input.total || 0) * 100);
  const subtotalCents = Math.round((input.subtotal || 0) * 100);
  const discountCents = Math.round((input.discount || 0) * 100);
  const promoDiscountCents = Math.round((input.promoDiscount || 0) * 100);
  const taxCents = Math.round((input.tax || 0) * 100);
  const tipCents = Math.round((input.tip || 0) * 100);
  const deliveryFeeCents = Math.round((input.deliveryFee || 0) * 100);

  // División entera por partes y guardado del residuo para sumar al
  // último ticket — así la suma de los N tickets coincide exactamente
  // con el total de la orden y el cajero no tiene que conciliar.
  const splitInt = (cents: number, idx: number) => {
    const base = Math.floor(cents / safeParts);
    const remainder = cents - base * safeParts;
    return idx === safeParts - 1 ? base + remainder : base;
  };

  let okTotal = 0;
  const failedAll: Array<{ name: string; error: string }> = [];
  let printed = 0;

  for (let i = 0; i < safeParts; i += 1) {
    const partInput: ReceiptInput = {
      ...input,
      // Mostramos los items completos para que el cliente vea la cuenta
      // total — la columna del precio sigue siendo el unitario real.
      items: input.items,
      subtotal: round2(splitInt(subtotalCents, i) / 100),
      discount: round2(splitInt(discountCents, i) / 100),
      promoDiscount: round2(splitInt(promoDiscountCents, i) / 100),
      tax: round2(splitInt(taxCents, i) / 100),
      tip: round2(splitInt(tipCents, i) / 100),
      deliveryFee: round2(splitInt(deliveryFeeCents, i) / 100),
      total: split?.amounts?.[i] ?? round2(splitInt(totalCents, i) / 100),
      ...(split?.methods?.[i] ? { paymentMethod: split.methods[i], paymentBreakdown: null } : {}),
      customerName: `Parte ${i + 1} de ${safeParts}`,
    };
    const res = await printCustomerReceipt(printers, partInput);
    okTotal += res.ok;
    failedAll.push(...res.failed);
    if (res.ok > 0) printed += 1;
  }

  return { ok: okTotal, failed: failedAll, tickets: printed };
}
