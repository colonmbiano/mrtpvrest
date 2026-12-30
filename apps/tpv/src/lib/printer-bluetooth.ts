import { Capacitor, registerPlugin } from "@capacitor/core";

export interface PairedBluetoothPrinter { name: string; address: string; bleOnly?: boolean }
interface BluetoothPrinterPlugin {
  discover(): Promise<{ devices: PairedBluetoothPrinter[] }>;
  pair(options: { address: string }): Promise<void>;
  listPaired(): Promise<{ devices: PairedBluetoothPrinter[] }>;
  openSettings(): Promise<void>;
  print(options: { address: string; data: string }): Promise<void>;
  // Método base de todo plugin Capacitor: consulta permisos SIN abrir diálogo.
  checkPermissions(): Promise<Record<string, string>>;
}
const plugin = registerPlugin<BluetoothPrinterPlugin>("BluetoothPrinter");

export function isAndroidBluetoothAvailable(): boolean {
  return Capacitor.getPlatform() === "android" && Capacitor.isPluginAvailable("BluetoothPrinter");
}

function requireAndroid(): void {
  if (!isAndroidBluetoothAvailable()) {
    throw new Error("Bluetooth necesita la app Android del TPV actualizada. No está disponible en el navegador.");
  }
}

export function normalizeBluetoothAddress(address: string | null | undefined): string {
  const normalized = (address || "").trim().toUpperCase();
  if (!/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(normalized)) {
    throw new Error("Selecciona una impresora Bluetooth vinculada en Android.");
  }
  return normalized;
}

// ── ¿Esta tablet puede imprimir a esa impresora? ──────────────────────────
//
// La impresora BT se configura para toda la sucursal, pero la vinculación
// vive en UNA tablet. Las demás (otra caja, meseros, navegador, APK viejo)
// no deben mandarle trabajos ni ganar el reclamo de comandas web por ella.
// Es "de esta tablet" si aquí se configuró/imprimió con éxito (localStorage)
// o si Android la tiene vinculada. Lo primero mantiene visibles los errores
// reales de la tablet dueña (Bluetooth apagado, permiso revocado).

const OWNED_KEY = "mb-bt-printers";
const BONDED_TTL_MS = 60_000;
let bondedCache: { at: number; addresses: Set<string> | null } | null = null;

function readOwned(): Set<string> {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(OWNED_KEY) : null;
    const list: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list.filter((a): a is string => typeof a === "string") : []);
  } catch {
    return new Set();
  }
}

/** Marca la impresora como usada por esta tablet (al guardar, vincular o imprimir con éxito). */
export function rememberBluetoothPrinter(address: string | null | undefined): void {
  try {
    const normalized = normalizeBluetoothAddress(address);
    const owned = readOwned();
    if (owned.has(normalized) || typeof localStorage === "undefined") return;
    owned.add(normalized);
    localStorage.setItem(OWNED_KEY, JSON.stringify([...owned]));
  } catch {
    /* dirección inválida o storage lleno: solo se pierde el atajo */
  }
}

function androidMajorVersion(): number {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
  const match = /Android (\d+)/.exec(ua);
  return match ? Number(match[1]) : 0;
}

// Vinculadas en Android sin abrir NUNCA el diálogo de permisos: en Android 12+
// listPaired pediría "Dispositivos cercanos" si falta, así que primero se
// consulta checkPermissions. Sin permiso tampoco podría imprimir → vacío.
// null = no se pudo saber (Bluetooth apagado o error nativo).
async function bondedAddressesSilently(): Promise<Set<string> | null> {
  if (bondedCache && Date.now() - bondedCache.at < BONDED_TTL_MS) return bondedCache.addresses;
  let addresses: Set<string> | null;
  try {
    if (androidMajorVersion() >= 12) {
      const perms = await plugin.checkPermissions();
      if (perms?.connect !== "granted") {
        bondedCache = { at: Date.now(), addresses: new Set() };
        return bondedCache.addresses;
      }
    }
    const { devices } = await plugin.listPaired();
    addresses = new Set(devices.filter((d) => !d.bleOnly).map((d) => d.address.toUpperCase()));
  } catch {
    addresses = null;
  }
  bondedCache = { at: Date.now(), addresses };
  return addresses;
}

function updateBondedCache(devices: PairedBluetoothPrinter[]): void {
  bondedCache = {
    at: Date.now(),
    addresses: new Set(devices.filter((d) => !d.bleOnly).map((d) => d.address.toUpperCase())),
  };
}

/** Solo para tests: olvida la caché de vinculadas. */
export function resetBluetoothUsabilityCache(): void {
  bondedCache = null;
}

/**
 * true si ESTA tablet debe imprimir a esa impresora BT. Nunca lanza ni abre
 * diálogos: es seguro llamarlo en cada impresión.
 */
export async function isBluetoothPrinterUsableHere(address: string | null | undefined): Promise<boolean> {
  if (!isAndroidBluetoothAvailable()) return false;
  let normalized: string;
  try {
    normalized = normalizeBluetoothAddress(address);
  } catch {
    return false;
  }
  if (readOwned().has(normalized)) return true;
  const bonded = await bondedAddressesSilently();
  return Boolean(bonded?.has(normalized));
}

// Only invoked by the user's "Mostrar vinculadas" action; Android may ask
// for Nearby devices permission. Normal print jobs never open a permission dialog.
export async function listPairedBluetoothPrinters(): Promise<PairedBluetoothPrinter[]> {
  requireAndroid();
  const { devices } = await plugin.listPaired();
  updateBondedCache(devices);
  return devices;
}

export async function openBluetoothSettings(): Promise<void> {
  requireAndroid();
  await plugin.openSettings();
}

export async function sendRawBluetooth(address: string | null | undefined, bytes: Uint8Array): Promise<void> {
  requireAndroid();
  const normalized = normalizeBluetoothAddress(address);
  if (!bytes.length || bytes.length > 1024 * 1024) throw new Error("El ticket Bluetooth está vacío o es demasiado grande.");
  // Base64 preserves all ESC/POS and raster bytes across the native bridge.
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  const data = btoa(binary);
  // The native plugin serializes jobs on THIS tablet. Retry ONLY when the
  // connection failed before any byte was sent (another tablet holding the
  // printer at that moment): a failure mid-write is never retried, because the
  // printer may have received part of the ticket.
  const startedAt = Date.now();
  for (let attempt = 0; ; attempt += 1) {
    try {
      await plugin.print({ address: normalized, data });
      break;
    } catch (error) {
      const delay = CONNECT_RETRY_DELAYS_MS[attempt];
      const withinBudget = Date.now() - startedAt < CONNECT_RETRY_BUDGET_MS;
      if (delay === undefined || !withinBudget || !isConnectFailure(error)) throw error;
      // Jitter: two tablets that collided must not retry in lockstep.
      await new Promise((resolve) => setTimeout(resolve, delay + Math.floor(Math.random() * 600)));
    }
  }
  rememberBluetoothPrinter(normalized);
}

// Esperas entre intentos de conexión (3 intentos en total). Con el
// presupuesto se evita encadenar timeouts largos si la impresora está apagada.
const CONNECT_RETRY_DELAYS_MS = [1200, 2500];
const CONNECT_RETRY_BUDGET_MS = 20_000;

function isConnectFailure(error: unknown): boolean {
  const err = error as { code?: string; message?: string } | null;
  if (err?.code === "BLUETOOTH_CONNECT_FAILED") return true;
  // APK 0.2.524 usa un solo código para todo; ahí el único fallo seguro de
  // reintentar es el de conexión, que se reconoce por su mensaje.
  return err?.code === "BLUETOOTH_PRINT_FAILED" && /^No se pudo conectar/.test(err?.message || "");
}

export async function discoverPrinters() {
  requireAndroid();
  return (await plugin.discover()).devices;
}

export async function pairPrinter(address: string) {
  requireAndroid();
  const normalized = normalizeBluetoothAddress(address);
  await plugin.pair({ address: normalized });
  bondedCache = null;
  rememberBluetoothPrinter(normalized);
}
