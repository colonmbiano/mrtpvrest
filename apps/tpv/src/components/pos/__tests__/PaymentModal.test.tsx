import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import PaymentModal, { transferAccountFrom, type PaymentCharge } from "../PaymentModal";
import { paymentSettings } from "@/lib/payment-settings";
import { setPendingOverride, consumePendingOverride } from "@/lib/overrideTokens";

jest.mock("@/lib/api", () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn(), put: jest.fn() } }));
// El teclado del PIN tiene sus propias reglas; aquí importa QUÉ pasa al autorizar.
jest.mock("@/components/ManagerOverrideModal", () => ({
  __esModule: true,
  default: ({ isOpen, permission, onSuccess, onClose }: any) =>
    isOpen ? <button onClick={() => { onClose(); onSuccess(); }}>PIN para {permission}</button> : null,
}));
import api from "@/lib/api";
const mockApi = api as jest.Mocked<typeof api>;

const base = {
  onClose: jest.fn(), orderNumber: "42", total: 1045,
  items: [{ name: "Hamburguesa", quantity: 1, subtotal: 1045 }],
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const press = async (name: string | RegExp) => { await act(async () => { click(name); }); };
const group = (name: string) => within(screen.getByRole("group", { name }));

const setup = (props: Record<string, unknown> = {}) => {
  const onConfirm = jest.fn().mockResolvedValue({});
  const onFinish = jest.fn();
  const ui = (isOpen: boolean, more = {}) =>
    <PaymentModal isOpen={isOpen} onConfirm={onConfirm} onFinish={onFinish} {...base} {...props} {...more} />;
  const view = render(ui(true));
  const sent = (n = 0): PaymentCharge => onConfirm.mock.calls[n][0];
  return { onConfirm, onFinish, sent, show: (isOpen: boolean, more = {}) => view.rerender(ui(isOpen, more)) };
};

beforeEach(() => { jest.clearAllMocks(); consumePendingOverride(); });

describe("efectivo", () => {
  it("no deja cobrar con menos efectivo que el total y el botón dice cuánto falta", async () => {
    const { onConfirm } = setup();
    expect(button("Cobrar $1,045.00")).toBeEnabled(); // abre en pago exacto
    click("5");
    const pay = button("Faltan $1,040.00");
    expect(pay).toBeDisabled();
    fireEvent.click(pay);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("la propina sube lo que se debe cubrir", async () => {
    const { sent } = setup({ total: 99.99, items: [{ name: "X", quantity: 1, subtotal: 99.99 }] });
    click("10%");
    for (const k of ["9", "9", ".", "9", "9"]) click(k);
    expect(button("Faltan $10.00")).toBeDisabled();
    click("Exacto");
    await press("Cobrar $109.99");
    expect(sent()).toMatchObject({ method: "CASH", tip: { percent: 10, amount: 10 }, printReceipt: false });
  });

  it("muestra el cambio aunque el padre ya haya limpiado la venta", async () => {
    const { onFinish, show } = setup();
    click("$1,200");
    await press("Cobrar $1,045.00");
    show(true, { total: 0, items: [], orderNumber: null });
    expect(screen.getByText("Cambio a dar")).toBeInTheDocument();
    expect(screen.getByText("$155.00")).toBeInTheDocument();
    expect(screen.getByText(/Orden 42/)).toBeInTheDocument();
    expect(onFinish).not.toHaveBeenCalled();
    click("Listo");
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("si el servidor aplicó una promoción, el cambio sale del total real", async () => {
    const { onConfirm } = setup();
    onConfirm.mockResolvedValue({ total: 945 });
    click("$1,100");
    await press("Cobrar $1,045.00");
    expect(screen.getByText("$155.00")).toBeInTheDocument();
  });

  it("si el cobro falla se queda en la pantalla para reintentar", async () => {
    const { onConfirm, onFinish } = setup();
    onConfirm.mockRejectedValueOnce(new Error("red"));
    await press("Cobrar $1,045.00");
    expect(screen.queryByText("Cambio a dar")).toBeNull();
    expect(onFinish).not.toHaveBeenCalled();
    expect(button("Cobrar $1,045.00")).toBeEnabled();
  });

  it("dos toques seguidos cobran una sola vez", async () => {
    const { onConfirm } = setup();
    await act(async () => { const b = button("Cobrar $1,045.00"); fireEvent.click(b); fireEvent.click(b); });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

it("tarjeta cierra sin pantalla de cambio", async () => {
  const { onFinish, sent } = setup();
  click("Tarjeta");
  await press("Cobrar $1,045.00");
  expect(sent().method).toBe("CARD");
  expect(onFinish).toHaveBeenCalledTimes(1);
});

it("desglosa el envío para que la cuenta sume", () => {
  setup({ total: 1080, orderType: "DELIVERY", driver: "assigned" });
  expect(screen.getByText("Envío").nextSibling).toHaveTextContent("$35.00");
  expect(screen.queryByText("Descuento", { selector: "dt" })).toBeNull();
});

describe("mixto", () => {
  it("no cobra hasta que los montos cuadran", async () => {
    const { sent } = setup();
    click("Mixto");
    for (const k of ["5", "0", "0"]) click(k);
    expect(button("Faltan $545.00")).toBeDisabled();
    click(/^Tarjeta \$0/);
    click("Poner aquí el resto");
    await press("Cobrar $1,045.00");
    expect(sent()).toMatchObject({ method: "MIXED", payments: [{ method: "CASH", amount: 500 }, { method: "CARD", amount: 545 }] });
  });

  it("todo en un solo método se manda como cobro normal", async () => {
    const { sent } = setup();
    click("Mixto");
    click("Poner aquí el resto");
    await press("Cobrar $1,045.00");
    expect(sent().method).toBe("CASH");
    expect(sent().payments).toBeUndefined();
  });
});

describe("dividir", () => {
  it("cada persona paga con su método y la suma da el total exacto", async () => {
    const { sent } = setup({ onPrintReceipt: jest.fn() });
    click("Dividir");
    click("Agregar persona");
    expect(button("Falta que paguen 3 personas")).toBeDisabled();
    fireEvent.click(group("Cómo paga Persona 1").getByText("Efectivo"));
    fireEvent.click(group("Cómo paga Persona 2").getByText("Tarjeta"));
    expect(button("Falta que pague 1 persona")).toBeDisabled();
    fireEvent.click(group("Cómo paga Persona 3").getByText("Tarjeta"));
    await press("Cobrar $1,045.00");
    expect(sent()).toMatchObject({
      method: "MIXED",
      printReceipt: true, // cada quien se lleva el suyo
      payments: [{ method: "CASH", amount: 348.33 }, { method: "CARD", amount: 696.67 }],
      split: { kind: "EQUAL", amounts: [348.33, 348.33, 348.34], methods: ["CASH", "CARD", "CARD"] },
    });
  });

  it("dice el cambio de quien paga en efectivo", () => {
    setup();
    click("Dividir");
    fireEvent.click(group("Cómo paga Persona 1").getByText("Efectivo"));
    click("$600");
    expect(screen.getByText("Cambio $77.50")).toBeInTheDocument();
  });

  it("por asiento reparte lo compartido, el descuento y la propina", async () => {
    const { sent } = setup({
      total: 270,
      items: [
        { name: "A", quantity: 1, subtotal: 100, seatNumber: 1 },
        { name: "B", quantity: 1, subtotal: 150, seatNumber: 3 },
        { name: "Papas", quantity: 1, subtotal: 50, seatNumber: null },
      ],
    });
    click("Dividir");
    click("Por asiento");
    fireEvent.click(group("Cómo paga Asiento 1").getByText("Efectivo"));
    fireEvent.click(group("Cómo paga Asiento 3").getByText("Efectivo"));
    await press("Cobrar $270.00");
    // (100+25)/300 y (150+25)/300 de $270
    expect(sent()).toMatchObject({ method: "CASH", split: { kind: "BY_SEAT", seats: [1, 3], amounts: [112.5, 157.5] } });
  });
});

describe("empleado", () => {
  it("carga la lista y permite elegir", async () => {
    mockApi.get.mockResolvedValue({ data: [{ id: "e1", name: "Ana", role: "WAITER" }, { id: "e2", name: "Baja", isActive: false }] } as any);
    const { sent } = setup({ employeeAccountEnabled: true });
    click("10%");
    click("Más");
    expect(button("Elige una opción")).toBeDisabled();
    click("Empleado");
    fireEvent.click(await screen.findByRole("button", { name: "Ana" }));
    expect(screen.queryByText("Baja")).toBeNull();
    await press("Cargar a Ana");
    expect(sent()).toMatchObject({ method: "EMPLOYEE_ACCOUNT", account: { employeeId: "e1", discountPct: null } });
    expect(sent().tip).toBeUndefined();
    expect(mockApi.get).toHaveBeenCalledTimes(1);
  });

  it("si falla la red lo dice y deja reintentar", async () => {
    mockApi.get.mockRejectedValueOnce(new Error("red")).mockResolvedValue({ data: [{ id: "e1", name: "Ana" }] } as any);
    setup({ employeeAccountEnabled: true });
    click("Más"); click("Empleado");
    fireEvent.click(await screen.findByRole("button", { name: "Reintentar" }));
    expect(await screen.findByRole("button", { name: "Ana" })).toBeInTheDocument();
  });
});

describe("cortesía", () => {
  it("sin permiso pide PIN antes de cobrar y manda la autorización de ese cobro", async () => {
    const { onConfirm, sent } = setup({ requiresDiscountOverride: true });
    click("10%"); // elegida antes de cambiar a cortesía: no aplica
    click("Cortesía");
    await press("Registrar cortesía");
    expect(onConfirm).not.toHaveBeenCalled();
    setPendingOverride("apply_discount", "token-pin");
    await press("PIN para apply_discount");
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(sent()).toMatchObject({ method: "COURTESY", overrideToken: "token-pin" });
    expect(sent().tip).toBeUndefined();
    expect(consumePendingOverride()).toBeNull(); // no queda suelta para otra acción
  });

  it("con permiso propio cobra directo", async () => {
    const { sent } = setup();
    click("Cortesía");
    await press("Registrar cortesía");
    expect(sent().method).toBe("COURTESY");
    expect(sent().overrideToken).toBeUndefined();
  });
});

it("cada cobro empieza en Efectivo, sin propina ni ticket", () => {
  const { show } = setup({ onPrintReceipt: jest.fn() });
  click("15%"); click("Sin ticket"); click("Cortesía");
  show(false); show(true);
  expect(button("Efectivo")).toHaveAttribute("aria-pressed", "true");
  expect(button("Sin ticket")).toHaveAttribute("aria-pressed", "false");
  expect(button("Cobrar $1,045.00")).toBeEnabled();
});

describe("domicilio", () => {
  const people = { data: [{ id: "d1", name: "Beto" }, { id: "d2", name: "Chuy", isAvailable: false }] } as any;

  it("en venta directa exige repartidor y no se reparte", async () => {
    mockApi.get.mockResolvedValue(people);
    const { sent } = setup({ orderType: "DELIVERY" });
    expect(button("Elige repartidor")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Mixto" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Chuy (ocupado)" }));
    await press("Cobrar $1,045.00");
    expect(sent().driverId).toBe("d2");
  });

  it("en una cuenta abierta se puede cobrar sin elegirlo", async () => {
    mockApi.get.mockResolvedValue(people);
    const { sent } = setup({ orderType: "DELIVERY", driver: "optional" });
    await screen.findByRole("button", { name: "Beto" });
    await press("Cobrar $1,045.00");
    expect(sent().driverId).toBeNull();
  });

  it("si ya tiene repartidor no pregunta", async () => {
    setup({ orderType: "DELIVERY", driver: "assigned" });
    expect(screen.queryByText("Repartidor")).toBeNull();
    await waitFor(() => expect(mockApi.get).not.toHaveBeenCalled());
  });
});

describe("transferencia", () => {
  it("pide verificar el depósito y no muestra códigos que no cobran", () => {
    setup();
    click("Transfer");
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText(/ya aparezcan en la cuenta/)).toBeInTheDocument();
  });

  it("muestra la cuenta del negocio solo si está configurada y activa", () => {
    const cfg = { showTransferData: true, transferBank: "BANCO", transferAccountName: "Negocio", transferAccountNumber: " 000000000000000000 " };
    expect(transferAccountFrom({ ...cfg, showTransferData: false })).toBeNull();
    expect(transferAccountFrom({ ...cfg, transferAccountNumber: "" })).toBeNull();
    expect(transferAccountFrom(null)).toBeNull();
    setup({ transferAccount: transferAccountFrom(cfg) });
    click("Transfer");
    expect(screen.getByText("000000000000000000")).toBeInTheDocument();
    expect(screen.getByText("BANCO · Negocio")).toBeInTheDocument();
  });

  it("un pago confirmado por Mercado Pago cierra la cuenta", async () => {
    mockApi.post.mockResolvedValue({ data: { paid: true } } as any);
    const { onFinish, onConfirm } = setup({ orderId: "o1" });
    click("Transfer");
    await press("Ver si ya pagó");
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe("ajustes de la sucursal", () => {
  const settings = (more: Record<string, unknown>) => paymentSettings(more);

  it("esconde los métodos apagados, también al dividir", () => {
    setup({ settings: settings({ paymentMethods: ["CASH", "CARD"] }) });
    expect(button("Efectivo")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Transfer" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cortesía" })).toBeNull();
  });

  it("sin efectivo abre en el primer método disponible", async () => {
    const { sent } = setup({ settings: settings({ paymentMethods: ["CARD"] }) });
    await press("Cobrar $1,045.00");
    expect(sent()).toMatchObject({ method: "CARD" });
  });

  it("imprimir al cobrar deja el ticket elegido de entrada", async () => {
    const { sent } = setup({ settings: settings({ printReceipt: true }) });
    await press("Cobrar $1,045.00");
    expect(sent()).toMatchObject({ printReceipt: true });
  });
});
