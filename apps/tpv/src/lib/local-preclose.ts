import type { LocalCashEntry, LocalCashJournal } from '@/lib/local-cash-journal';
import { isManualPayment, manualPaymentSnapshot, moneyCents } from '@/lib/local-payment';
import type { OfflineTransaction } from '@/store/useOfflineStore';

export type CashScope = LocalCashEntry['scope'];
export type LocalPreclose = {
  scope: CashScope;
  shiftId: string;
  capturedAt: number;
  countedCash: number;
  notes: string;
  driverReceipts: { driverId: string; countedCash: number; differenceReason?: string }[];
  reviewReason: string;
  totals: LocalPrecloseTotals | null;
};
export type LocalPrecloseTotals = {
  openingFloat: number; cash: number; card: number; transfer: number;
  cashIns: number; expenses: number; knownCash: number; includedPayments: number;
  excludedOperations: number; complete: false;
};

export function precloseKey(scope: CashScope, shiftId: string): string {
  if (!scope.restaurantId || !scope.locationId || !scope.employeeId || !shiftId) {
    throw new Error('No se identificó el turno y operador');
  }
  return JSON.stringify([scope.restaurantId, scope.locationId, scope.employeeId, shiftId]);
}

function sameScope(a: CashScope, b: CashScope) {
  return !!a.restaurantId && !!a.locationId && !!a.employeeId &&
    a.restaurantId === b.restaurantId && a.locationId === b.locationId && a.employeeId === b.employeeId;
}

// This is the subset provably attributable to this terminal and opening.
// Never mix a branch-wide server total with the outbox: a lost ACK can
// mean that the server already counted a pending operation.
export function computeLocalPreclose(opening: LocalCashEntry, journal: LocalCashJournal,
  queue: OfflineTransaction[], capturedAt: number): LocalPrecloseTotals {
  if (opening.type !== 'shift' || opening.status === 'rejected' || opening.status === 'discarded') {
    throw new Error('Apertura local no válida');
  }
  const scope = opening.scope;
  let cash = 0, card = 0, transfer = 0, cashIns = 0, expenses = 0, includedPayments = 0, excludedOperations = 0;
  const inWindow = (timestamp: number) => timestamp >= opening.timestamp && timestamp <= capturedAt;
  const seen = new Set<string>();
  const seenOrders = new Set<string>();
  for (const tx of queue) {
    if (!tx.scope || !sameScope(scope, tx.scope) || !inWindow(tx.timestamp) || seen.has(tx.id)) continue;
    seen.add(tx.id);
    const body = tx.data?.body ?? {};
    const creating = tx.type === 'order' && tx.data.path === '/api/orders/tpv' &&
      ['DELIVERED', 'COMPLETED', 'PAID'].includes(body.status);
    if (!creating && tx.type !== 'payment') continue;
    const orderId = creating ? 'local-order-' + tx.id : /^\/api\/orders\/([^/]+)\/payment$/.exec(tx.data.path ?? '')?.[1];
    // An explicit foreign shift, an unassigned delivery, a shared table,
    // or an unverified payment is not cash physically present in the drawer.
    if (!orderId || seenOrders.has(orderId) || tx.synced || tx.failed ||
      (tx.scope.shiftId && tx.scope.shiftId !== opening.id && tx.scope.shiftId !== scope.shiftId) ||
      body.deliveryDriverId || body.driverId || body.orderType === 'DELIVERY' ||
      body.tableId || !isManualPayment(body) || !creating || body.orderType !== 'TAKEOUT') {
      excludedOperations++; continue;
    }
    try {
      const payment = manualPaymentSnapshot(body, body.expectedTotal ?? tx.localOrder?.expectedTotal);
      for (const tender of payment.payments) {
        const amount = moneyCents(tender.amount);
        if (tender.method === 'CASH') cash += amount;
        else if (tender.method === 'CARD' || tender.method === 'CARD_PRESENT') card += amount;
        else transfer += amount;
      }
      seenOrders.add(orderId);
      includedPayments++;
    } catch { excludedOperations++; }
  }
  for (const entry of Object.values(journal)) {
    if (!sameScope(scope, entry.scope) || !inWindow(entry.timestamp) ||
      (entry.scope.shiftId && entry.scope.shiftId !== opening.id && entry.scope.shiftId !== scope.shiftId)) continue;
    if (entry.type !== 'shift-cashin' && entry.type !== 'shift-expense') continue;
    if (entry.status !== 'pending' && entry.status !== 'synced') { excludedOperations++; continue; }
    if (entry.type === 'shift-cashin') cashIns += moneyCents(entry.amount);
    else expenses += moneyCents(entry.amount);
  }
  const openingCents = moneyCents(opening.amount);
  return { openingFloat: openingCents / 100, cash: cash / 100, card: card / 100, transfer: transfer / 100,
    cashIns: cashIns / 100, expenses: expenses / 100,
    knownCash: (openingCents + cash + cashIns - expenses) / 100,
    includedPayments, excludedOperations, complete: false };
}
