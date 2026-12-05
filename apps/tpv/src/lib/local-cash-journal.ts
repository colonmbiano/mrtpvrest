import type { OfflineTransaction } from '@/store/useOfflineStore';
import { moneyCents } from '@/lib/local-payment';

// Append-only records for terminal cash movements, including the server ACK.
// This is an audit trail, not an authoritative branch-wide cash report.
export type LocalCashEntry = {
  id: string;
  type: 'shift' | 'shift-close' | 'shift-expense' | 'shift-cashin';
  scope: NonNullable<OfflineTransaction['scope']>;
  timestamp: number;
  amount: number;
  description?: string;
  category?: string;
  status: 'pending' | 'synced' | 'rejected' | 'discarded';
  serverShiftId?: string;
};
export type LocalCashJournal = Record<string, LocalCashEntry>;

export function recordCashEntry(journal: LocalCashJournal, tx: OfflineTransaction): LocalCashJournal {
  if (!tx.scope?.restaurantId || !tx.scope.locationId || !tx.scope.employeeId ||
      !['shift', 'shift-close', 'shift-expense', 'shift-cashin'].includes(tx.type) || journal[tx.id]) return journal;
  const body = tx.data?.body;
  if (!body) return journal;
  let amount: number;
  try {
    amount = moneyCents(tx.type === 'shift' ? body.openingFloat : tx.type === 'shift-close' ? body.closingFloat : body.amount) / 100;
  } catch { return journal; }
  return { ...journal, [tx.id]: { id: tx.id, type: tx.type as LocalCashEntry['type'],
    scope: { ...tx.scope }, timestamp: tx.timestamp, amount,
    description: typeof body.description === 'string' ? body.description : undefined,
    category: typeof body.category === 'string' ? body.category : undefined,
    status: tx.failed ? 'rejected' : tx.synced ? 'synced' : 'pending' } };
}

export function updateCashEntry(journal: LocalCashJournal, id: string, status: LocalCashEntry['status'], serverShiftId?: string): LocalCashJournal {
  if (!journal[id]) return journal;
  return { ...journal, [id]: { ...journal[id]!, status,
    ...(journal[id]!.type === 'shift' && serverShiftId ? { serverShiftId } : {}) } };
}

// A pending opening is known to this terminal; never synthesize a zero
// opening or pretend a complete cut can be calculated from a partial cache.
export function knownLocalOpening(journal: LocalCashJournal, scope: LocalCashEntry['scope']): LocalCashEntry | null {
  if (!scope.restaurantId || !scope.locationId || !scope.employeeId) return null;
  const entries = Object.values(journal).filter(e =>
    e.scope.restaurantId === scope.restaurantId && e.scope.locationId === scope.locationId &&
    e.scope.employeeId === scope.employeeId && e.status !== 'discarded' &&
    (e.type === 'shift' || e.type === 'shift-close'));
  const newest = entries.sort((a, b) => b.timestamp - a.timestamp)[0];
  return newest?.type === 'shift' && (newest.status === 'pending' || (newest.status === 'synced' && newest.serverShiftId)) ? newest : null;
}

export function pendingLocalOpening(journal: LocalCashJournal, scope: LocalCashEntry['scope']): LocalCashEntry | null {
  const opening = knownLocalOpening(journal, scope);
  return opening?.status === 'pending' ? opening : null;
}
