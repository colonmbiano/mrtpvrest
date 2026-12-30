const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * Lo que pagó el cliente por una orden, propina incluida.
 *
 * En los cobros del TPV `total` NO trae la propina (va aparte en `tip`); en los
 * pedidos de tienda en línea `total` YA la trae. Se distingue por la aritmética:
 * si productos − descuentos + envío ya da el total, la propina falta y se suma.
 */
export function orderTotalWithTip(order: {
  subtotal?: number | string | null;
  discount?: number | string | null;
  promoDiscount?: number | string | null;
  deliveryFee?: number | string | null;
  tip?: number | string | null;
  total?: number | string | null;
}): number {
  const n = (v: unknown) => Number(v) || 0;
  const total = n(order.total);
  const tip = n(order.tip);
  if (tip <= 0) return total;
  const base = n(order.subtotal) - n(order.discount) - n(order.promoDiscount) + n(order.deliveryFee);
  return Math.abs(total - base) < 0.015 ? cents(total + tip) : total;
}
