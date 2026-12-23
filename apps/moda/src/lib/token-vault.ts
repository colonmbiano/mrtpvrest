// Bóveda de la caja: el JWT del empleado y la huella de su PIN.
//
// APK con el plugin nativo: viven cifrados con Android Keystore, más una copia en
// memoria para leerlos sin esperar. Web, escritorio y APKs anteriores (el OTA
// entrega este código antes de renovar el APK): localStorage, como siempre.
//
// Protege los secretos EN REPOSO (respaldos, extracción del equipo). No protege
// contra código que ya corra dentro de la app.

import { Capacitor } from "@capacitor/core";

const TOKEN = "moda-token";
const PIN = "moda-pin-check";
const KEYS = [TOKEN, PIN] as const;
type Key = (typeof KEYS)[number];

interface SecurePlugin {
  get(o: { key: string }): Promise<{ value: string }>;
  set(o: { key: string; value: string }): Promise<unknown>;
  remove(o: { key: string }): Promise<unknown>;
}

const memory = new Map<Key, string | null>();
let plugin: SecurePlugin | null = null;
let ready: Promise<void> | null = null;

// Si el puente nativo se cuelga, la caja no puede quedarse esperando para siempre.
const TIMEOUT_MS = 5000;
const bounded = <T,>(p: Promise<T>): Promise<T> =>
  Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error("vault timeout")), TIMEOUT_MS))]);

const readLegacy = (k: Key) => {
  try { return typeof window === "undefined" ? null : window.localStorage.getItem(k); } catch { return null; }
};
const writeLegacy = (k: Key, v: string | null) => {
  try {
    if (v) window.localStorage.setItem(k, v);
    else window.localStorage.removeItem(k);
  } catch { /* cuota llena: sigue en memoria */ }
};

/** Carga los secretos del Keystore. Esperarla una vez, antes de leer la sesión. */
export function initVault(): Promise<void> {
  ready ??= (async () => {
    if (typeof window === "undefined" || !Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable("SecureStoragePlugin")) return;
    try {
      const native = (await import("capacitor-secure-storage-plugin")).SecureStoragePlugin as unknown as SecurePlugin;
      for (const k of KEYS) {
        // Una copia en localStorage es más nueva que el Keystore: es lo que quedó
        // al fallar una escritura nativa, o de antes de migrar.
        const legacy = readLegacy(k);
        if (legacy) await bounded(native.set({ key: k, value: legacy }));
        const value = legacy || (await bounded(native.get({ key: k }).catch(() => ({ value: "" })))).value || null;
        if (!memory.has(k)) memory.set(k, value);
        writeLegacy(k, null);
      }
      plugin = native;
      // Lo que se escribió mientras cargaba.
      for (const [k, v] of memory) persist(k, v);
    } catch { /* el puente falló: se sigue con localStorage */ }
  })();
  return ready;
}

function persist(k: Key, v: string | null): void {
  if (!plugin) { writeLegacy(k, v); return; }
  bounded(v ? plugin.set({ key: k, value: v }) : plugin.remove({ key: k }).catch(() => undefined))
    .then(() => writeLegacy(k, null))
    .catch(() => writeLegacy(k, v));
}

const read = (k: Key) => (memory.has(k) ? memory.get(k)! : readLegacy(k));
const write = (k: Key, v: string | null) => {
  memory.set(k, v);
  if (typeof window !== "undefined") persist(k, v);
};

export const getToken = (): string | null => read(TOKEN);
export const setToken = (token: string | null): void => write(TOKEN, token);
export const clearToken = (): void => write(TOKEN, null);

export const getPinCheck = (): string | null => read(PIN);
export const setPinCheck = (row: string | null): void => write(PIN, row);
