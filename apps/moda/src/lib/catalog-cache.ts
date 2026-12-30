// Última copia del catálogo en el dispositivo, por sucursal. Sin ella, encender
// la caja sin internet la dejaba con cero productos: no se podía vender nada.
//
// IndexedDB y no localStorage: un catálogo de 3000 SKUs pesa más de 2 MB y
// llenaría la cuota donde también viven las ventas por enviar.

import { getTenant } from "./tenant";

const DB = "moda-pos";
const STORE = "catalog";

function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
}

const key = () => {
  const { restaurantId, locationId } = getTenant();
  return `${restaurantId || "none"}:${locationId || "none"}`;
};

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T | null> {
  const db = await open();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    } finally {
      db.close(); // cierra al terminar la transacción en curso
    }
  });
}

export interface CachedCatalog<T> { data: T; savedAt: number }

export const saveCatalog = <T>(data: T, savedAt = Date.now()) => run<unknown>("readwrite", (s) => s.put({ data, savedAt }, key()));
export const loadCatalog = <T>() => run<CachedCatalog<T>>("readonly", (s) => s.get(key()));
export const clearCatalogs = () => run<unknown>("readwrite", (s) => s.clear());
