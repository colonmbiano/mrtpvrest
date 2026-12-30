import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import api from "@/lib/api";
import OrderTypeSelector from "../OrderTypeSelector";
import { deliveredToday } from "../accounts/useDeliveredUnpaid";

jest.mock("@/components/UserBadge", () => ({ __esModule: true, default: () => null }));
jest.mock("@/lib/haptics", () => ({ hapticMedium: jest.fn() }));
jest.mock("@/lib/api", () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn() } }));
const get = api.get as jest.Mock, put = api.put as jest.Mock;

const now = new Date().toISOString();
const row = (id: string, over = {}) => ({
  id, orderNumber: `80${id}`, customerName: `Cliente ${id}`, total: 100, paymentMethod: "CASH", driverName: "Noé", updatedAt: now, ...over,
});
const OPEN: [] = [];
const show = (props = {}) => render(<OrderTypeSelector onSelect={jest.fn()} onModeChange={jest.fn()} openAccounts={OPEN} {...props} />);
const tab = () => screen.findByRole("button", { name: /^Entregadas/ });
const yes = () => screen.findByRole("button", { name: "Sí, recibido" });

beforeEach(() => { get.mockReset(); put.mockReset().mockResolvedValue({ data: {} }); });

describe("deliveredToday", () => {
  const at = (iso: string) => Date.parse(iso);
  it("deja solo las de hoy y no revive las de meses pasados", () => {
    const rows = [row("1", { updatedAt: "2026-12-29T23:32:00Z" }), row("2", { updatedAt: "2026-06-09T05:34:00Z" })];
    expect(deliveredToday(rows, at("2026-12-30T02:00:00Z")).map((o) => o.id)).toEqual(["1"]);
  });
  it("pasada la medianoche conserva las de la noche y a las 6 am empieza de cero", () => {
    const rows = [row("1", { updatedAt: "2026-12-30T04:00:00Z" })]; // 22:00
    expect(deliveredToday(rows, at("2026-12-30T07:30:00Z"))).toHaveLength(1); // 01:30
    expect(deliveredToday(rows, at("2026-12-30T12:30:00Z"))).toHaveLength(0); // 06:30
  });
  it("tolera respuestas que no son lista", () => expect(deliveredToday({ error: "x" }, Date.now())).toEqual([]));
});

describe("Inicio: entregadas sin cobrar", () => {
  it("suma por repartidor solo el efectivo que trae", async () => {
    get.mockResolvedValue({ data: [row("1"), row("2", { total: 250 }), row("3", { total: 900, paymentMethod: "TRANSFER" })] });
    show();
    await userEvent.click(await tab());
    const noe = within(screen.getByRole("region", { name: "Entregas de Noé" }));
    expect(noe.getByText("$350.00")).toBeInTheDocument();
    expect(noe.getByText("2 entregas en efectivo · 1 por transferencia")).toBeInTheDocument();
  });

  it("no registra nada hasta confirmar", async () => {
    get.mockResolvedValue({ data: [row("1")] });
    show();
    await userEvent.click(await tab());
    await userEvent.click(screen.getByRole("button", { name: "Recibir $100.00 de Cliente 1" }));
    await userEvent.click(await screen.findByRole("button", { name: "Todavía no" }));
    expect(put).not.toHaveBeenCalled();
    expect(screen.getByText("Cliente 1")).toBeInTheDocument();
  });

  it("Recibir todo cobra el efectivo una vez y deja las transferencias", async () => {
    get.mockResolvedValue({ data: [row("1"), row("2"), row("3", { paymentMethod: "TRANSFER" })] });
    show();
    await userEvent.click(await tab());
    await userEvent.click(screen.getByRole("button", { name: "Recibir todo" }));
    await userEvent.click(await yes());
    await waitFor(() => expect(screen.queryByText("Cliente 2")).not.toBeInTheDocument());
    expect(put.mock.calls).toEqual([
      ["/api/orders/1/confirm-cash", { paymentMethod: "CASH" }], ["/api/orders/2/confirm-cash", { paymentMethod: "CASH" }],
    ]);
    expect(screen.getByText("Cliente 3")).toBeInTheDocument();
  });

  it("si el servidor rechaza una, esa se queda en la lista", async () => {
    get.mockResolvedValue({ data: [row("1"), row("2")] });
    put.mockImplementation((url: string) => url.includes("/2/")
      ? Promise.reject({ response: { status: 409, data: { error: "Abre un turno de caja antes de confirmar el cobro." } } })
      : Promise.resolve({ data: {} }));
    show();
    await userEvent.click(await tab());
    get.mockResolvedValue({ data: [row("2")] });
    await userEvent.click(screen.getByRole("button", { name: "Recibir todo" }));
    await userEvent.click(await yes());
    await waitFor(() => expect(screen.queryByText("Cliente 1")).not.toBeInTheDocument());
    expect(screen.getByText("Cliente 2")).toBeInTheDocument();
  });

  it("no aparece para meseros ni para quien no puede recibir dinero de repartidores", async () => {
    get.mockRejectedValue({ response: { status: 403 } });
    const { unmount } = show();
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /^Entregadas/ })).not.toBeInTheDocument();
    unmount(); get.mockClear();
    show({ hideMoney: true });
    await Promise.resolve();
    expect(get).not.toHaveBeenCalled();
  });
});
