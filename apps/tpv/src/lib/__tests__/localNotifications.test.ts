/** @jest-environment jsdom */
// Los plugins de Capacitor son un Proxy que responde a cualquier propiedad,
// `then` incluida. Si se devuelven tal cual desde una promesa, esta no resuelve.
const schedule = jest.fn().mockResolvedValue(undefined);
const metodos: Record<string, unknown> = {
  checkPermissions: jest.fn().mockResolvedValue({ display: "granted" }),
  createChannel: jest.fn().mockResolvedValue(undefined),
  schedule,
};
const mockPlugin = new Proxy({}, {
  get: (_t, prop) =>
    metodos[String(prop)] ??
    (() => Promise.reject(new Error(`"LocalNotifications.${String(prop)}()" is not implemented on android`))),
});

jest.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
jest.mock("@capacitor/local-notifications", () => ({
  __esModule: true,
  get LocalNotifications() { return mockPlugin; },
}));

import { fireLocalNotification } from "@/lib/localNotifications";

it("dispara la notificación aunque el plugin responda a `then`", async () => {
  await Promise.race([
    fireLocalNotification("Pago confirmado", "Pedido 12"),
    new Promise((_, no) => setTimeout(() => no(new Error("se quedó colgada")), 1500)),
  ]);
  expect(schedule).toHaveBeenCalledTimes(1);
  expect(schedule.mock.calls[0][0].notifications[0]).toMatchObject({ title: "Pago confirmado", channelId: "pagos" });
});
