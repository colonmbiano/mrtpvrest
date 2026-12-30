// Reglas de los productos capturados sin internet. Sin efectos ni dependencias a
// propósito: se prueba con `node --test`.
//
// Productos y ventas forman UNA fila por hora: se da de alta, se vende, se cambia
// el precio, se vuelve a vender. Respetar ese orden es lo que hace que cada venta
// llegue al servidor con el precio con el que se cobró.

import type { BackendProduct, BackendSku, PendingProduct, ProductInput } from "./retail";

export interface ProductOp {
  /** Cambia con cada edición: si se edita mientras se envía, no se pierde. */
  key: string;
  /** Id definitivo: la caja lo asigna y el servidor lo respeta. */
  skuId: string;
  kind: "new" | "edit";
  input: ProductInput;
  /** Cómo estaba al editarlo: solo se escribe lo que cambió. */
  base: PendingProduct | null;
  /** Lugar en la fila. */
  at: number;
  /** Cuándo se contó la existencia. */
  countedAt: number;
  photoId?: string | null;
  /** El producto ya está en el servidor; solo falta subir la foto. */
  photoOnly?: boolean;
  restaurantId?: string | null;
  locationId?: string | null;
  author?: string;
  attempts: number;
  lastError?: string;
  /** El servidor no lo aceptó: lo resuelve un encargado. */
  rejected?: boolean;
  /** De quién es el código repetido. */
  existing?: PendingProduct | null;
}

/** Lo que hace falta saber de una venta guardada. */
export interface QueuedSale {
  createdAt: number;
  rejected?: boolean;
  force?: boolean;
  payload: { lines: { skuId: string; quantity: number }[] };
}

export interface CatalogRows { products: BackendProduct[]; pending: PendingProduct[] }

type Fields = Omit<ProductInput, "qty">;
const FIELDS = ["name", "category", "brand", "barcode", "imageUrl", "price", "unitOfMeasure"] as const;
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const isLocal = (url: string | null | undefined) => Boolean(url?.startsWith("blob:"));
const has = (s: QueuedSale, skuId: string) => s.payload.lines.some((l) => l.skuId === skuId);

/** Los campos que edita la caja, tal como estaban. Una foto local no cuenta. */
export function fieldsOf(p: PendingProduct): Fields {
  return { name: p.name, category: p.category, brand: p.brand, barcode: p.barcode, imageUrl: isLocal(p.imageUrl) ? null : p.imageUrl, price: p.price, unitOfMeasure: p.unitOfMeasure };
}

function changes(op: ProductOp): Partial<Fields> {
  const before = op.base && fieldsOf(op.base);
  const out: Partial<Record<(typeof FIELDS)[number], unknown>> = {};
  for (const k of FIELDS) if (!before || (op.input[k] ?? null) !== (before[k] ?? null)) out[k] = op.input[k];
  return out as Partial<Fields>;
}

const BLANK: Omit<PendingProduct, "skuId" | "productId"> = {
  name: "", category: null, brand: null, imageUrl: null, sku: "", barcode: null, size: null, color: null,
  material: null, style: null, unitOfMeasure: "PZA", price: 0, qty: 0, isActive: true,
};

/** El producto como lo capturó la caja. */
export function itemOf(op: ProductOp, photoUrl: (id: string) => string | null = () => null): PendingProduct {
  const { qty, ...f } = op.input;
  return {
    ...BLANK, skuId: op.skuId, productId: op.skuId, ...op.base, ...f, isActive: true,
    qty: qty ?? op.base?.qty ?? 0,
    imageUrl: (op.photoId && photoUrl(op.photoId)) || f.imageUrl,
  };
}

const itemFromRow = (p: BackendProduct, s: BackendSku): PendingProduct => ({
  skuId: s.id, productId: p.id, name: p.name, category: p.category || null, brand: p.brand || null, imageUrl: s.imageUrl || p.imageUrl || null,
  sku: s.sku, barcode: s.barcode || null, size: s.size || null, color: s.color || null, material: s.material || null, style: s.style || null,
  unitOfMeasure: s.unitOfMeasure || "PZA", price: Number(s.price), qty: Number(s.stockBalances?.[0]?.qty ?? 0), isActive: true,
});

/** Edita una copia del catálogo: solo se copian las filas que cambian. */
function editor(rows: CatalogRows) {
  const products = [...rows.products];
  const pending = [...rows.pending];
  const at = new Map<string, number>();
  products.forEach((p, i) => p.skus.forEach((s) => at.set(s.id, i)));
  const change = (skuId: string, sku: (s: BackendSku) => BackendSku, product: Partial<BackendProduct> = {}) => {
    const i = at.get(skuId);
    if (i === undefined) return false;
    products[i] = { ...products[i], ...product, skus: products[i].skus.map((s) => (s.id === skuId ? sku(s) : s)) };
    return true;
  };
  const stock = (s: BackendSku, qty: number) => [{ ...s.stockBalances?.[0], qty }];
  /** `seed`: de dónde sale si el catálogo no lo tiene. `f`: lo que cambia. */
  const put = (seed: PendingProduct, f: Partial<Fields>, qty: number | undefined, unsynced?: BackendSku["unsynced"]) => {
    const { name, category, brand, imageUrl, barcode, price, unitOfMeasure } = f;
    const defined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
    const onProduct = defined({ name, category, brand, imageUrl });
    const onSku = defined({ barcode, price, unitOfMeasure, ...(imageUrl !== undefined ? { imageUrl: null } : {}) });
    const done = change(seed.skuId, (s) => ({ ...s, ...onSku, ...(qty === undefined ? {} : { stockBalances: stock(s, qty) }), unsynced }), onProduct);
    if (done) return;
    const w = pending.findIndex((p) => p.skuId === seed.skuId);
    const item: PendingProduct = { ...seed, ...(w >= 0 ? pending[w] : {}), ...defined(f), ...(qty === undefined ? {} : { qty }) };
    if (!(item.price > 0)) { if (w >= 0) pending[w] = item; else pending.push(item); return; }
    if (w >= 0) pending.splice(w, 1);
    const sku: BackendSku = {
      id: item.skuId, sku: item.sku, barcode: item.barcode, size: item.size, color: item.color, material: item.material, style: item.style,
      price: item.price, unitOfMeasure: item.unitOfMeasure, priceTiers: [], priceListItems: [], stockBalances: [{ qty: item.qty, minQty: 0 }], unsynced,
    };
    const i = products.findIndex((p) => p.id === item.productId);
    if (i >= 0) products[i] = { ...products[i], skus: [...products[i].skus, sku] };
    else products.push({ id: item.productId, name: item.name, category: item.category, brand: item.brand, imageUrl: item.imageUrl, skus: [sku] });
    at.set(item.skuId, i >= 0 ? i : products.length - 1);
  };
  const sell = (skuId: string, n: number) => change(skuId, (s) => ({ ...s, stockBalances: stock(s, round3(Number(s.stockBalances?.[0]?.qty ?? 0) - n)) }));
  return { rows: { products, pending }, put, sell };
}

/** El catálogo del servidor más lo que esta caja hizo y él todavía no sabe. */
export function applyTimeline(rows: CatalogRows, ops: ProductOp[], sales: QueuedSale[], photoUrl: (id: string) => string | null = () => null): CatalogRows {
  if (!ops.length && !sales.length) return rows;
  const e = editor(rows);
  for (const { op, sale } of timeline(ops, sales)) {
    if (sale) { for (const l of sale.payload.lines) e.sell(l.skuId, l.quantity); continue; }
    const url = op.photoId ? photoUrl(op.photoId) : null;
    if (op.photoOnly) { if (url) e.put(itemOf(op, photoUrl), { imageUrl: url }, undefined); continue; }
    e.put(itemOf(op, photoUrl), { ...changes(op), ...(url ? { imageUrl: url } : {}) }, op.input.qty, op.rejected ? "review" : "wait");
  }
  return e.rows;
}

/** Un producto que el servidor acaba de confirmar entra a la copia local. */
export function absorbItem(rows: CatalogRows, item: PendingProduct): CatalogRows {
  const e = editor(rows);
  e.put(item, fieldsOf(item), item.qty);
  return e.rows;
}

type Step<S extends QueuedSale> = { op: ProductOp; sale?: undefined } | { op?: undefined; sale: S };
/** Todo lo pendiente en el orden en que pasó. A la misma hora, primero el producto. */
export function timeline<S extends QueuedSale>(ops: ProductOp[], sales: S[]): Step<S>[] {
  const steps: Step<S>[] = [...ops.map((op) => ({ op })), ...sales.map((sale) => ({ sale }))];
  const when = (s: Step<S>) => (s.op ? s.op.at : s.sale.createdAt);
  return steps.sort((a, b) => when(a) - when(b) || (a.op ? 0 : 1) - (b.op ? 0 : 1));
}

/**
 * Agrega una captura a la fila. Si el producto ya tenía una que no se ha usado (o
 * que el servidor rechazó) se corrige esa misma; si ya se vendió con ella, va
 * aparte y después, para que esas ventas conserven su precio.
 */
export function addOp(ops: ProductOp[], op: ProductOp, sales: QueuedSale[]): ProductOp[] {
  // La captura nueva ya trae la foto vigente: la que faltaba por subir sobra.
  const rest = ops.filter((o) => !(o.photoOnly && o.skuId === op.skuId));
  const mine = rest.filter((o) => o.skuId === op.skuId);
  const last = mine.find((o) => o.rejected) || mine[mine.length - 1];
  const since = last ? sales.filter((s) => s.createdAt >= last.at && has(s, op.skuId)) : [];
  if (!last || (since.length && !last.rejected)) return [...rest, op];
  // Contar ahora = lo que hay más lo que ya salió desde aquella captura.
  const sold = since.reduce((n, s) => n + s.payload.lines.reduce((m, l) => (l.skuId === op.skuId ? m + l.quantity : m), 0), 0);
  const counted = op.input.qty !== undefined;
  const merged: ProductOp = {
    ...op, kind: last.kind, base: last.base, at: last.at,
    countedAt: counted && !since.length ? op.countedAt : last.countedAt,
    input: { ...op.input, qty: counted ? round3(Number(op.input.qty) + sold) : last.input.qty },
  };
  return rest.map((o) => (o === last ? merged : o));
}

/**
 * El código ya era de otro producto y resultaron ser el mismo. Las ventas pasan al
 * que ya existía. "mine" le pone lo que capturó la caja; "theirs" lo deja como
 * estaba y registra las ventas como se cobraron.
 */
export function mergeInto<S extends QueuedSale>(ops: ProductOp[], sales: S[], op: ProductOp, keep: "mine" | "theirs", key: string): { ops: ProductOp[]; sales: S[] } {
  const to = op.existing!.skuId;
  const was = fieldsOf(op.existing!);
  // Lo que la caja dejó vacío no borra lo que el otro ya tenía.
  const input: ProductInput = { ...op.input, category: op.input.category ?? was.category, brand: op.input.brand ?? was.brand, barcode: op.input.barcode ?? was.barcode, imageUrl: op.input.imageUrl ?? was.imageUrl };
  const move = (o: ProductOp): ProductOp => ({
    ...o, skuId: to, kind: "edit",
    ...(o.key === op.key ? { key, input, base: op.existing!, rejected: false, existing: null, lastError: undefined, attempts: 0 } : {}),
  });
  return {
    ops: keep === "mine" ? ops.map((o) => (o.skuId === op.skuId ? move(o) : o)) : ops.filter((o) => o.skuId !== op.skuId),
    sales: sales.map((s) => (has(s, op.skuId)
      ? { ...s, ...(keep === "theirs" ? { force: true } : {}), payload: { ...s.payload, lines: s.payload.lines.map((l) => (l.skuId === op.skuId ? { ...l, skuId: to } : l)) } }
      : s)),
  };
}

export const salesOf = <S extends QueuedSale>(sales: S[], skuId: string): S[] => sales.filter((s) => has(s, skuId));

/** ¿De quién es este código? También busca por SKU, igual que el escáner. */
export function ownerOf(rows: CatalogRows, code: string, exceptSkuId?: string): PendingProduct | null {
  const c = code.trim().toLowerCase();
  if (!c) return null;
  const same = (s: { sku: string; barcode?: string | null }) => s.barcode?.toLowerCase() === c || s.sku.toLowerCase() === c;
  for (const p of rows.products) for (const s of p.skus) if (s.id !== exceptSkuId && same(s)) return itemFromRow(p, s);
  return rows.pending.find((p) => p.skuId !== exceptSkuId && same(p)) || null;
}
