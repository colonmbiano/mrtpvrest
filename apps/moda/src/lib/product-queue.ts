// Productos capturados en esta caja que el servidor todavía no tiene.

import { addOp, mergeInto, type ProductOp } from "./offline-products";
import { loadOutbox, replaceOutbox } from "./outbox";
import { dropPhoto } from "./photo-store";
import { getTenant } from "./tenant";

const KEY = "moda-pos-products";
const ALIAS = "moda-pos-sku-alias";

function readJson<T>(key: string, empty: T): T {
  if (typeof localStorage === "undefined") return empty;
  try {
    return (JSON.parse(localStorage.getItem(key) || "null") as T) ?? empty;
  } catch {
    return empty;
  }
}
function writeJson(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export const loadOps = (): ProductOp[] => { const l = readJson<ProductOp[]>(KEY, []); return Array.isArray(l) ? l : []; };

/** Guarda la fila y borra las fotos que ya nadie usa. */
function save(next: ProductOp[]): boolean {
  const before = loadOps();
  if (!writeJson(KEY, next)) return false;
  const used = new Set(next.map((o) => o.photoId));
  for (const o of before) if (o.photoId && !used.has(o.photoId)) void dropPhoto(o.photoId);
  return true;
}

/** ¿Se capturó en la sucursal a la que está ligada la caja ahora? */
export function opIsHere(o: ProductOp): boolean {
  const t = getTenant();
  return o.restaurantId === t.restaurantId && o.locationId === t.locationId;
}
export const opsHere = (): ProductOp[] => loadOps().filter(opIsHere);

/** ¿Alguno de estos productos todavía no llega al servidor? */
export const isWaiting = (skuIds: string[]): boolean => opsHere().some((o) => !o.photoOnly && skuIds.includes(o.skuId));

/** UUID también donde `randomUUID` no existe (WebView viejo). */
export function uuid(): string {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join("-");
}

/** false = el equipo no tiene espacio: quien llama NO debe darlo por guardado. */
export function keepProduct(op: Pick<ProductOp, "skuId" | "kind" | "input" | "base" | "photoId" | "author">): boolean {
  const { restaurantId, locationId } = getTenant();
  const now = Date.now();
  return save(addOp(loadOps(), { ...op, key: uuid(), at: now, countedAt: now, restaurantId, locationId, attempts: 0 }, loadOutbox()));
}

export function patchOp(key: string, change: Partial<ProductOp>): void {
  save(loadOps().map((o) => (o.key === key ? { ...o, ...change } : o)));
}
export const dropOp = (key: string): void => { save(loadOps().filter((o) => o.key !== key)); };

/** Al entrar otra persona, lo que se rechazó por permisos se vuelve a intentar. */
export function retryForbiddenOps(): void {
  save(loadOps().map((o) => (o.rejected && !o.existing && o.lastError === FORBIDDEN ? { ...o, rejected: false } : o)));
}
export const FORBIDDEN = "Este usuario no puede dar de alta productos";

// ── Cambios de id ────────────────────────────────────────────────────────────
// Una venta en curso puede traer en el carrito un producto que se unió a otro
// (nuevo id) o que se descartó (null).
export const loadAlias = (): Record<string, string | null> => readJson(ALIAS, {});
const setAlias = (from: string, to: string | null) => {
  // Las últimas 200 bastan: solo importan mientras el carrito siga abierto.
  writeJson(ALIAS, Object.fromEntries([...Object.entries(loadAlias()), [from, to]].slice(-200)));
};

/** Resuelve un código repetido: resultaron ser el mismo producto. */
export function mergeOp(op: ProductOp, keep: "mine" | "theirs"): boolean {
  const next = mergeInto(loadOps(), loadOutbox(), op, keep, uuid());
  // Primero las ventas: si solo se guardara lo otro, se quedarían sin producto.
  if (!replaceOutbox(next.sales) || !save(next.ops)) return false;
  setAlias(op.skuId, op.existing!.skuId);
  return true;
}

/** Descarta lo capturado. Con ventas hechas no se puede: quedarían sin producto. */
export function discardOp(op: ProductOp): void {
  dropOp(op.key);
  if (op.kind === "new" && !loadOps().some((o) => o.skuId === op.skuId)) setAlias(op.skuId, null);
}
