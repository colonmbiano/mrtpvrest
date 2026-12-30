// Reglas del carrito: precio por cantidad, unión de líneas iguales y descuento.
// Sin dependencias a propósito: se prueba con `node --test` y la usan la venta,
// el cobro, las cotizaciones y la cola sin conexión.

export interface PriceTier { minQty: number; price: number }
export interface Discount { type: "amount" | "percent"; value: number }

export interface CartLine {
  key: string;
  /** Id del producto (o del SKU en catálogos planos). */
  id: string;
  skuId?: string | null;
  sku: string;
  name: string;
  price: number;
  priceTiers?: PriceTier[];
  listPrices?: Record<string, number>;
  color?: string;
  size?: string;
  /** SIEMPRE en unidad base (pza, kg, m…). String mientras el cajero teclea. */
  qty: number | string;
  unit?: string;
  unitsPerPackage?: number | null;
  byPackage?: boolean;
  tone?: string;
  imageUrl?: string | null;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const qtyOf = (l: Pick<CartLine, "qty">) => Number(l.qty) || 0;

/**
 * Precio unitario de un SKU para una cantidad y una lista de precios.
 *
 * La LISTA fija el precio base de ese cliente (sin precio en la lista, el de
 * catálogo); el ESCALÓN por cantidad compite y gana el más barato.
 *
 * ESPEJO EXACTO de `priceFor` en apps/backend/src/routes/retail.routes.js, que
 * es la autoridad: si divergen, el servidor rechaza la venta porque los pagos no
 * cuadran con su total.
 */
export function unitPriceFor(
  catalogPrice: number,
  tiers: PriceTier[] | undefined,
  quantity: number,
  listPrices?: Record<string, number>,
  priceListId?: string | null,
): number {
  const base = priceListId && listPrices?.[priceListId] !== undefined ? listPrices[priceListId] : catalogPrice;
  const applicable = (tiers || []).filter((t) => quantity >= t.minQty);
  if (!applicable.length) return base;
  return Math.min(base, applicable[applicable.length - 1].price);
}

export const linePrice = (l: CartLine, priceListId?: string | null) =>
  unitPriceFor(l.price, l.priceTiers, qtyOf(l), l.listPrices, priceListId);
export const lineTotal = (l: CartLine, priceListId?: string | null) => linePrice(l, priceListId) * qtyOf(l);
export const cartTotal = (cart: CartLine[], priceListId?: string | null) =>
  cart.reduce((s, l) => s + lineTotal(l, priceListId), 0);

const DECIMAL_UNITS = new Set(["MTS", "KG", "LTS", "M3"]);
/** Artículos del carrito: 1.335 kg de clavo es UN artículo, no 1.335. */
export const itemCount = (cart: CartLine[]) =>
  cart.reduce((n, l) => n + (l.unit && DECIMAL_UNITS.has(l.unit) ? 1 : qtyOf(l)), 0);

/** Qué hace que dos líneas sean "el mismo artículo". */
const identity = (l: CartLine) => l.skuId || [l.id, l.color, l.size].join("::");

/**
 * Agrega una línea. Si el artículo ya está, SUMA a la cantidad en vez de abrir
 * otra línea: 25 piezas escaneadas una por una tienen que alcanzar el mismo
 * precio de mayoreo que 25 tecleadas de golpe.
 */
export function addLine(cart: CartLine[], line: CartLine): CartLine[] {
  const at = cart.findIndex((l) => identity(l) === identity(line));
  if (at < 0) return [...cart, line];
  const cur = cart[at];
  // Capturando por caja, cada escaneo es una caja más.
  const step = cur.byPackage && !line.byPackage && qtyOf(line) === 1 ? cur.unitsPerPackage || 1 : qtyOf(line);
  const next = [...cart];
  next[at] = { ...cur, qty: round3(qtyOf(cur) + step) };
  return next;
}

/** Une líneas repetidas de carritos guardados o cotizaciones de versiones anteriores. */
export function normalizeCart(cart: CartLine[]): CartLine[] {
  return cart.reduce<CartLine[]>((out, l) => {
    const at = out.findIndex((x) => identity(x) === identity(l));
    if (at < 0) return [...out, l];
    const next = [...out];
    next[at] = { ...out[at], qty: round3(qtyOf(out[at]) + qtyOf(l)) };
    return next;
  }, []);
}

/** Importe en pesos de un descuento, nunca mayor que lo que se vende. */
export function discountAmount(d: Discount | null | undefined, subtotal: number): number {
  if (!d || !(d.value > 0)) return 0;
  const raw = d.type === "percent" ? subtotal * (Math.min(d.value, 100) / 100) : d.value;
  return round2(Math.min(raw, round2(subtotal)));
}

/** IVA contenido en un importe que ya lo incluye. */
export const ivaIncluded = (total: number, rate: number) => round2(total - total / (1 + rate / 100));

export interface Totals { subtotal: number; discount: number; deliveryFee: number; total: number; iva: number }
export function cartTotals(
  cart: CartLine[],
  opts: { priceListId?: string | null; discount?: Discount | null; deliveryFee?: number; ivaRate?: number } = {},
): Totals {
  const subtotal = round2(cartTotal(cart, opts.priceListId));
  const discount = discountAmount(opts.discount, subtotal);
  const deliveryFee = round2(Math.max(0, Number(opts.deliveryFee) || 0));
  const total = round2(subtotal - discount + deliveryFee);
  return { subtotal, discount, deliveryFee, total, iva: ivaIncluded(total, opts.ivaRate ?? 16) };
}

/** Billetes con los que un cliente realmente paga ese total. */
export function cashSuggestions(remaining: number): number[] {
  const exact = round2(remaining);
  if (exact <= 0) return [];
  const out = new Set<number>([exact]);
  for (const step of [50, 100, 500]) out.add(Math.ceil(exact / step) * step);
  for (const bill of [20, 50, 100, 200, 500, 1000]) if (bill > exact) out.add(bill);
  return [...out].sort((a, b) => a - b).slice(0, 4);
}
