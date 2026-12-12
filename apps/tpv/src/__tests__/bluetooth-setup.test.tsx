import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import DevicesTab from "@/components/admin/printing/DevicesTab";
import api from "@/lib/api";
import { discoverPrinters, pairPrinter, listPairedBluetoothPrinters, isAndroidBluetoothAvailable } from "@/lib/printer-bluetooth";
import { printTestTicket } from "@/lib/printer-tcp";

jest.mock("@/lib/api", () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn(), put: jest.fn() } }));
jest.mock("@/lib/printer-bluetooth", () => ({
  isAndroidBluetoothAvailable: jest.fn().mockReturnValue(true),
  discoverPrinters: jest.fn(), pairPrinter: jest.fn(), listPairedBluetoothPrinters: jest.fn(), openBluetoothSettings: jest.fn(), rememberBluetoothPrinter: jest.fn(),
  normalizeBluetoothAddress: (value: string) => {
    if (!value) throw new Error("Selecciona una impresora Bluetooth vinculada en Android.");
    return value;
  },
}));
jest.mock("@/lib/printer-tcp", () => ({ isValidIPv4: () => true, printTestTicket: jest.fn().mockResolvedValue(undefined) }));
jest.mock("@/components/admin/printing/WebUsbPrinterCard", () => ({ __esModule: true, default: () => null }));
jest.mock("sonner", () => ({ toast: { error: jest.fn(), success: jest.fn(), loading: jest.fn(), message: jest.fn() } }));

const address = "AA:BB:CC:DD:EE:FF";
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(api.get).mockResolvedValue({ data: [] });
  jest.mocked(api.post).mockResolvedValue({ data: { id: "bt" } });
  jest.mocked(api.put).mockResolvedValue({ data: { id: "p1", isActive: true } });
  jest.mocked(isAndroidBluetoothAvailable).mockReturnValue(true);
  jest.mocked(listPairedBluetoothPrinters).mockResolvedValue([{ name: "POS-58", address }]);
});

test("Android setup selects a paired printer, saves its address and sends a test ticket", async () => {
  render(<DevicesTab />);
  await waitFor(() => expect(api.get).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: /Nueva Impresora/i }));
  fireEvent.change(screen.getByPlaceholderText("Ej. Comandas Cocina"), { target: { value: "Caja Bluetooth" } });
  fireEvent.change(screen.getByLabelText("Conexión"), { target: { value: "BLUETOOTH" } });
  await waitFor(() => expect(listPairedBluetoothPrinters).toHaveBeenCalled());
  await screen.findByRole("option", { name: /POS-58/ });
  fireEvent.change(screen.getByLabelText("Impresora vinculada"), { target: { value: address } });
  jest.mocked(api.get).mockResolvedValue({ data: [{ id: "bt", name: "Caja Bluetooth", type: "CASHIER", connectionType: "BLUETOOTH", bluetoothAddress: address, ip: null, stations: [] }] });
  fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/printers", expect.objectContaining({
    connectionType: "BLUETOOTH", bluetoothAddress: address, ip: null,
  }), expect.anything()));
  fireEvent.click(await screen.findByRole("button", { name: "Test de Impresión" }));
  await waitFor(() => expect(printTestTicket).toHaveBeenCalledWith(expect.objectContaining({ connectionType: "BLUETOOTH", bluetoothAddress: address }), "CASHIER"));
});

test("permission failures remain visible without saving an unpaired printer", async () => {
  jest.mocked(listPairedBluetoothPrinters).mockRejectedValueOnce(new Error("Permite dispositivos cercanos"));
  render(<DevicesTab />);
  await waitFor(() => expect(api.get).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: /Nueva Impresora/i }));
  fireEvent.change(screen.getByLabelText("Conexión"), { target: { value: "BLUETOOTH" } });
  expect(await screen.findByRole("status")).toHaveTextContent("Permite dispositivos cercanos");
  expect(api.post).not.toHaveBeenCalled();
});

test("discovers, pairs and selects a classic printer", async () => {
  jest.mocked(listPairedBluetoothPrinters).mockResolvedValueOnce([]);
  jest.mocked(discoverPrinters).mockResolvedValue([{ name: "POS", address }]);
  render(<DevicesTab />);
  await waitFor(() => expect(api.get).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: /Nueva Impresora/i }));
  fireEvent.change(screen.getByLabelText("Conexión"), { target: { value: "BLUETOOTH" } });
  await screen.findByText(/Sin equipos vinculados/);
  fireEvent.click(screen.getByText("Buscar cercanas"));
  fireEvent.click(await screen.findByText(/Vincular · POS/));
  expect(pairPrinter).toHaveBeenCalledWith(address);
  await waitFor(() => expect(screen.getByLabelText("Impresora vinculada")).toHaveValue(address));
});

test("shows inactive printers clearly and toggles isActive from the card", async () => {
  jest.mocked(api.get).mockResolvedValue({
    data: [{ id: "p1", name: "Cocina", type: "KITCHEN", connectionType: "NETWORK", ip: "192.168.1.84", port: 9100, stations: [], isActive: false }],
  });
  render(<DevicesTab />);
  expect(await screen.findByText(/Desactivada · no recibe tickets ni comandas/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Activar Cocina" }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith("/api/printers/p1", expect.objectContaining({
    name: "Cocina", type: "KITCHEN", connectionType: "NETWORK", ip: "192.168.1.84", isActive: true,
  }), expect.anything()));
});
