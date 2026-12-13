// Sólo datos públicos del catálogo de referencia; nunca credenciales ni inventario.
export type UniversalProduct = { barcode: string; name: string; brand: string; category: string; content: string };
export type UniversalSnapshot = { status: "ok"; products: UniversalProduct[]; stale: boolean; count: number; loadedAt: string; attribution: string };
const DB = "mrtpv-retail-universal-v1";
function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("Almacenamiento offline no disponible"));
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("snapshots");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Almacenamiento bloqueado"));
  });
}
function normalize(code: string): string {
  const v = code.trim();
  return /^\d{12}$/.test(v) ? "0" + v : v;
}
function fold(s: string): string { return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); }
export async function storeUniversal(snapshot: UniversalSnapshot): Promise<void> {
  if (snapshot.status !== "ok" || !Array.isArray(snapshot.products) || snapshot.products.length < 1000 || snapshot.count !== snapshot.products.length) throw new Error("Copia incompleta");
  const db = await openDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("snapshots", "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("No se guardó la copia"));
      tx.objectStore("snapshots").put(snapshot, "mx");
    });
  } finally { db.close(); }
}
export async function readUniversal(): Promise<UniversalSnapshot | null> {
  const db = await openDB();
  try {
    return await new Promise<UniversalSnapshot | null>((resolve, reject) => {
      const request = db.transaction("snapshots", "readonly").objectStore("snapshots").get("mx");
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}
export function findUniversal(snapshot: UniversalSnapshot, code: string): UniversalProduct | undefined {
  return snapshot.products.find(p => p.barcode === normalize(code));
}
export function searchUniversal(snapshot: UniversalSnapshot, value: string): UniversalProduct[] {
  const words = fold(value).trim().split(/\s+/).filter(Boolean);
  if (words.join("").length < 2) return [];
  return snapshot.products.filter(p => {
    const text = fold([p.name, p.brand, p.category, p.content, p.barcode].join(" "));
    return words.every(w => text.includes(w));
  }).slice(0, 30);
}
