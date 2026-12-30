// Capa de dominio retail de MRTPV Retail: habla con /api/retail/v1 y /api/employees/login,
// y traduce el catálogo del backend a la forma de producto que consume la UI.

import { apiFetch } from "./api";
import { setToken, clearToken } from "./token-vault";
import { setTenant, getTenant, getGiro, getDeviceKey, clearTenant } from "./tenant";
import { DEFAULT_GIRO, giroConfig, isGiro, sizesFor, toneFor, type Giro } from "./giro";
import { loadCatalog, saveCatalog } from "./catalog-cache";
import { forgetPin } from "./pin-cache";
import type { CartLine, PriceTier } from "./cart";
import { absorbItem, applyTimeline, fieldsOf, ownerOf, type ProductOp } from "./offline-products";
import { isHere, loadOutbox } from "./outbox";
import { photoUrl } from "./photo-store";
import { loadAlias, opsHere } from "./product-queue";

// ── Tipos del backend (parciales, lo que usamos) ─────────────────────────────
export interface BackendSku {
  id: string;
  sku: string;
  barcode?: string | null;
  size?: string | null;
  color?: string | null;
  material?: string | null;
  style?: string | null;
  price: number | string;
  cost?: number | string | null;
  imageUrl?: string | null;
  // Campos genéricos de inventario (Fase 1). Opcionales: un backend anterior a
  // la migración simplemente no los manda.
  unitOfMeasure?: string | null;
  unitsPerPackage?: number | string | null;
  binLocation?: string | null;
  supplierRef?: string | null;
  priceTiers?: { minQty: number | string; price: number | string }[];
  priceListItems?: { priceListId: string; price: number | string }[];
  stockBalances?: { qty: number | string; minQty?: number | string }[];
  /** Capturado en esta caja y todavía sin registrar (o rechazado). */
  unsynced?: "wait" | "review";
}

/** Lista de precios por tipo de cliente (Público, Contratista, …). */
export interface PriceList { id: string; name: string; isDefault: boolean }

/** Datos reales del negocio y sucursal para recibos, cotizaciones y envío. */
export interface StoreInfo {
  /** Logo de la tienda; null si no han subido uno. */
  logoUrl?: string | null;
  businessName: string;
  branchName: string;
  header: string;
  subheader: string;
  address: string;
  phone: string;
  whatsappNumber: string;
  rfc: string;
  footer: string;
  hasDelivery: boolean;
  deliveryFee: number;
  deliveryMode: string;
  currency: string;
  timezone: string;
}

/** Reglas de la caja que fija el dueño (RestaurantConfig.retailSettings). */
export interface StoreSettings {
  blindClose: boolean;
  requireShift: boolean;
  autoLockMinutes: number;
  ivaRate: 0 | 8 | 16;
  acceptQr: boolean;
  acceptMsi: boolean;
  acceptCredit: boolean;
}
export const DEFAULT_SETTINGS: StoreSettings = {
  blindClose: false, requireShift: false, autoLockMinutes: 10, ivaRate: 16,
  acceptQr: true, acceptMsi: true, acceptCredit: true,
};

const STORE_INFO_KEY = "moda-store-info";

export function getStoreInfo(): StoreInfo | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORE_INFO_KEY);
    return raw ? (JSON.parse(raw) as StoreInfo) : null;
  } catch {
    return null;
  }
}

export function setStoreInfo(info: StoreInfo | null): void {
  if (typeof window === "undefined") return;
  if (!info) {
    window.localStorage.removeItem(STORE_INFO_KEY);
    return;
  }
  try {
    window.localStorage.setItem(STORE_INFO_KEY, JSON.stringify(info));
  } catch { /* cuota llena */ }
}
export interface BackendProduct {
  id: string;
  name: string;
  category?: string | null;
  brand?: string | null;
  season?: string | null;
  description?: string | null;
  imageUrl?: string | null;
  skus: BackendSku[];
}

/** Producto que existe pero todavía no se vende: le falta el precio. Solo llega
 *  a la sesión de un encargado, que es quien puede ponérselo. */
export interface PendingProduct {
  skuId: string;
  productId: string;
  name: string;
  category: string | null;
  brand: string | null;
  imageUrl: string | null;
  sku: string;
  barcode: string | null;
  size: string | null;
  color: string | null;
  material: string | null;
  style: string | null;
  unitOfMeasure: string;
  price: number;
  qty: number;
  isActive: boolean;
}

// ── Forma que consume la UI de Retail+ ───────────────────────────────────────
// Dos formas según el giro:
//   · useVariantMatrix (ROPA)  → un UiProduct por PRODUCTO, con matriz talla×color.
//   · !useVariantMatrix (resto) → un UiProduct por SKU, con su precio y su código.
// Los campos existen en ambas para no obligar a la UI a ramificar en todos lados;
// lo que cambia es la granularidad de la fila.
export interface UiProduct {
  id: string;
  /** Id del RetailProduct padre (en modo matriz coincide con `id`). */
  productId: string;
  /** Id del RetailSku cuando la fila ES un SKU (modo plano). En modo matriz va
   *  null: el SKU se resuelve por variante con `skuByVariant`. */
  skuId: string | null;
  name: string;
  /** Atributos del SKU ya formateados ("Acero · 1/2\""). Vacío si no aplica. */
  variantLabel: string;
  sku: string;
  /** Código de barras de ESTA fila. En modo matriz, el del primer SKU: para el
   *  código correcto por variante usar `barcodeByVariant`. */
  barcode: string | null;
  cat: string;
  price: number;
  cost: number;
  season: string;
  prov: string;
  desc: string;
  detail: string;
  imageUrl: string | null;
  /** Existencia total y mínimo configurado: con ambos se decide "por agotarse". */
  stock: number;
  minQty: number;
  colors: string[];
  color: string;
  size: string;
  tone: string;
  /** Eje de tallas/medidas de este giro (antes la constante global SIZES). */
  sizes: string[];
  unit: string;
  unitsPerPackage: number | null;
  binLocation: string | null;
  /** Escalones de mayoreo de ESTA fila, ordenados por minQty asc. El POS los
   *  necesita para cotizar el mismo precio que cobrará el backend. */
  priceTiers: PriceTier[];
  /** priceListId → precio en esa lista. Vacío = esta fila usa precio de catálogo
   *  en todas las listas. */
  listPrices: Record<string, number>;
  matrix: Record<string, number[]>;
  /** Resolución talla/color → skuId real (para mandar ventas al backend). */
  skuByVariant: Record<string, string>;
  /** Precio, escalones y listas de CADA variante: en ropa, una talla extra puede
   *  costar distinto y el servidor cobra el precio de esa talla. */
  pricing: Record<string, Pick<UiProduct, "price" | "priceTiers" | "listPrices">>;
  /** Resolución talla/color → barcode (para que la etiqueta imprima el código
   *  de la variante y no el del primer SKU). */
  barcodeByVariant: Record<string, string>;
  unsynced?: "wait" | "review";
  live: true;
}

const variantKey = (color: string, size: string) => `${color}::${size}`;

const qtyOf = (s: BackendSku) => Number(s.stockBalances?.[0]?.qty ?? 0);
const minOf = (s: BackendSku) => Number(s.stockBalances?.[0]?.minQty ?? 0);
const pricingOf = (s: BackendSku) => ({ price: Number(s.price), priceTiers: tiersOf(s), listPrices: listPricesOf(s) });
const unitOf = (s: BackendSku) => s.unitOfMeasure || "PZA";

const tiersOf = (s: BackendSku): PriceTier[] =>
  (s.priceTiers || [])
    .map((t) => ({ minQty: Number(t.minQty), price: Number(t.price) }))
    .sort((a, b) => a.minQty - b.minQty);

/** priceListId → precio de este SKU en esa lista. */
const listPricesOf = (s: BackendSku): Record<string, number> =>
  Object.fromEntries((s.priceListItems || []).map((i) => [i.priceListId, Number(i.price)]));

/** Línea de carrito de un producto (y su variante, si el giro las maneja). */
export function lineOf(p: UiProduct, color = p.color, size = p.size): CartLine {
  const v = variantKey(color, size);
  return {
    key: `${p.id}-${globalThis.crypto?.randomUUID?.() || Date.now()}`,
    id: p.id,
    skuId: p.skuId || p.skuByVariant[v] || null,
    name: p.name,
    sku: p.sku,
    ...(p.pricing[v] || { price: p.price, priceTiers: p.priceTiers, listPrices: p.listPrices }),
    color,
    size,
    tone: p.tone,
    imageUrl: p.imageUrl,
    qty: 1,
    unit: p.unit,
    unitsPerPackage: p.unitsPerPackage,
    byPackage: false,
  };
}

/** Producto (y variante) de un código escaneado o SKU tecleado completo. */
export function findByCode(products: UiProduct[], raw: string): CartLine | null {
  const code = raw.trim().toLowerCase();
  if (!code) return null;
  for (const p of products) {
    const hit = Object.entries(p.barcodeByVariant).find(([, b]) => b.toLowerCase() === code);
    if (hit) return lineOf(p, ...(hit[0].split("::") as [string, string]));
  }
  const p = products.find((x) => x.sku.toLowerCase() === code);
  return p ? lineOf(p) : null;
}

/** Línea de carrito de un SKU exacto. */
export function lineOfSku(products: UiProduct[], skuId: string): CartLine | null {
  for (const p of products) {
    if (p.skuId === skuId) return lineOf(p);
    const hit = Object.entries(p.skuByVariant).find(([, id]) => id === skuId);
    if (hit) return lineOf(p, ...(hit[0].split("::") as [string, string]));
  }
  return null;
}

const fold = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Búsqueda a mano: todas las palabras, en cualquier orden y sin acentos. */
export function searchProducts(products: UiProduct[], q: string): UiProduct[] {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return products;
  return products.filter((p) => {
    const hay = fold([p.name, p.sku, p.variantLabel, p.prov, p.cat, ...Object.values(p.barcodeByVariant)].join(" "));
    return words.every((w) => hay.includes(w));
  });
}

export const sameText = (a: string, b: string) => fold(a.trim()) !== "" && fold(a.trim()) === fold(b.trim());

export function searchPending(pending: PendingProduct[], q: string): PendingProduct[] {
  const words = fold(q).split(/\s+/).filter(Boolean);
  return pending.filter((p) => {
    const hay = fold([p.name, p.sku, p.barcode, p.category, p.size, p.color, p.material, p.style].join(" "));
    return words.every((w) => hay.includes(w));
  });
}

export const isLowStock = (p: UiProduct) => p.stock > 0 && p.minQty > 0 && p.stock <= p.minQty;

function numOrNull(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Atributos del SKU en el orden que define el giro, ya formateados. */
export function variantLabelFor(s: Pick<BackendSku, "size" | "color" | "material" | "style">, giro: Giro): string {
  return giroConfig(giro)
    .attrs.map((a) => s[a.key])
    .filter(Boolean)
    .join(" · ");
}

export function mapCatalogToProducts(products: BackendProduct[], giro: Giro = DEFAULT_GIRO): UiProduct[] {
  const cfg = giroConfig(giro);
  const withSkus = products.filter((p) => Array.isArray(p.skus) && p.skus.length > 0);
  return cfg.useVariantMatrix ? mapAsMatrix(withSkus, giro) : mapAsFlatSkus(withSkus, giro);
}

/** ROPA: un producto = una matriz talla×color. */
function mapAsMatrix(products: BackendProduct[], giro: Giro): UiProduct[] {
  const sizes = sizesFor(giro);
  return products.map((p) => {
    const colors = [...new Set(p.skus.map((s) => s.color).filter(Boolean) as string[])];
    const skuByVariant: Record<string, string> = {};
    const barcodeByVariant: Record<string, string> = {};
    const pricing: UiProduct["pricing"] = {};
    const matrix: Record<string, number[]> = {};
    for (const color of colors.length ? colors : ["Único"]) {
      matrix[color] = sizes.map(() => 0);
    }
    for (const s of p.skus) {
      const color = s.color || "Único";
      const size = s.size || "Única";
      if (!matrix[color]) matrix[color] = sizes.map(() => 0);
      const sizeIdx = sizes.indexOf(size);
      if (sizeIdx >= 0) matrix[color][sizeIdx] += qtyOf(s);
      else matrix[color].push(qtyOf(s));
      skuByVariant[variantKey(color, size)] = s.id;
      pricing[variantKey(color, size)] = pricingOf(s);
      if (s.barcode) barcodeByVariant[variantKey(color, size)] = s.barcode;
    }
    const first = p.skus[0];
    return {
      id: p.id,
      productId: p.id,
      skuId: null,
      name: p.name,
      variantLabel: "",
      sku: first.sku,
      barcode: first.barcode || null,
      cat: p.category || "General",
      price: Number(first.price),
      cost: Number(first.cost || 0),
      season: p.season || "Continua",
      prov: p.brand || "—",
      desc: p.description || "",
      detail: [first.material, p.brand].filter(Boolean).join(" · ") || "—",
      imageUrl: first.imageUrl || p.imageUrl || null,
      stock: p.skus.reduce((n, k) => n + qtyOf(k), 0),
      minQty: p.skus.reduce((n, k) => n + minOf(k), 0),
      colors: colors.length ? colors : ["Único"],
      color: first.color || "Único",
      size: first.size || "Única",
      tone: toneFor(first.color),
      sizes,
      unit: unitOf(first),
      unitsPerPackage: numOrNull(first.unitsPerPackage),
      binLocation: first.binLocation || null,
      priceTiers: tiersOf(first),
      listPrices: listPricesOf(first),
      matrix,
      skuByVariant,
      pricing,
      barcodeByVariant,
      unsynced: p.skus.find((s) => s.unsynced)?.unsynced,
      live: true,
    };
  });
}

/**
 * FERRETERÍA / REFACCIONARIA: el SKU es la unidad vendible, con su propio precio
 * y su propio código de barras. Aplanar en vez de colapsar al primer SKU evita
 * el bug de "todas las variantes cuestan lo que la primera".
 */
function mapAsFlatSkus(products: BackendProduct[], giro: Giro): UiProduct[] {
  const rows: UiProduct[] = [];
  for (const p of products) {
    for (const s of p.skus) {
      const color = s.color || "Único";
      const size = s.size || "Única";
      const variantLabel = variantLabelFor(s, giro);
      rows.push({
        id: s.id, // la fila ES el SKU: su id debe ser único en la lista
        productId: p.id,
        skuId: s.id,
        name: p.name,
        variantLabel,
        sku: s.sku,
        barcode: s.barcode || null,
        cat: p.category || "General",
        price: Number(s.price),
        cost: Number(s.cost || 0),
        season: p.season || "Continua",
        prov: p.brand || "—",
        desc: p.description || "",
        detail: [variantLabel, p.brand].filter(Boolean).join(" · ") || "—",
        imageUrl: s.imageUrl || p.imageUrl || null,
        stock: qtyOf(s),
        minQty: minOf(s),
        colors: [color],
        color,
        size,
        tone: toneFor(s.color),
        sizes: [],
        unit: unitOf(s),
        unitsPerPackage: numOrNull(s.unitsPerPackage),
        binLocation: s.binLocation || null,
        priceTiers: tiersOf(s),
        listPrices: listPricesOf(s),
        // Matriz de una celda: `totalStock()` y demás helpers siguen funcionando
        // sin ramificar por giro.
        matrix: { [color]: [qtyOf(s)] },
        skuByVariant: { [variantKey(color, size)]: s.id },
        pricing: {},
        barcodeByVariant: s.barcode ? { [variantKey(color, size)]: s.barcode } : {},
        unsynced: s.unsynced,
        live: true,
      });
    }
  }
  return rows;
}

// ── Auth ─────────────────────────────────────────────────────────────────────
export interface SessionEmployee {
  id: string;
  name: string;
  role: string;
  restaurantId?: string | null;
  locationId?: string | null;
  permissions?: Record<string, boolean>;
}

export async function loginPin(pin: string, locationId: string): Promise<SessionEmployee> {
  const data = await apiFetch<{ token: string; employee: SessionEmployee }>("/api/employees/login", {
    method: "POST",
    body: JSON.stringify({ pin }),
    headers: locationId ? { "x-location-id": locationId } : {},
  });
  if (data?.token) setToken(data.token);
  const emp = data.employee || ({} as SessionEmployee);
  setTenant({
    restaurantId: emp.restaurantId || null,
    locationId: emp.locationId || locationId || null,
  });
  if (typeof window !== "undefined") {
    window.localStorage.setItem("moda-session", JSON.stringify(emp));
    window.localStorage.removeItem("moda-default-pin-hint"); // ya entró, no hace falta el hint
  }
  return emp;
}

export function getSession(): SessionEmployee | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem("moda-session");
    return raw ? (JSON.parse(raw) as SessionEmployee) : null;
  } catch {
    return null;
  }
}

export function logout(): void {
  clearToken();
  forgetPin();
  if (typeof window !== "undefined") window.localStorage.removeItem("moda-session");
}

// ── Setup / vinculación de dispositivo (estilo TPV) ──────────────────────────
// El admin inicia sesión una vez (email+password) y elige la sucursal; queda
// ligada (restaurantId+locationId+nombre) y a partir de ahí solo es login por PIN.
export interface Workspace {
  id: string;            // locationId
  restaurantId: string;
  restaurantName: string;
  businessType: string;
  name: string;          // nombre de la sucursal
}

export async function adminLogin(email: string, password: string): Promise<void> {
  const data = await apiFetch<{ accessToken?: string; token?: string }>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  const t = data.accessToken || data.token;
  if (!t) throw new Error("Login sin token");
  setToken(t); // temporal: para consultar las sucursales
}

export async function fetchWorkspaces(): Promise<Workspace[]> {
  const data = await apiFetch<{ workspaces: Workspace[] }>("/api/workspaces/me");
  return data.workspaces || [];
}

// Liga la sucursal elegida y termina el setup. Limpia el token de admin: el
// dispositivo opera con login por PIN de empleado desde aquí.
export function linkLocation(w: Workspace): void {
  setTenant({ restaurantId: w.restaurantId, locationId: w.id });
  if (typeof window !== "undefined") {
    window.localStorage.setItem("moda-location-name", w.name || "");
    window.localStorage.setItem("moda-restaurant-name", w.restaurantName || "");
  }
  clearToken();
}

// Registro self-serve de una tienda nueva desde MRTPV Retail. Crea cuenta (tenant +
// restaurante + sucursal "Principal" + admin con el PIN que eligió el dueño), la
// marca RETAIL y liga el dispositivo.
export async function registerTenant(input: {
  restaurantName: string;
  ownerName: string;
  email: string;
  password: string;
  /** PIN de 4 dígitos del dueño para entrar a la caja. */
  pin?: string;
  /** Giro de la tienda. Default ROPA (comportamiento de MODA+). */
  giro?: Giro;
}): Promise<void> {
  const { giro = DEFAULT_GIRO, ...account } = input;
  const data = await apiFetch<{
    accessToken?: string;
    restaurant?: { id: string };
    location?: { id: string; name?: string };
  }>("/api/auth/register-tenant", { method: "POST", body: JSON.stringify(account) });
  if (data.accessToken) setToken(data.accessToken);
  const locId = data.location?.id;
  const restId = data.restaurant?.id;
  if (!locId || !restId) throw new Error("Registro sin sucursal");
  // Dos marcas DISTINTAS y ortogonales (ver docs/plan-retail-multigiro.md):
  //   · Location.businessType = RETAIL → preset operativo "venta de mostrador".
  //   · RestaurantConfig.retailGiro    → cuál vertical de retail.
  // Ninguna es fatal: ambas se pueden corregir después desde el admin, así que
  // un fallo aquí no debe tirar un registro que ya creó la cuenta.
  try {
    await apiFetch(`/api/locations/${locId}/business-type`, {
      method: "PUT",
      body: JSON.stringify({ businessType: "RETAIL" }),
    });
  } catch { /* el negocio se puede marcar luego desde admin */ }
  try {
    await apiFetch("/api/retail/v1/config/giro", {
      method: "PUT",
      headers: { "x-restaurant-id": restId },
      body: JSON.stringify({ giro }),
    });
  } catch { /* el giro se puede cambiar luego desde admin */ }
  setTenant({ giro });
  // Ligar el dispositivo a la sucursal nueva (limpia el token admin).
  linkLocation({
    id: locId,
    restaurantId: restId,
    restaurantName: input.restaurantName,
    name: data.location?.name || "Principal",
    businessType: "RETAIL",
  });
  // Solo si el dueño no eligió su PIN: anunciar "1234" a quien puso otro lo deja afuera.
  if (typeof window !== "undefined" && !input.pin) window.localStorage.setItem("moda-default-pin-hint", "1234");
}

export function isLinked(): boolean {
  const t = getTenant();
  return Boolean(t.restaurantId && t.locationId);
}

// Lee el hint de PIN inicial SIN borrarlo (un efecto que borra al leer no es
// seguro con StrictMode, que invoca el efecto 2 veces). Se limpia en loginPin.
export function takeDefaultPinHint(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem("moda-default-pin-hint");
}

export function getLinkedName(): { location: string; restaurant: string } {
  if (typeof window === "undefined") return { location: "", restaurant: "" };
  return {
    location: window.localStorage.getItem("moda-location-name") || "",
    restaurant: window.localStorage.getItem("moda-restaurant-name") || "",
  };
}

export function unlink(): void {
  clearTenant();
  setStoreInfo(null);
  server = null;
  forgetPin();
  if (typeof window !== "undefined") {
    window.localStorage.removeItem("moda-location-name");
    window.localStorage.removeItem("moda-restaurant-name");
    window.localStorage.removeItem("moda-session");
  }
  clearToken();
}

// ── Catálogo ─────────────────────────────────────────────────────────────────
// El catálogo es también el canal por el que llega el giro (RestaurantConfig.
// retailGiro): es la primera llamada del POS y ya viaja en cada arranque, así
// que no hace falta un round-trip extra. Se cachea en localStorage para que la
// UI no arranque en ropa y salte a ferretería al resolver el fetch.
export interface Catalog {
  products: UiProduct[];
  pending: PendingProduct[];
  priceLists: PriceList[];
  storeInfo: StoreInfo | null;
  settings: StoreSettings;
  /** Productos que cambiaron de id al sincronizar (null = se descartó). */
  alias: Record<string, string | null>;
  /** El servidor sabe recibir productos capturados sin internet. */
  offlineProducts: boolean;
}
interface RawCatalog {
  offlineProducts?: boolean;
  products?: BackendProduct[];
  giro?: string;
  pending?: PendingProduct[];
  priceLists?: PriceList[];
  storeInfo?: StoreInfo | null;
  settings?: Partial<StoreSettings>;
}

// Lo último que dijo el servidor. Lo hecho sin conexión se le pone ENCIMA al leer,
// nunca se mezcla: así un catálogo nuevo no borra lo que falta por enviar.
let server: { data: RawCatalog; savedAt: number } | null = null;
const rowsOf = (d: RawCatalog) => ({ products: d.products || [], pending: d.pending || [] });
const liveRows = (d: RawCatalog) => applyTimeline(rowsOf(d), opsHere(), loadOutbox().filter(isHere), photoUrl);

function readCatalog(data: RawCatalog): Catalog {
  // Un backend anterior a la Fase 1 no manda `giro`: se conserva el cacheado.
  const giro: Giro = isGiro(data.giro) ? data.giro : getGiro();
  setTenant({ giro });
  const rows = liveRows(data);
  return {
    products: mapCatalogToProducts(rows.products, giro),
    pending: rows.pending,
    alias: loadAlias(),
    offlineProducts: Boolean(data.offlineProducts),
    priceLists: data.priceLists || [],
    storeInfo: data.storeInfo || getStoreInfo(),
    settings: { ...DEFAULT_SETTINGS, ...data.settings },
  };
}

export async function fetchCatalog(): Promise<Catalog> {
  const { locationId } = getTenant();
  const qs = locationId ? `?locationId=${encodeURIComponent(locationId)}` : "";
  const data = await apiFetch<RawCatalog>(`/api/retail/v1/catalog${qs}`);
  if (data.storeInfo) setStoreInfo(data.storeInfo);
  server = { data, savedAt: Date.now() };
  void saveCatalog(data);
  return readCatalog(data);
}

/** Última copia guardada en este dispositivo, para arrancar sin internet. */
export async function cachedCatalog(): Promise<(Catalog & { savedAt: number }) | null> {
  const hit = await loadCatalog<RawCatalog>();
  server = hit;
  return hit ? { ...readCatalog(hit.data), savedAt: hit.savedAt } : null;
}

/** El mismo catálogo con lo que se acaba de capturar o vender en esta caja. */
export function localCatalog(): (Catalog & { savedAt: number }) | null {
  return server && { ...readCatalog(server.data), savedAt: server.savedAt };
}

/** Lo que el servidor ya confirmó se guarda aunque se corte antes de recargar. */
async function amend(change: (rows: ReturnType<typeof rowsOf>) => ReturnType<typeof rowsOf>): Promise<void> {
  if (!server) return;
  server = { ...server, data: { ...server.data, ...change(rowsOf(server.data)) } };
  await saveCatalog(server.data, server.savedAt);
}
export const absorb = (item: PendingProduct) => amend((rows) => absorbItem(rows, item));
export const absorbPhoto = (skuId: string, imageUrl: string) => amend((rows) => ({
  ...rows,
  products: rows.products.map((p) => (p.skus.some((s) => s.id === skuId) ? { ...p, imageUrl, skus: p.skus.map((s) => (s.id === skuId ? { ...s, imageUrl: null } : s)) } : p)),
}));

/** ¿De quién es este código, según lo que sabe esta caja? */
export const codeOwner = (code: string | null, exceptSkuId?: string): PendingProduct | null =>
  (code && server ? ownerOf(liveRows(server.data), code, exceptSkuId) : null);

export interface ProductInput {
  name: string;
  category: string | null;
  brand: string | null;
  barcode: string | null;
  imageUrl: string | null;
  price: number;
  unitOfMeasure: string;
  /** Sin valor = no tocar la existencia. */
  qty?: number;
}

/**
 * Alta o edición. El alta lleva el id que le puso la caja, así que mandarla dos
 * veces no la duplica; el conteo lleva su hora, así que no borra ventas.
 */
export async function sendProduct(op: Pick<ProductOp, "key" | "skuId" | "kind" | "input" | "base" | "countedAt">): Promise<PendingProduct> {
  const isNew = op.kind === "new";
  const { item } = await apiFetch<{ item: PendingProduct }>(`/api/retail/v1/catalog/quick-products${isNew ? "" : `/${encodeURIComponent(op.skuId)}`}`, {
    method: isNew ? "POST" : "PUT",
    headers: { "Idempotency-Key": op.key },
    body: JSON.stringify({
      ...op.input, locationId: getTenant().locationId || undefined,
      clientSkuId: isNew ? op.skuId : undefined,
      countedAt: op.input.qty === undefined ? undefined : new Date(op.countedAt).toISOString(),
      base: op.base ? fieldsOf(op.base) : undefined,
    }),
  });
  return item;
}

export const sendPhoto = (skuId: string, imageUrl: string): Promise<{ ok: boolean }> =>
  apiFetch(`/api/retail/v1/catalog/quick-products/${encodeURIComponent(skuId)}/photo`, { method: "PUT", body: JSON.stringify({ imageUrl }) });

/** ¿Contesta el servidor? Ligero: para saber cuándo volvió el internet. */
export const ping = () => apiFetch("/health", { timeoutMs: 6000 });

export function saveStoreConfig(input: {
  store?: Partial<Pick<StoreInfo, "businessName" | "address" | "phone" | "rfc" | "footer">>;
  settings?: Partial<StoreSettings>;
  logoUrl?: string | null;
}): Promise<{ ok: boolean }> {
  return apiFetch("/api/retail/v1/config/store", {
    method: "PUT",
    body: JSON.stringify({ locationId: getTenant().locationId || undefined, ...input }),
  });
}

const override = (token?: string): Record<string, string> => (token ? { "x-override-token": token } : {});

// ── Ventas ───────────────────────────────────────────────────────────────────
export type PayMethod = "CASH" | "CARD_PRESENT" | "TRANSFER" | "COURTESY" | "CREDIT";
export interface SaleLineInput { skuId: string; quantity: number; unitPrice?: number; discount?: number }
export interface SalePaymentInput { method: PayMethod; amount: number; reference?: string }

/** Formas de cobro de la caja. QR y meses viajan con `reference` para que el
 *  corte los muestre aparte de la transferencia y la tarjeta normales. */
export interface PayOption { key: string; label: string; sub: string; icon: string; method: PayMethod; reference?: string }
export const PAY_OPTIONS: PayOption[] = [
  { key: "CASH", label: "Efectivo", sub: "Billetes y monedas", icon: "cash", method: "CASH" },
  { key: "CARD", label: "Tarjeta", sub: "Débito o crédito", icon: "card", method: "CARD_PRESENT" },
  { key: "TRANSFER", label: "Transferencia", sub: "SPEI o depósito", icon: "swap", method: "TRANSFER" },
  { key: "QR", label: "Código QR", sub: "CoDi, Mercado Pago…", icon: "qr", method: "TRANSFER", reference: "QR" },
  { key: "MSI", label: "Meses sin intereses", sub: "En tu terminal", icon: "card", method: "CARD_PRESENT", reference: "MSI" },
  { key: "CREDIT", label: "Crédito", sub: "A cuenta del cliente", icon: "users", method: "CREDIT" },
];

export function paymentLabel(p: { method: string; reference?: string | null }): string {
  if (p.method === "COURTESY") return "Cortesía";
  const ref = (p.reference || "").toUpperCase();
  const opt =
    PAY_OPTIONS.find((o) => o.method === p.method && o.reference && ref.startsWith(o.reference)) ||
    PAY_OPTIONS.find((o) => o.method === p.method && !o.reference);
  return opt?.label || p.method;
}

export interface SaleInput {
  lines: SaleLineInput[];
  payments: SalePaymentInput[];
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  notes?: string;
  isDelivery?: boolean;
  deliveryFee?: number;
  deliveryAddress?: string;
  discount?: number;
  tax?: number;
  cashReceived?: number;
  /** Lista de precios con la que se cotizó. El backend la re-resuelve y rechaza
   *  la venta si su total no coincide con los pagos. */
  priceListId?: string | null;
  /** Llave de idempotencia del INTENTO de cobro: reintentar con la misma llave
   *  devuelve la venta ya creada en vez de cobrar otra vez. */
  clientSaleId?: string;
  /** Hora real de una venta cobrada sin conexión. */
  soldAt?: string;
  /** Registrar tal como se cobró, con autorización de supervisor. */
  forceOffline?: boolean;
}

export async function createSale(input: SaleInput, overrideToken?: string): Promise<{ sale: SaleRow; idempotent: boolean }> {
  const { isDelivery, deliveryFee, deliveryAddress, priceListId, ...rest } = input;
  return apiFetch("/api/retail/v1/sales", {
    method: "POST",
    headers: override(overrideToken),
    // JSON.stringify descarta los undefined.
    body: JSON.stringify({
      ...rest,
      clientSaleId: input.clientSaleId || `moda-${globalThis.crypto?.randomUUID?.() || Date.now()}`,
      ...(isDelivery ? { isDelivery, deliveryFee: Number(deliveryFee || 0), deliveryAddress: deliveryAddress || undefined } : {}),
      priceListId: priceListId || undefined,
      device: { deviceKey: getDeviceKey(), platform: "WEB", name: "Caja MRTPV Retail" },
    }),
  });
}

export interface SaleLine {
  id: string; skuId: string; skuCode: string; productName: string;
  variantLabel?: string | null;
  quantity: number | string; returnedQty?: number | string;
  unitPrice: number | string; discount?: number | string; subtotal: number | string;
}
export interface SaleRow {
  id: string; folio: string; total: number | string; status: string; createdAt: string;
  subtotal?: number | string; discount?: number | string; deliveryFee?: number | string; deliveryAddress?: string | null;
  returnedTotal?: number | string;
  cashReceived?: number | string | null; cashChange?: number | string | null;
  createdByName?: string | null;
  customerId?: string | null; customerName?: string | null; customerPhone?: string | null;
  invoiceStatus?: "REQUESTED" | "ISSUED" | null; invoiceUuid?: string | null;
  lines?: SaleLine[];
  payments?: { method: string; amount: number | string; reference?: string | null }[];
}

export const SALE_STATUS: Record<string, string> = {
  COMPLETED: "Cobrada", PARTIAL_RETURN: "Devolución parcial", RETURNED: "Devuelta", CANCELLED: "Cancelada",
};

/** Ventas de la sucursal. `q` busca en el servidor (folio, cliente o teléfono). */
export function fetchSales(opts: { limit?: number; q?: string } = {}): Promise<SaleRow[]> {
  const { locationId } = getTenant();
  const qs = new URLSearchParams({ limit: String(opts.limit || 40) });
  if (locationId) qs.set("locationId", locationId);
  if (opts.q?.trim()) qs.set("q", opts.q.trim());
  return apiFetch<SaleRow[]>(`/api/retail/v1/sales?${qs.toString()}`);
}

export interface ReturnInput {
  lines: { lineId: string; quantity: number }[];
  notes?: string;
  /** false = la mercancía llegó dañada y no vuelve a la existencia. */
  restock?: boolean;
  clientReturnId: string;
}
export interface ReturnResult {
  sale: SaleRow;
  return: { total: number | string; refunds: { method: string; amount: number | string }[] };
}
export function returnSale(saleId: string, input: ReturnInput, overrideToken?: string): Promise<ReturnResult> {
  return apiFetch(`/api/retail/v1/sales/${saleId}/return`, {
    method: "POST",
    headers: override(overrideToken),
    body: JSON.stringify(input),
  });
}

export interface InvoiceData { rfc: string; legalName: string; taxRegime: string; postalCode: string; cfdiUse: string; email?: string }
export function requestInvoice(saleId: string, data: InvoiceData): Promise<{ ok: boolean }> {
  return apiFetch(`/api/retail/v1/sales/${saleId}/invoice-request`, { method: "POST", body: JSON.stringify(data) });
}

// ── Clientes y crédito ───────────────────────────────────────────────────────
export interface Customer {
  id: string; name: string; phone?: string | null; email?: string | null; notes?: string | null;
  rfc?: string | null; legalName?: string | null; taxRegime?: string | null; postalCode?: string | null; cfdiUse?: string | null;
  priceListId?: string | null; creditLimit: number | string; balance: number | string; isActive: boolean;
}
export interface CreditEntry {
  id: string; type: string; amount: number | string; balanceAfter: number | string; method?: string | null;
  createdAt: string; createdByName?: string | null; sale?: { id: string; folio: string } | null;
}
export function fetchCustomers(opts: { q?: string; debt?: boolean; limit?: number } = {}): Promise<Customer[]> {
  const qs = new URLSearchParams({ limit: String(opts.limit || 50) });
  if (opts.q?.trim()) qs.set("q", opts.q.trim());
  if (opts.debt) qs.set("debt", "1");
  return apiFetch(`/api/retail/v1/customers?${qs.toString()}`);
}
export const fetchCustomer = (id: string): Promise<{ customer: Customer; entries: CreditEntry[] }> =>
  apiFetch(`/api/retail/v1/customers/${id}`);
export function saveCustomer(id: string | null, data: Partial<Omit<Customer, "id" | "balance">>): Promise<Customer> {
  return apiFetch(`/api/retail/v1/customers${id ? `/${id}` : ""}`, { method: id ? "PUT" : "POST", body: JSON.stringify(data) });
}
export function payCustomer(
  id: string,
  p: { amount: number; method: PayMethod; clientEntryId: string; reference?: string },
): Promise<{ entry: CreditEntry; customer: Customer }> {
  return apiFetch(`/api/retail/v1/customers/${id}/payments`, {
    method: "POST",
    body: JSON.stringify({ ...p, locationId: getTenant().locationId || undefined }),
  });
}

// ── Caja / turno ─────────────────────────────────────────────────────────────
export interface CashMovement {
  id?: string;
  type: "CASH_IN" | "CASH_OUT" | "EXPENSE";
  amount: number | string;
  reason?: string | null;
  category?: string | null;
  createdAt?: string;
}
export interface CashShift {
  id: string;
  status: string;
  openingFloat: number | string;
  openedByName?: string | null;
  openedAt?: string;
  notes?: string | null;
  closedAt?: string | null;
  blindClose?: boolean;
  blindHidden?: boolean;
  countedCash?: number | string | null;
  expectedCash?: number | string | null;
  difference?: number | string | null;
  movements?: CashMovement[];
  location?: { id: string; name: string } | null;
}
export interface ShiftTotals {
  totalCashSales: number;
  totalCardSales: number;
  totalTransferSales: number;
  totalCashIn: number;
  totalCashOut: number;
  totalCourtesySales?: number;
  totalCreditSales?: number;
  totalQrSales?: number;
  totalMsiSales?: number;
  totalCreditPaid?: number;
  totalCreditPaidCash?: number;
  totalCashRefunds?: number;
  salesCount: number;
  expectedCash?: number | null;
  blindHidden?: boolean;
}

export function getActiveShift(): Promise<{ shift: CashShift | null }> {
  const { locationId } = getTenant();
  const qs = locationId ? `?locationId=${encodeURIComponent(locationId)}` : "";
  return apiFetch(`/api/retail/v1/shifts/active${qs}`);
}

export function openShift(openingFloat: number): Promise<CashShift> {
  return apiFetch("/api/retail/v1/shifts/open", {
    method: "POST",
    body: JSON.stringify({ openingFloat }),
  });
}

export function closeShift(shiftId: string, countedCash: number, notes?: string): Promise<{ shift: CashShift }> {
  return apiFetch(`/api/retail/v1/shifts/${shiftId}/close`, {
    method: "POST",
    body: JSON.stringify({ countedCash, notes }),
  });
}

export function cashMovement(
  shiftId: string,
  m: { type: "CASH_IN" | "CASH_OUT" | "EXPENSE"; amount: number; reason?: string; category?: string },
): Promise<CashMovement> {
  return apiFetch(`/api/retail/v1/shifts/${shiftId}/cash-movement`, {
    method: "POST",
    body: JSON.stringify(m),
  });
}

// Corte en vivo del turno (totales calculados). expectedCash/ventas vienen null
// si es corte ciego y el empleado no es admin (blindHidden:true).
export function getShiftSummary(shiftId: string): Promise<{ shift: CashShift; totals: ShiftTotals | null }> {
  return apiFetch(`/api/retail/v1/shifts/${shiftId}/summary`);
}

// ── Autorización de supervisor (override por PIN) ─────────────────────────────
// Valida contra el backend (no PINs hardcodeados): un supervisor de la sucursal
// con el permiso canónico autoriza. `permission` debe ser uno de los 6 canónicos.
export interface OverrideResult { token: string; supervisor: { id: string; name: string }; expiresIn: number }
export function verifyPermission(pin: string, permission: string): Promise<OverrideResult> {
  return apiFetch("/api/employees/verify-permission", {
    method: "POST",
    body: JSON.stringify({ pin, permission }),
  });
}
