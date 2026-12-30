import { orderTotalWithTip } from "@/lib/order-tip";

describe("orderTotalWithTip", () => {
  it("suma la propina en cobros del TPV, donde el total no la trae", () => {
    expect(orderTotalWithTip({ subtotal: 300, discount: 50, promoDiscount: 0, deliveryFee: 20, total: 270, tip: 27 })).toBe(297);
  });
  it("no la suma dos veces en pedidos en línea, donde el total ya la trae", () => {
    expect(orderTotalWithTip({ subtotal: 300, total: 330, tip: 30 })).toBe(330);
  });
  it("sin propina devuelve el total tal cual", () => {
    expect(orderTotalWithTip({ subtotal: "300", total: "300", tip: null })).toBe(300);
  });
});
