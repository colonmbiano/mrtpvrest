/** @jest-environment node */
jest.mock("@capacitor/core", () => {
  const mockPlugin = {
    print: jest.fn().mockResolvedValue(undefined),
    listPaired: jest.fn().mockResolvedValue({ devices: [{ name: "POS-58", address: "AA:BB:CC:DD:EE:FF" }] }),
    openSettings: jest.fn().mockResolvedValue(undefined),
  };
  return {
    mockPlugin,
    Capacitor: { getPlatform: jest.fn().mockReturnValue("android"), isPluginAvailable: jest.fn().mockReturnValue(true) },
    registerPlugin: () => mockPlugin,
  };
});
const { Capacitor, mockPlugin } = jest.requireMock("@capacitor/core");
const { getPlatform, isPluginAvailable } = Capacitor;
const { print, listPaired } = mockPlugin;
import { sendRawBluetooth, listPairedBluetoothPrinters, normalizeBluetoothAddress } from "../printer-bluetooth";

beforeEach(() => { jest.clearAllMocks(); getPlatform.mockReturnValue("android"); isPluginAvailable.mockReturnValue(true); });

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
