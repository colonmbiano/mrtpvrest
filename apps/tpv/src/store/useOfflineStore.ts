import { create } from 'zustand';
import { persist, createJSONStorage, type StateStorage } from 'zustand/middleware';
import { get, set, del, createStore } from 'idb-keyval';
import { precloseKey, type LocalPreclose } from '@/lib/local-preclose';
import { recordCashEntry, updateCashEntry, type LocalCashJournal } from '@/lib/local-cash-journal';
import { loadNativeSalesSnapshot, usesNativeSalesStorage, writeNativeSalesSnapshot } from '@/lib/native-sales-storage';
import { acknowledgeLocalOrder, projectOrderTransaction, pruneLocalOrders, reconcileLocalOrderQueue, type LocalOrders } from '@/lib/local-order-model';

export type TransactionType =
  | 'order'
  | 'payment'
  | 'adjustment'
  | 'override'
  | 'shift'
  | 'shift-close'
  | 'shift-expense'
  | 'shift-cashin';

// Veredicto definitivo del backend sobre un replay (4xx no reintentable).
export interface OfflineFailure {
  status: number;
  error: string;
  at: number;
}

export interface OfflineTransaction {
  id: string;
  type: TransactionType;
  data: Record<string, any>;
  timestamp: number;
  synced: boolean;
  supervisor?: string;
  /** Metadatos de presentación locales; nunca se envían al backend. */
  localOrder?: Record<string, any>;
  failed?: OfflineFailure;
  scope?: {
    restaurantId?: string;
    locationId?: string;
    employeeId?: string;
    shiftId?: string;
  };
}

interface OfflineState {
  queue: OfflineTransaction[];
  orders: LocalOrders;
  cashJournal: LocalCashJournal;
  precloses: Record<string, LocalPreclose>;
  syncInProgress: boolean;
  lastSync: number;
  addToQueue: (transaction: OfflineTransaction) => void;
  markSynced: (transactionId: string, response?: any) => void;
  markFailed: (transactionId: string, failure: OfflineFailure) => void;
  discardTransaction: (transactionId: string, rollback?: boolean) => boolean;
  clearQueue: () => void;
  setSyncInProgress: (inProgress: boolean) => void;
  setLastSync: (timestamp: number) => void;
  getUnsyncedTransactions: () => OfflineTransaction[];
  getFailedTransactions: () => OfflineTransaction[];
}

// Zustand dispara la escritura de persistencia sin esperarla. Serializamos
// todas las escrituras para impedir que un snapshot viejo termine después de
// uno nuevo, y exponemos flushOfflinePersistence para que apiOrQueue NO
// confirme una venta hasta que el outbox ya quedó durable en IndexedDB.
let idbWriteChain: Promise<void> = Promise.resolve();
let storageRecovered = false;
let customStore: ReturnType<typeof createStore> | undefined;
let reopenOnRead = false;
let hydrationAttempt: Promise<void> | undefined;

export const useOfflineStorageHealth = create<{ status: 'recovering' | 'ready' | 'error' }>(() => ({
  status: 'recovering',
}));

// idb-keyval puede conservar una promesa de apertura rechazada. Un intento
// posterior abre una conexión nueva a LA MISMA base, sin borrar sus datos.
async function readSnapshot(name: string): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (reopenOnRead) customStore = createStore('keyval-store', 'keyval');
    const read = customStore ? get<string>(name, customStore) : get<string>(name);
    const value = await Promise.race([
      read,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('IndexedDB no respondió al leer')), 8000);
      }),
    ]);
    reopenOnRead = false;
    return value ?? null;
  } catch (error) {
    reopenOnRead = true;
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function writeSnapshot(name: string, value: string): Promise<void> {
  return customStore ? set(name, value, customStore) : set(name, value);
}

function enqueueIdbWrite(name: string, value: string): Promise<void> {
  idbWriteChain = idbWriteChain
    .catch(() => undefined)
    .then(() => usesNativeSalesStorage() ? writeNativeSalesSnapshot(value) : writeSnapshot(name, value));
  return idbWriteChain;
}

export function flushOfflinePersistence(): Promise<void> {
  return idbWriteChain;
}

async function readLegacySnapshot(name: string): Promise<string | null> {
    const idbValue = await readSnapshot(name);

    // Hasta la migración a IndexedDB, Zustand persistía esta cola bajo la
    // misma llave en localStorage. Recuperamos ese estado una sola vez y lo
    // fusionamos con IndexedDB para cubrir también terminales que ya alcanzaron
    // a crear un estado nuevo antes de recibir este fix.
    if (typeof window === 'undefined') return idbValue;

    let legacyValue: string | null = null;
    try {
      legacyValue = window.localStorage.getItem(name);
    } catch {
      return idbValue;
    }
    if (!legacyValue) return idbValue;

    const merged = mergeOfflinePersistedStates(idbValue, legacyValue);
    if (!merged) return idbValue;

    await writeSnapshot(name, merged);
    try {
      window.localStorage.removeItem(name);
    } catch {
      // IndexedDB ya contiene la copia; dejar la llave legacy no bloquea uso.
    }
    return merged;
}

const idbStorage: StateStorage = {
  getItem: (name: string) => usesNativeSalesStorage()
    ? loadNativeSalesSnapshot(() => readLegacySnapshot(name))
    : readLegacySnapshot(name),
  setItem: (name: string, value: string): void => {
    // Zustand no espera esta promesa; el caller crítico la observa mediante
    // flushOfflinePersistence. Evitar un rejection global sin consumir.
    // Nunca sobrescribir datos pendientes con el estado inicial vacío.
    if (!storageRecovered) return;
    void enqueueIdbWrite(name, value).then(
      () => useOfflineStorageHealth.setState({ status: 'ready' }),
      (error) => {
        useOfflineStorageHealth.setState({ status: 'error' });
        console.error('Error al escribir IndexedDB del TPV:', error);
      },
    );
  },
  removeItem: async (name: string): Promise<void> => {
    if (usesNativeSalesStorage()) throw new Error('No se permite borrar la base nativa de ventas');
    if (!storageRecovered) throw new Error('El almacenamiento local aún no se ha recuperado');
    await (customStore ? del(name, customStore) : del(name));
  },
};

type PersistedOfflineSnapshot = {
  state?: {
    queue?: OfflineTransaction[];
    lastSync?: number;
    [key: string]: unknown;
  };
  version?: number;
};

/** Fusiona el snapshot nuevo con el legacy sin duplicar transacciones. */
export function mergeOfflinePersistedStates(
  idbValue: string | null,
  legacyValue: string | null,
): string | null {
  const parse = (raw: string | null): PersistedOfflineSnapshot | null => {
    if (!raw) return null;
    try {
      const value = JSON.parse(raw) as PersistedOfflineSnapshot;
      return value && typeof value === 'object' ? value : null;
    } catch {
      return null;
    }
  };

  const current = parse(idbValue);
  const legacy = parse(legacyValue);
  if (!legacy) return idbValue;
  if (!current) return legacyValue;

  const transactions = new Map<string, OfflineTransaction>();
  for (const tx of legacy.state?.queue ?? []) transactions.set(tx.id, tx);
  // El snapshot de IndexedDB es más reciente y prevalece si ya conocía la tx.
  for (const tx of current.state?.queue ?? []) transactions.set(tx.id, tx);

  const queue = Array.from(transactions.values()).sort(
    (a, b) => a.timestamp - b.timestamp,
  );
  const lastSync = Math.max(
    Number(legacy.state?.lastSync ?? 0),
    Number(current.state?.lastSync ?? 0),
  );

  return JSON.stringify({
    ...legacy,
    ...current,
    state: {
      ...(legacy.state ?? {}),
      ...(current.state ?? {}),
      queue,
      lastSync,
    },
  });
}

const useOfflineStore = create<OfflineState>()(
  persist(
    (set, get) => ({
      queue: [],
      orders: {},
      cashJournal: {},
      precloses: {},
      syncInProgress: false,
      lastSync: 0,
      addToQueue: (transaction) =>
        set((state) => ({ queue: [...state.queue, transaction],
          orders: projectOrderTransaction(state.orders, transaction),
          cashJournal: recordCashEntry(state.cashJournal, transaction) })),
      // Un ACK del backend ya no aporta nada operativo. Retirarlo evita que
      // el blob de IndexedDB crezca para siempre en una caja de alto volumen.
      markSynced: (transactionId, response) =>
        set((state) => ({
          queue: state.queue.filter((t) => t.id !== transactionId),
          cashJournal: updateCashEntry(state.cashJournal, transactionId, 'synced', typeof response?.id === 'string' ? response.id : undefined),
          orders: pruneLocalOrders(acknowledgeLocalOrder(state.orders, transactionId, response)),
        })),
      markFailed: (transactionId, failure) =>
        set((state) => ({
          cashJournal: updateCashEntry(state.cashJournal, transactionId, 'rejected'),
          queue: state.queue.map((t) =>
            t.id === transactionId ? { ...t, failed: failure } : t
          ),
        })),
      discardTransaction: (transactionId, rollback = false) => {
        // Borrar un comando de una cuenta local dejaría rondas/pagos
        // huérfanos. Su conciliación debe conservar el registro completo.
        if (!rollback && Object.values(get().orders).some(r => r.pending.includes(transactionId))) return false;
        set((state) => {
          const queue = state.queue.filter((t) => t.id !== transactionId);
          return { queue, orders: reconcileLocalOrderQueue(state.orders, queue), cashJournal: updateCashEntry(state.cashJournal, transactionId, 'discarded') };
        });
        return true;
      },
      clearQueue: () => set(state => ({ queue: [], orders: reconcileLocalOrderQueue(state.orders, []),
        cashJournal: state.queue.reduce((journal, tx) => updateCashEntry(journal, tx.id, 'discarded'), state.cashJournal) })),
      setSyncInProgress: (inProgress) => set({ syncInProgress: inProgress }),
      setLastSync: (timestamp) => set({ lastSync: timestamp }),
      getUnsyncedTransactions: () => {
        return get().queue.filter((t) => !t.synced && !t.failed);
      },
      getFailedTransactions: () => {
        return get().queue.filter((t) => !t.synced && !!t.failed);
      },
    }),
    {
      name: 'tpv-offline-store',
      skipHydration: true,
      onRehydrateStorage: () => {
        storageRecovered = false;
        useOfflineStorageHealth.setState({ status: 'recovering' });
        return (_state, error) => {
          storageRecovered = !error;
          if (error) {
            reopenOnRead = true;
            console.error('Error al recuperar IndexedDB del TPV:', error);
          }
          useOfflineStorageHealth.setState({ status: error ? 'error' : 'ready' });
        };
      },
      storage: createJSONStorage(() => idbStorage),
      partialize: (state) => ({ queue: state.queue, orders: state.orders, cashJournal: state.cashJournal, precloses: state.precloses, lastSync: state.lastSync }),
      merge: (persisted, current) => {
        const state = { ...current, ...(persisted as Partial<OfflineState>) };
        // Poda de legacy: versiones viejas marcaban synced:true en vez de quitar
        // la tx de la cola. Esas ya están aplicadas en el servidor y solo inflan
        // el blob de IndexedDB — se descartan al rehidratar. (El flujo actual ya
        // las elimina en markSynced; esto limpia lo que dejaron las viejas.)
        const queue = (state.queue ?? []).filter((t) => !t.synced);
        const cashJournal = queue.reduce(recordCashEntry, state.cashJournal ?? {});
        return { ...state, queue, cashJournal, precloses: state.precloses ?? {}, orders: reconcileLocalOrderQueue(state.orders, queue), syncInProgress: false };
      },
    }
  )
);

// Una sola hidratación a la vez, incluso si varios botones y el sync
// solicitan recuperar la cola. No iniciar otra mientras migra localStorage.
export function recoverOfflineStorage(): Promise<void> {
  if (hydrationAttempt) return hydrationAttempt;
  if (useOfflineStore.persist.hasHydrated()) return Promise.resolve();
  hydrationAttempt = Promise.resolve().then(async () => {
    await useOfflineStore.persist.rehydrate();
    if (!useOfflineStore.persist.hasHydrated()) {
      throw new Error('No se pudo recuperar el almacenamiento local. Reintenta sin borrar los datos de la aplicación.');
    }
  }).finally(() => { hydrationAttempt = undefined; });
  return hydrationAttempt;
}

// Arrancar únicamente en el navegador. Los siguientes intentos de envío o
// sync volverán a abrir IndexedDB si este primer intento falla.
if (typeof window !== 'undefined') void recoverOfflineStorage().catch(() => undefined);

export async function saveLocalPreclose(preclose: LocalPreclose): Promise<void> {
  await recoverOfflineStorage();
  const key = precloseKey(preclose.scope, preclose.shiftId);
  useOfflineStore.setState(s => ({ precloses: { ...s.precloses, [key]: preclose } }));
  await flushOfflinePersistence();
}

export default useOfflineStore;
