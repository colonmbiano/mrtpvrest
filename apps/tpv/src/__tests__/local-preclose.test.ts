import { computeLocalPreclose, precloseKey } from '@/lib/local-preclose';
import { recordCashEntry, knownLocalOpening, updateCashEntry, type LocalCashEntry } from '@/lib/local-cash-journal';
import type { OfflineTransaction } from '@/store/useOfflineStore';

const scope = { restaurantId: 'r', locationId: 'l', employeeId: 'e' };
const opening: LocalCashEntry = { id: 'open-1', type: 'shift', scope, timestamp: 10, amount: 500, status: 'pending' };
const sale = (id: string, body: Record<string, unknown>, override: Partial<OfflineTransaction> = {}): OfflineTransaction => ({
  id, type: 'order', timestamp: 20, synced: false, scope,
  data: { path: '/api/orders/tpv', body: { orderType: 'TAKEOUT', status: 'DELIVERED', ...body } },
  ...override,
});

describe('precorte local (parcial, no corte fiscal definitivo)', () => {
  it('calcula efectivo conocido con centavos y separa tarjeta/transferencia', () => {
    const journal = {
      opening,
      expense: { ...opening, id: 'expense', type: 'shift-expense' as const, amount: 401, timestamp: 30 },
      income: { ...opening, id: 'income', type: 'shift-cashin' as const, amount: 100, timestamp: 31 },
    };
    const cash = sale('cash', { paymentMethod: 'CASH', expectedTotal: 8000 });
    const mixed = sale('mixed', { expectedTotal: 150.30, payments: [
      { method: 'CASH', amount: 50.30 }, { method: 'CARD', amount: 50 }, { method: 'TRANSFER', amount: 50 },
    ] });
    expect(computeLocalPreclose(opening, journal, [cash, mixed, cash], 50)).toEqual({
      openingFloat: 500, cash: 8050.30, card: 50, transfer: 50, cashIns: 100, expenses: 401,
      knownCash: 8249.30, includedPayments: 2, excludedOperations: 0, complete: false,
    });
  });
  it('excluye cobros de repartidores, mesas, rechazados y otros empleados', () => {
    const base = { paymentMethod: 'CASH', expectedTotal: 100 };
    const queue = [
      sale('driver', { ...base, orderType: 'DELIVERY' }),
      sale('table', { ...base, tableId: 'table' }),
      sale('bad', base, { failed: { status: 409, error: 'conflict', at: 25 } }),
      sale('employee', base, { scope: { ...scope, employeeId: 'other' } }),
      sale('old', base, { timestamp: 1 }),
    ];
    expect(computeLocalPreclose(opening, {}, queue, 50)).toMatchObject({
      knownCash: 500, includedPayments: 0, excludedOperations: 3, complete: false,
    });
  });
  it('conserva alias de apertura tras sincronizar y aísla el precorte por turno', () => {
    const tx: OfflineTransaction = { id: opening.id, type: 'shift', timestamp: 10, scope, synced: false,
      data: { body: { openingFloat: 500 } } };
    const journal = updateCashEntry(recordCashEntry({}, tx), opening.id, 'synced', 'remote-shift');
    expect(knownLocalOpening(journal, scope)?.serverShiftId).toBe('remote-shift');
    expect(precloseKey(scope, opening.id)).not.toBe(precloseKey({ ...scope, employeeId: 'other' }, opening.id));
    expect(() => precloseKey({}, opening.id)).toThrow();
  });
});
