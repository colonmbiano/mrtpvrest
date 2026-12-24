// Fotos tomadas sin internet: se guardan en este equipo hasta poder subirlas.
// Base aparte de la del catálogo para no cambiarle la versión: si una
// actualización se revierte, la app anterior tiene que poder abrir la suya.

const DB = "moda-photos";
const STORE = "photos";
const urls = new Map<string, string>();

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Espera a que la transacción TERMINE: antes de eso la foto no está a salvo. */
async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result as T);
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

const show = (id: string, blob: Blob) => {
  if (!urls.has(id)) urls.set(id, URL.createObjectURL(blob));
  return urls.get(id)!;
};

export const photoUrl = (id: string): string | null => urls.get(id) || null;
export const photoIdOf = (url: string | null | undefined): string | null => [...urls].find(([, u]) => u === url)?.[0] || null;

/** Guarda la foto y devuelve una dirección local para mostrarla. */
export async function keepPhoto(blob: Blob): Promise<string> {
  const id = `foto-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await run("readwrite", (s) => s.put(blob, id));
  } catch {
    throw new Error("Este equipo no pudo guardar la foto. Guarda el producto sin ella.");
  }
  return show(id, blob);
}

export const readPhoto = (id: string): Promise<Blob | null> => run<Blob | undefined>("readonly", (s) => s.get(id)).then((b) => b || null);

export async function dropPhoto(id: string): Promise<void> {
  // La dirección sigue viva hasta cerrar la app: puede haber una foto en pantalla.
  await run("readwrite", (s) => s.delete(id)).catch(() => {});
}

/** Al arrancar: prepara las que faltan por subir y borra las que nadie usa. */
export async function loadPhotos(used: string[]): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const keep = new Set(used);
  const ids = await run<IDBValidKey[]>("readonly", (s) => s.getAllKeys()).catch(() => []);
  for (const id of ids.map(String)) {
    if (!keep.has(id)) { await dropPhoto(id); continue; }
    const blob = await readPhoto(id).catch(() => null);
    if (blob) show(id, blob);
  }
}
