'use strict';

// Caja de tienda: a qué turno pertenece cada peso y cuánto debe haber en el
// cajón. Fuente única para el corte en vivo, el cierre y el recálculo de un
// turno ya cerrado cuando llega tarde una venta hecha sin conexión.

const cents = (v) => Math.round(Number(v || 0) * 100);
const pesos = (c) => Number((c / 100).toFixed(2));

// Una venta sin conexión se fecha con el reloj de la tablet. Esta holgura evita
// que una venta cobrada segundos después de abrir quede fuera del turno.
const CLOCK_SLACK_MS = 5 * 60 * 1000;
const MAX_OFFLINE_AGE_MS = 30 * 24 * 60 * 60 * 1000;

async function findOpenShiftId(client, restaurantId, locationId) {
  const shift = await client.retailCashShift.findFirst({
    where: { restaurantId, locationId, status: 'OPEN' },
    select: { id: true },
  });
  return shift?.id || null;
}

/**
 * Fecha real de una venta enviada después. Solo se acepta un pasado razonable:
 * nunca el futuro (reloj adelantado) ni más de 30 días atrás.
 * Devuelve null cuando la venta debe fecharse "ahora".
 */
function boundSoldAt(soldAt, now = new Date()) {
  if (!soldAt) return null;
  const d = new Date(soldAt);
  const age = now.getTime() - d.getTime();
  if (Number.isNaN(age) || age <= 0 || age > MAX_OFFLINE_AGE_MS) return null;
  return d;
}

/** Turno que estaba abierto cuando se cobró; sin fecha, el abierto ahora. */
async function resolveShift(client, restaurantId, locationId, soldAt) {
  if (!soldAt) {
    const id = await findOpenShiftId(client, restaurantId, locationId);
    return id ? { id, status: 'OPEN' } : null;
  }
  const select = { id: true, status: true };
  const exact = await client.retailCashShift.findFirst({
    where: {
      restaurantId,
      locationId,
      openedAt: { lte: soldAt },
      OR: [{ closedAt: null }, { closedAt: { gte: soldAt } }],
    },
    orderBy: { openedAt: 'desc' },
    select,
  });
  if (exact) return exact;
  // Ninguno la contiene: el reloj de la tablet va un poco atrasado y la venta
  // parece anterior a la apertura.
  return client.retailCashShift.findFirst({
    where: {
      restaurantId,
      locationId,
      openedAt: { gt: soldAt, lte: new Date(soldAt.getTime() + CLOCK_SLACK_MS) },
    },
    orderBy: { openedAt: 'asc' },
    select,
  });
}

/**
 * Suma los pagos, abonos y movimientos de un turno. Pura, para poder probarla.
 *
 * Un pago cuenta en el turno donde el dinero se movió (`payment.shiftId`). Los
 * reembolsos de una venta de OTRO turno van aparte: no son "ventas negativas"
 * de hoy, pero sí efectivo que salió del cajón.
 */
function summarizeShift({ shiftId, openingFloat, payments, creditPayments, movements, salesCount }) {
  const t = { cash: 0, card: 0, transfer: 0, courtesy: 0, credit: 0, qr: 0, msi: 0 };
  const refunds = { cash: 0, card: 0, transfer: 0 };
  const keyOf = { CASH: 'cash', CARD_PRESENT: 'card', TRANSFER: 'transfer', COURTESY: 'courtesy', CREDIT: 'credit' };
  for (const p of payments) {
    const key = keyOf[p.method];
    if (!key) continue;
    const amt = cents(p.amount);
    const foreignRefund = amt < 0 && p.shiftId === shiftId && p.sale?.shiftId !== shiftId;
    if (foreignRefund) {
      if (key in refunds) refunds[key] += -amt;
      continue;
    }
    t[key] += amt;
    if (key === 'transfer' && /^QR/i.test(p.reference || '')) t.qr += amt;
    if (key === 'card' && /^MSI/i.test(p.reference || '')) t.msi += amt;
  }
  let creditPaid = 0;
  let creditPaidCash = 0;
  for (const e of creditPayments) {
    creditPaid += cents(e.amount);
    if (e.method === 'CASH') creditPaidCash += cents(e.amount);
  }
  let cashIn = 0;
  let cashOut = 0;
  for (const m of movements) {
    if (m.type === 'CASH_IN') cashIn += cents(m.amount);
    else cashOut += cents(m.amount);
  }
  const expected = cents(openingFloat) + t.cash + creditPaidCash + cashIn - cashOut - refunds.cash;
  return {
    totalCashSales: pesos(t.cash),
    totalCardSales: pesos(t.card),
    totalTransferSales: pesos(t.transfer),
    totalCourtesySales: pesos(t.courtesy),
    totalCreditSales: pesos(t.credit),
    totalQrSales: pesos(t.qr),
    totalMsiSales: pesos(t.msi),
    totalCreditPaid: pesos(creditPaid),
    totalCreditPaidCash: pesos(creditPaidCash),
    totalCashIn: pesos(cashIn),
    totalCashOut: pesos(cashOut),
    totalCashRefunds: pesos(refunds.cash),
    totalCardRefunds: pesos(refunds.card),
    totalTransferRefunds: pesos(refunds.transfer),
    salesCount,
    expectedCash: pesos(expected),
  };
}

async function computeShiftTotals(client, shiftId, openingFloat) {
  const [payments, salesCount, creditPayments, movements] = await Promise.all([
    client.retailPayment.findMany({
      where: {
        OR: [
          { shiftId },
          // Pagos anteriores a la columna shiftId: valen en el turno de su
          // venta, y una venta revertida entonces neteaba a cero.
          { shiftId: null, sale: { shiftId, status: { in: ['COMPLETED', 'PARTIAL_RETURN'] } } },
        ],
      },
      select: { method: true, amount: true, reference: true, shiftId: true, sale: { select: { shiftId: true } } },
    }),
    client.retailSale.count({ where: { shiftId, status: { in: ['COMPLETED', 'PARTIAL_RETURN'] } } }),
    client.retailCreditEntry.findMany({
      where: { shiftId, type: 'PAYMENT' },
      select: { method: true, amount: true },
    }),
    client.retailCashMovement.findMany({ where: { shiftId }, select: { type: true, amount: true } }),
  ]);
  return summarizeShift({ shiftId, openingFloat, payments, creditPayments, movements, salesCount });
}

/** Columnas del turno que se congelan al cerrar. */
function shiftSnapshot(t) {
  return {
    expectedCash: t.expectedCash,
    totalCashSales: t.totalCashSales,
    totalCardSales: t.totalCardSales,
    totalTransferSales: t.totalTransferSales,
    totalCashIn: t.totalCashIn,
    totalCashOut: t.totalCashOut,
    totalCreditSales: t.totalCreditSales,
    totalCreditPaid: t.totalCreditPaid,
    totalCreditPaidCash: t.totalCreditPaidCash,
    totalCashRefunds: t.totalCashRefunds,
    salesCount: t.salesCount,
  };
}

/**
 * Rehace el corte de un turno YA cerrado al que le llegó tarde una venta. El
 * conteo físico no cambia: ese efectivo ya estaba en el cajón, así que el
 * "sobrante" que se vio al cerrar queda explicado.
 */
async function refreshClosedShift(tx, shiftId, note) {
  const shift = await tx.retailCashShift.findUnique({ where: { id: shiftId } });
  if (!shift || shift.status !== 'CLOSED') return;
  const t = await computeShiftTotals(tx, shiftId, shift.openingFloat);
  await tx.retailCashShift.update({
    where: { id: shiftId },
    data: {
      ...shiftSnapshot(t),
      difference: pesos(cents(shift.countedCash) - cents(t.expectedCash)),
      notes: [shift.notes, note].filter(Boolean).join('\n') || null,
    },
  });
}

module.exports = {
  cents, pesos, findOpenShiftId, resolveShift, boundSoldAt,
  summarizeShift, computeShiftTotals, shiftSnapshot, refreshClosedShift,
};
