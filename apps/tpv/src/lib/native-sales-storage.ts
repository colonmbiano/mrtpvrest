import { Capacitor, registerPlugin } from '@capacitor/core';

interface NativeSalesStoragePlugin {
  read(): Promise<{ value: string | null }>;
  write(options: { value: string }): Promise<void>;
}

const native = registerPlugin<NativeSalesStoragePlugin>('LocalSalesStorage');

export function usesNativeSalesStorage(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('LocalSalesStorage');
}

// Never switch to another database on a native I/O error. Doing so could
// resurrect acknowledged receipts or hide unsynchronized transactions.
export async function loadNativeSalesSnapshot(
  readLegacy: () => Promise<string | null>,
  plugin: NativeSalesStoragePlugin = native,
): Promise<string> {
  const current = await plugin.read();
  if (current.value !== null && current.value !== undefined) {
    validateSnapshot(current.value);
    return current.value;
  }
  const legacy = await readLegacy();
  const snapshot = legacy === null
    ? { state: { queue: [], orders: {}, lastSync: 0 }, version: 0 }
    : validateSnapshot(legacy);
  // Older snapshots did not have an orders projection. Preserve their queue.
  const normalized = JSON.stringify({ ...snapshot, state: {
    ...snapshot.state, orders: snapshot.state.orders ?? {},
  } });
  await plugin.write({ value: normalized });
  return normalized;
}

function validateSnapshot(raw: string): {
  state: { queue: unknown[]; orders?: Record<string, unknown>; [key: string]: unknown };
  version?: number;
} {
  const snapshot = JSON.parse(raw);
  if (!snapshot?.state || !Array.isArray(snapshot.state.queue) ||
      (snapshot.state.orders != null &&
       (typeof snapshot.state.orders !== 'object' || Array.isArray(snapshot.state.orders)))) {
    throw new Error('El almacenamiento de ventas contiene un snapshot inválido');
  }
  return snapshot;
}

export function writeNativeSalesSnapshot(value: string): Promise<void> {
  validateSnapshot(value);
  return native.write({ value });
}
