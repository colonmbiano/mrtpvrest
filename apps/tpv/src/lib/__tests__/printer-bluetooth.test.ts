/** @jest-environment node */
jest.mock("@capacitor/core", () => {
  const mockPlugin = {
    print: jest.fn().mockResolvedValue(undefined),
    listPaired: jest.fn().mockResolvedValue({ devices: [{ name: "POS-58", address: "AA:BB:CC:DD:EE:FF" }] }),
    openSettings: jest.fn().mockResolvedValue(undefined),
    checkPermissions: jest.fn().mockResolvedValue({ connect: "granted" }),
  };
  return {
    mockPlugin,
    Capacitor: { getPlatform: jest.fn().mockReturnValue("android"), isPluginAvailable: jest.fn().mockReturnValue(true) },
    registerPlugin: () => mockPlugin,
  };
});
const { Capacitor, mockPlugin } = jest.requireMock("@capacitor/core");
const { getPlatform, isPluginAvailable } = Capacitor;
const { print, listPaired, checkPermissions } = mockPlugin;
import {
  sendRawBluetooth, listPairedBluetoothPrinters, normalizeBluetoothAddress,
  isBluetoothPrinterUsableHere, rememberBluetoothPrinter, resetBluetoothUsabilityCache,
} from "../printer-bluetooth";

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Pick<Storage, "getItem" | "setItem" | "removeItem"> }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v); },
  removeItem: (k: string) => { store.delete(k); },
};

beforeEach(() => {
  jest.clearAllMocks();
  store.clear();
  resetBluetoothUsabilityCache();
  getPlatform.mockReturnValue("android");
  isPluginAvailable.mockReturnValue(true);
  checkPermissions.mockResolvedValue({ connect: "granted" });
});

test("preserves all binary ESC/POS bytes across the native bridge", async () => {
  const bytes = new Uint8Array([0x1b, 0x40, 0x00, 0x80, 0xff]);
  await sendRawBluetooth(" aa:bb:cc:dd:ee:ff ", bytes);
  const args = print.mock.calls[0][0];
  expect(args.address).toBe("AA:BB:CC:DD:EE:FF");
  expect([...Buffer.from(args.data, "base64")]).toEqual([...bytes]);
});

test("allows selecting paired printers only through an explicit action", async () => {
  await sendRawBluetooth("AA:BB:CC:DD:EE:FF", new Uint8Array([1]));
  expect(listPaired).not.toHaveBeenCalled();
  await expect(listPairedBluetoothPrinters()).resolves.toEqual([{ name: "POS-58", address: "AA:BB:CC:DD:EE:FF" }]);
});

test.each([null, "", "192.168.1.1", "AA:BB:CC:DD:EE:GG"])("rejects invalid address %s", value => {
  expect(() => normalizeBluetoothAddress(value)).toThrow(/vinculada/);
});

test("browser and older APKs fail with an actionable message", async () => {
  getPlatform.mockReturnValue("web");
  await expect(listPairedBluetoothPrinters()).rejects.toThrow(/app Android/);
  getPlatform.mockReturnValue("android"); isPluginAvailable.mockReturnValue(false);
  await expect(sendRawBluetooth("AA:BB:CC:DD:EE:FF", new Uint8Array([1]))).rejects.toThrow(/actualizada/);
  expect(print).not.toHaveBeenCalled();
});

test("does not retry or request permission when a print job fails", async () => {
  print.mockRejectedValueOnce(new Error("Permiso denegado"));
  await expect(sendRawBluetooth("AA:BB:CC:DD:EE:FF", new Uint8Array([1]))).rejects.toThrow("Permiso denegado");
  expect(print).toHaveBeenCalledTimes(1);
  expect(listPaired).not.toHaveBeenCalled();
});

test("rejects empty and oversized tickets before calling native code", async () => {
  for (const bytes of [new Uint8Array(), new Uint8Array(1024 * 1024 + 1)]) {
    await expect(sendRawBluetooth("AA:BB:CC:DD:EE:FF", bytes)).rejects.toThrow(/vacío/);
  }
  expect(print).not.toHaveBeenCalled();
});

describe("isBluetoothPrinterUsableHere", () => {
  const other = "11:22:33:44:55:66";
  const setUA = (ua: string) => Object.defineProperty(globalThis, "navigator", { value: { userAgent: ua }, configurable: true });
  afterEach(() => setUA(""));

  test("true for printers paired in Android, false for those paired elsewhere", async () => {
    await expect(isBluetoothPrinterUsableHere("aa:bb:cc:dd:ee:ff")).resolves.toBe(true);
    await expect(isBluetoothPrinterUsableHere(other)).resolves.toBe(false);
    expect(listPaired).toHaveBeenCalledTimes(1); // cached between print jobs
  });

  test("never opens the permission dialog on Android 12+ without Nearby devices", async () => {
    setUA("Mozilla/5.0 (Linux; Android 13; Tab)");
    checkPermissions.mockResolvedValue({ connect: "prompt" });
    await expect(isBluetoothPrinterUsableHere("AA:BB:CC:DD:EE:FF")).resolves.toBe(false);
    expect(listPaired).not.toHaveBeenCalled();
  });

  test("printers configured or printed on this tablet stay usable even if Android cannot list them", async () => {
    listPaired.mockRejectedValue(new Error("Enciende Bluetooth"));
    rememberBluetoothPrinter(other.toLowerCase());
    await expect(isBluetoothPrinterUsableHere(other)).resolves.toBe(true);
    listPaired.mockResolvedValue({ devices: [{ name: "POS-58", address: "AA:BB:CC:DD:EE:FF" }] });
  });

  test("a successful print marks the printer as owned by this tablet", async () => {
    listPaired.mockResolvedValue({ devices: [] });
    await sendRawBluetooth(other, new Uint8Array([1]));
    await expect(isBluetoothPrinterUsableHere(other)).resolves.toBe(true);
    listPaired.mockResolvedValue({ devices: [{ name: "POS-58", address: "AA:BB:CC:DD:EE:FF" }] });
  });

  test("browser and older APKs never reach Bluetooth printers", async () => {
    getPlatform.mockReturnValue("web");
    await expect(isBluetoothPrinterUsableHere("AA:BB:CC:DD:EE:FF")).resolves.toBe(false);
  });
});

describe("retries when another tablet holds the printer", () => {
  const busy = (code: string, message = "No se pudo conectar. Confirma que la impresora esté encendida, vinculada y libre en otro equipo.") =>
    Object.assign(new Error(message), { code });
  const run = async (promise: Promise<void>) => {
    const settled = promise.then(() => "ok", (e: Error) => e);
    await jest.advanceTimersByTimeAsync(10_000);
    return settled;
  };
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => { jest.useRealTimers(); print.mockReset().mockResolvedValue(undefined); });

  test("retries a connect failure and prints on the next attempt", async () => {
    print.mockRejectedValueOnce(busy("BLUETOOTH_CONNECT_FAILED"));
    await expect(run(sendRawBluetooth("AA:BB:CC:DD:EE:FF", new Uint8Array([1])))).resolves.toBe("ok");
    expect(print).toHaveBeenCalledTimes(2);
  });

  test("recognizes connect failures from APK 0.2.524 by their message", async () => {
    print.mockRejectedValueOnce(busy("BLUETOOTH_PRINT_FAILED"));
    await expect(run(sendRawBluetooth("AA:BB:CC:DD:EE:FF", new Uint8Array([1])))).resolves.toBe("ok");
    expect(print).toHaveBeenCalledTimes(2);
  });

  test("gives up after three connect attempts", async () => {
    print.mockRejectedValue(busy("BLUETOOTH_CONNECT_FAILED"));
    const result = await run(sendRawBluetooth("AA:BB:CC:DD:EE:FF", new Uint8Array([1])));
    expect(result).toBeInstanceOf(Error);
    expect(print).toHaveBeenCalledTimes(3);
  });

  test.each([
    ["interrupted mid-write", busy("BLUETOOTH_PRINT_FAILED", "La impresión se interrumpió. Revisa si salió el ticket antes de volver a imprimir.")],
    ["Bluetooth unavailable", busy("BLUETOOTH_UNAVAILABLE", "Enciende Bluetooth en los ajustes de Android.")],
    ["queue full", busy("QUEUE_FULL", "Hay demasiados tickets pendientes.")],
  ])("never retries when %s", async (_label, error) => {
    print.mockRejectedValueOnce(error);
    const result = await run(sendRawBluetooth("AA:BB:CC:DD:EE:FF", new Uint8Array([1])));
    expect(result).toBe(error);
    expect(print).toHaveBeenCalledTimes(1);
  });
});
