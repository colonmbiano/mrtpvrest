import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import OrderTypeSelector, { type OpenAccount } from "../OrderTypeSelector";
import { loadOrder } from "@/lib/order-repository";

jest.mock("@/components/UserBadge", () => ({ __esModule: true, default: () => null }));
jest.mock("@/lib/haptics", () => ({ hapticMedium: jest.fn() }));
jest.mock("@/lib/api", () => ({ __esModule: true, default: { get: jest.fn(() => Promise.reject(new Error("offline"))) } }));
jest.mock("@/lib/order-repository", () => ({ loadOrder: jest.fn() }));

const account = (over: Partial<OpenAccount>): OpenAccount => ({
  id: "1", orderNumber: "101", customerName: "Ana", rawType: "TAKEOUT", tableName: null, phone: null,
  numberOfGuests: null, itemsCount: 1, total: 100, status: "PAID", createdAt: new Date().toISOString(), ...over,
});
const accounts = [
  account({ id: "1", customerName: "Ana", rawType: "DELIVERY", paymentMethod: "CASH_ON_DELIVERY" }),
  account({ id: "2", orderNumber: "102", customerName: "Luis", rawType: "DELIVERY", paymentMethod: "CARD" }),
  account({ id: "3", orderNumber: "103", customerName: "Rosa", paymentMethod: "CASH", total: 1000 }),
];
const button = (name: string | RegExp) => screen.getByRole("button", { name });

beforeEach(() => {
  (loadOrder as jest.Mock).mockReset().mockResolvedValue({
    items: [{ id: "i1", name: "Hamburguesa", quantity: 2, subtotal: 1000 }], discount: 0, refundedAmount: 0,
  });
});

describe("Inicio: cuentas cobradas", () => {
  it("combina pago y tipo, muestra el total y permite quitar los filtros", async () => {
    const user = userEvent.setup();
    render(<OrderTypeSelector onSelect={jest.fn()} onModeChange={jest.fn()} mode="paid" openAccounts={accounts} />);
    expect(screen.getByText("$1,200.00")).toBeInTheDocument();
    await user.click(button("Filtros"));
    const payment = within(screen.getByRole("group", { name: "Tipo de pago" }));
    const type = within(screen.getByRole("group", { name: "Tipo de pedido" }));

    await user.click(payment.getByRole("button", { name: "Efectivo" }));
    expect(screen.queryByText("Luis")).not.toBeInTheDocument();
    expect(screen.getByText(/^2 cobradas .* efectivo$/)).toBeInTheDocument();

    await user.click(type.getByRole("button", { name: "Domicilio" }));
    expect(screen.getByText("Ana")).toBeInTheDocument();
    expect(screen.queryByText("Rosa")).not.toBeInTheDocument();

    await user.click(payment.getByRole("button", { name: "Transferencia" }));
    await user.click(button("Quitar filtros"));
    for (const name of ["Ana", "Luis", "Rosa"]) expect(screen.getByText(name)).toBeInTheDocument();
  });

  it("no aplica el filtro de pago a las cuentas abiertas al cambiar de pestaña", async () => {
    const user = userEvent.setup();
    const props = { onSelect: jest.fn(), openAccounts: accounts };
    const { rerender } = render(<OrderTypeSelector {...props} mode="paid" />);
    await user.click(button("Filtros"));
    await user.click(within(screen.getByRole("group", { name: "Tipo de pago" })).getByRole("button", { name: "Tarjeta" }));
    expect(screen.queryByText("Ana")).not.toBeInTheDocument();

    rerender(<OrderTypeSelector {...props} mode="open" />);
    expect(screen.queryByRole("group", { name: "Tipo de pago" })).not.toBeInTheDocument();
    for (const name of ["Ana", "Luis", "Rosa"]) expect(screen.getByText(name)).toBeInTheDocument();
  });

  it("reembolsa solo lo que falta por devolver y un doble toque cuenta una vez", async () => {
    (loadOrder as jest.Mock).mockResolvedValue({ items: [], refundedAmount: 400 });
    let finish = () => {};
    const onRefund = jest.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const user = userEvent.setup();
    render(<OrderTypeSelector onSelect={jest.fn()} mode="paid" openAccounts={accounts} paidActions={{ onRefund }} />);
    await user.click(button("Ver cuenta de Rosa"));
    await screen.findByText("Ya reembolsado");
    await user.click(button("Reembolsar"));

    expect(screen.getByLabelText("Cuánto se devuelve")).toHaveValue(600);
    expect(button(/^Reembolsar \$600/)).toBeDisabled();
    await user.type(screen.getByLabelText("Motivo del reembolso"), "cobré de más");
    fireEvent.change(screen.getByLabelText("Cuánto se devuelve"), { target: { value: "700" } });
    expect(screen.getByRole("alert")).toHaveTextContent("$600.00");
    await user.click(button("Todo"));

    const confirm = button(/^Reembolsar \$600/);
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(onRefund).toHaveBeenCalledTimes(1);
    expect(onRefund).toHaveBeenCalledWith(accounts[2], { amount: undefined, reason: "cobré de más" });
    finish();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("corregir el método exige motivo y no ofrece el mismo método", async () => {
    const onCorrectMethod = jest.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<OrderTypeSelector onSelect={jest.fn()} mode="paid" openAccounts={accounts} paidActions={{ onCorrectMethod }} />);
    await user.click(button("Ver cuenta de Rosa"));
    expect(await screen.findByText("Hamburguesa")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reembolsar" })).not.toBeInTheDocument();
    await user.click(button("Corregir método"));
    expect(screen.queryByRole("button", { name: "Efectivo" })).not.toBeInTheDocument();
    expect(button("Tarjeta")).toBeDisabled();
    await user.type(screen.getByLabelText("Motivo de la corrección"), "pagó con tarjeta");
    await user.click(button("Tarjeta"));
    expect(onCorrectMethod).toHaveBeenCalledWith(accounts[2], "CARD", "pagó con tarjeta");
  });
});

describe("Inicio: cuentas abiertas", () => {
  const open = accounts.map((a) => ({ ...a, status: "PREPARING", paymentMethod: null }));

  it("tocar el renglón abre la cuenta; cobrar e imprimir son botones aparte", async () => {
    const user = userEvent.setup();
    const spies = { onOpenAccount: jest.fn(), onChargeAccount: jest.fn(), onReprintAccount: jest.fn() };
    render(<OrderTypeSelector onSelect={jest.fn()} openAccounts={open} {...spies} />);
    await user.click(button("Editar cuenta de Ana"));
    await user.click(button("Cobrar cuenta de Luis"));
    await user.click(button("Imprimir cuenta de Rosa"));
    expect(spies.onOpenAccount.mock.calls).toEqual([["1"]]);
    expect(spies.onChargeAccount.mock.calls).toEqual([["2"]]);
    expect(spies.onReprintAccount.mock.calls).toEqual([["3"]]);
  });

  it("el mesero no ve Cobrar y las cuentas del marketplace dicen por qué no se cobran", () => {
    const market = { ...open[0]!, chargeBlocked: "Pagado en línea", itemsLocked: true };
    const { rerender } = render(<OrderTypeSelector onSelect={jest.fn()} openAccounts={[market, open[1]!]} />);
    expect(screen.getByText("Pagado en línea")).toBeInTheDocument();
    expect(button("Ver cuenta de Ana")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Cobrar/ })).toHaveLength(1);
    rerender(<OrderTypeSelector onSelect={jest.fn()} openAccounts={[market, open[1]!]} hideMoney />);
    expect(screen.queryByRole("button", { name: /^Cobrar/ })).not.toBeInTheDocument();
  });

  it("junta en la primera cuenta marcada, asigna repartidor y reenvía a cocina", async () => {
    const user = userEvent.setup();
    const selection = {
      onMerge: jest.fn().mockResolvedValue(undefined),
      onAssignDriver: jest.fn().mockResolvedValue(undefined),
      onSendToKitchen: jest.fn().mockResolvedValue(undefined),
      drivers: [{ id: "d1", name: "Beto" }],
    };
    render(<OrderTypeSelector onSelect={jest.fn()} openAccounts={open} selection={selection} />);
    await user.click(button("Seleccionar varias cuentas"));
    await user.click(button("Seleccionar cuenta de Rosa"));
    expect(button("Juntar")).toBeDisabled();
    await user.click(button("Seleccionar cuenta de Ana"));
    await user.click(button("Juntar"));
    expect(screen.getByText(/Todo queda en #103 de Rosa/)).toBeInTheDocument();
    await user.click(button("Juntar cuentas"));
    expect(selection.onMerge).toHaveBeenCalledWith(open[2], [open[0]]);

    await user.click(button("Seleccionar varias cuentas"));
    await user.click(button("Seleccionar cuenta de Luis"));
    await user.click(button("Repartidor"));
    await user.click(button("Beto"));
    expect(selection.onAssignDriver).toHaveBeenCalledWith([open[1]], "d1");

    await user.click(button("Seleccionar varias cuentas"));
    await user.click(button("Seleccionar cuenta de Ana"));
    await user.click(button("Reenviar a cocina"));
    expect(selection.onSendToKitchen).toHaveBeenCalledWith([open[0]]);
  });

  it("Escape cierra la ventana abierta sin bloquear la terminal", async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    const onSelect = jest.fn();
    render(<OrderTypeSelector onSelect={onSelect} onClose={onClose} mode="paid" openAccounts={accounts} />);
    await user.click(button("Ver cuenta de Ana"));
    await screen.findByRole("dialog");
    fireEvent.keyDown(window, { key: "1" });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(onClose).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "2" });
    expect(onSelect).toHaveBeenCalledWith("TAKEOUT");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
