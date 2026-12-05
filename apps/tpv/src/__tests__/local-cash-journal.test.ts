import { pendingLocalOpening, recordCashEntry, updateCashEntry } from '@/lib/local-cash-journal';
import type { OfflineTransaction } from '@/store/useOfflineStore';

const scope = { restaurantId: 'r1', locationId: 'l1', employeeId: 'e1' };
const opening: OfflineTransaction = {
  id: 'opening', timestamp: 100, type: 'shift', synced: false, scope,
  data: { body: { openingFloat: 500 } },
};

describe('diario local de caja', () => {
  it('retiene el fondo exacto y deduplica los movimientos', () => {
    const journal = recordCashEntry({}, opening);
    expect(recordCashEntry(journal, opening)).toBe(journal);
    expect(pendingLocalOpening(journal, scope)?.amount).toBe(500);
  });
  it('conserva movimientos tras confirmar el servidor', () => {
    const journal = recordCashEntry(recordCashEntry({}, opening), {
      ...opening, id: 'vegetables', type: 'shift-expense', timestamp: 200,
      data: { body: { amount: 401, description: 'Verdura' } },
    });
    expect(updateCashEntry(journal, 'vegetables', 'synced').vegetables).toMatchObject({
      amount: 401, description: 'Verdura', status: 'synced',
    });
  });
  it('no mezcla empleados ni sucursales', () => {
    const journal = recordCashEntry({}, opening);
    expect(pendingLocalOpening(journal, { ...scope, employeeId: 'other' })).toBeNull();
    expect(pendingLocalOpening(journal, { ...scope, locationId: 'other' })).toBeNull();
  });
  it('no ofrece una apertura rechazada o seguida de un cierre', () => {
    const journal = recordCashEntry({}, opening);
    expect(pendingLocalOpening(updateCashEntry(journal, 'opening', 'rejected'), scope)).toBeNull();
    expect(pendingLocalOpening(recordCashEntry(journal, {
      ...opening, id: 'closed', type: 'shift-close', timestamp: 200,
      data: { body: { closingFloat: 8099 } },
    }), scope)).toBeNull();
  });
});
