import { paymentSettings } from "../payment-settings";

it("una sucursal que nunca guardó ajustes ofrece todos los métodos", () => {
  for (const extra of [undefined, {}, { paymentMethods: "CASH" }]) {
    expect(paymentSettings(extra)).toMatchObject({ methods: ["CASH", "CARD", "TRANSFER", "COURTESY"], printReceipt: false });
  }
});

it("respeta los métodos elegidos e ignora los desconocidos", () => {
  expect(paymentSettings({ paymentMethods: ["TRANSFER", "CASH", "BITCOIN"], printReceipt: true }))
    .toMatchObject({ methods: ["CASH", "TRANSFER"], printReceipt: true });
});

it("nunca deja la caja sin forma de cobrar", () => {
  for (const paymentMethods of [[], ["COURTESY"], ["BITCOIN"]]) {
    expect(paymentSettings({ paymentMethods }).methods).toHaveLength(4);
  }
});
