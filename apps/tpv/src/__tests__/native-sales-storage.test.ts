import { loadNativeSalesSnapshot } from '@/lib/native-sales-storage';

describe('SQLite sales migration', () => {
  const legacy = JSON.stringify({ state: { queue: [{ id: 'sale-1' }], lastSync: 12 }, version: 0 });
  const initial = JSON.stringify({ state: { queue: [], orders: {}, lastSync: 0 }, version: 0 });

  it('migrates the old outbox once, preserving every pending operation', async () => {
    const readLegacy = jest.fn(async () => legacy);
    let value: string | null = null;
    const plugin = {
      read: jest.fn(async () => ({ value })),
      write: jest.fn(async (opts: { value: string }) => { value = opts.value; }),
    };
    const result = await loadNativeSalesSnapshot(readLegacy, plugin);
    expect(JSON.parse(result).state).toEqual({ queue: [{ id: 'sale-1' }], lastSync: 12, orders: {} });
    await loadNativeSalesSnapshot(readLegacy, plugin);
    expect(readLegacy).toHaveBeenCalledTimes(1);
    expect(plugin.write).toHaveBeenCalledTimes(1);
  });

  it('never merges stale web data into an initialized SQLite store', async () => {
    const readLegacy = jest.fn(async () => legacy);
    const plugin = { read: jest.fn(async () => ({ value: initial })), write: jest.fn(async () => {}) };
    expect(await loadNativeSalesSnapshot(readLegacy, plugin)).toBe(initial);
    expect(readLegacy).not.toHaveBeenCalled();
    expect(plugin.write).not.toHaveBeenCalled();
  });

  it('does not initialize empty storage if the old database is unavailable', async () => {
    const plugin = { read: jest.fn(async () => ({ value: null })), write: jest.fn(async () => {}) };
    await expect(loadNativeSalesSnapshot(async () => { throw new Error('IndexedDB blocked'); }, plugin)).rejects.toThrow('IndexedDB blocked');
    expect(plugin.write).not.toHaveBeenCalled();
  });

  it('does not switch to web storage if native SQLite fails', async () => {
    const readLegacy = jest.fn(async () => legacy);
    const plugin = { read: jest.fn(async () => { throw new Error('SQLite I/O'); }), write: jest.fn(async () => {}) };
    await expect(loadNativeSalesSnapshot(readLegacy, plugin)).rejects.toThrow('SQLite I/O');
    expect(readLegacy).not.toHaveBeenCalled();
  });

  it('does not claim success if the migration cannot be committed', async () => {
    const plugin = { read: jest.fn(async () => ({ value: null })), write: jest.fn(async () => { throw new Error('disk full'); }) };
    await expect(loadNativeSalesSnapshot(async () => legacy, plugin)).rejects.toThrow('disk full');
  });

  it('rejects corrupt legacy data instead of replacing it with an empty queue', async () => {
    const plugin = { read: jest.fn(async () => ({ value: null })), write: jest.fn(async () => {}) };
    await expect(loadNativeSalesSnapshot(async () => '{broken', plugin)).rejects.toThrow();
    expect(plugin.write).not.toHaveBeenCalled();
  });
});
