import { Capacitor, registerPlugin } from "@capacitor/core";

export interface PairedBluetoothPrinter { name: string; address: string; bleOnly?: boolean }
interface BluetoothPrinterPlugin {
  discover(): Promise<{ devices: PairedBluetoothPrinter[] }>;
  pair(options: { address: string }): Promise<void>;
  listPaired(): Promise<{ devices: PairedBluetoothPrinter[] }>;
  openSettings(): Promise<void>;
  print(options: { address: string; data: string }): Promise<void>;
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

// Only invoked by the user's "Mostrar vinculadas" action; Android may ask
// for Nearby devices permission. Normal print jobs never open a permission dialog.
export async function listPairedBluetoothPrinters(): Promise<PairedBluetoothPrinter[]> {
  requireAndroid();
  return (await plugin.listPaired()).devices;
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
  // The native plugin serializes jobs. Do not automatically retry: the printer
  // may have received part of a ticket when the connection fails.
  await plugin.print({ address: normalized, data: btoa(binary) });
}

export async function discoverPrinters() {
  requireAndroid();
  return (await plugin.discover()).devices;
}

export async function pairPrinter(address: string) {
  requireAndroid();
  await plugin.pair({ address: normalizeBluetoothAddress(address) });
}
