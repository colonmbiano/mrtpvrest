'use strict';

// Devoluciones (totales y parciales) y cancelaciones de venta de tienda.

const { cents, pesos, findOpenShiftId } = require('./retail-shift');
const { fail, refundCredit } = require('./retail-credit');

const EPS = 0.0005; // las cantidades se guardan con 3 decimales
const round3 = (n) => Math.round(n * 1000) / 1000;

// De qué forma de pago sale el reembolso cuando la venta fue mixta: primero se
// baja la deuda, luego efectivo. Lo regalado (cortesía) nunca se paga en dinero.
const REFUND_ORDER = ['CREDIT', 'CASH', 'TRANSFER', 'CARD_PRESENT', 'COURTESY'];

/**
 * Qué regresa y cuánto se reembolsa. Pura.
 *
 * El importe de cada línea lleva su parte del descuento de la venta, así nadie
 * recupera más de lo que pagó. Al devolver lo último se reembolsa TODO lo que
 * falta (incluye envío y centavos de redondeo): la suma siempre da el total.
 *
 * @param sale      con lines[] y total/subtotal/discount/tax/returnedTotal
 * @param requested [{ lineId, quantity }] o null para todo lo que queda
 */
function planReturn(sale, requested) {
  const byId = new Map(sale.lines.map((l) => [l.id, l]));
  const left = (l) => round3(Number(l.quantity) - Number(l.returnedQty || 0));

  let items;
  if (requested) {
    const seen = new Set();
    items = requested.map(({ lineId, quantity }) => {
      const line = byId.get(lineId);
      if (!line || seen.has(lineId)) throw fail(400, 'Artículo inválido en la devolución');
      seen.add(lineId);
      const qty = round3(Number(quantity));
      if (!(qty > 0)) throw fail(400, `Cantidad inválida para ${line.productName}`);
      if (qty > left(line) + EPS) throw fail(409, `De ${line.productName} solo quedan ${left(line)} por devolver`);
      return { line, quantity: Math.min(qty, left(line)) };
    });
  } else {
    items = sale.lines.filter((l) => left(l) > EPS).map((line) => ({ line, quantity: left(line) }));
  }
  if (!items.length) throw fail(400, 'Elige al menos un artículo para devolver');

  const subtotal = cents(sale.subtotal);
  const paidForGoods = subtotal - cents(sale.discount) + cents(sale.tax);
  const factor = subtotal > 0 ? paidForGoods / subtotal : 0;
  const pending = cents(sale.total) - cents(sale.returnedTotal);

  const lines = items.map(({ line, quantity }) => ({
    line,
    quantity,
    amount: Math.round(cents(line.subtotal) * (quantity / Number(line.quantity)) * factor),
  }));
  const back = new Map(items.map((i) => [i.line.id, i.quantity]));
  const complete = sale.lines.every((l) => left(l) - (back.get(l.id) || 0) <= EPS);
  const sum = lines.reduce((s, l) => s + l.amount, 0);
  const total = complete ? pending : Math.min(sum, pending);
  return { lines: lines.map((l) => ({ ...l, amount: pesos(l.amount) })), complete, total: pesos(total) };
}

/** Reparte el reembolso entre las formas de pago que aún tienen saldo. Pura. */
function allocateRefund(payments, total) {
  const net = new Map();
  for (const p of payments) net.set(p.method, (net.get(p.method) || 0) + cents(p.amount));
  let rest = cents(total);
  const out = [];
  for (const method of REFUND_ORDER) {
    const take = Math.min(rest, Math.max(0, net.get(method) || 0));
    if (take > 0) out.push({ method, amount: pesos(take) });
    rest -= take;
  }
  if (rest > 0) throw fail(409, 'El reembolso es mayor que lo que queda pagado en la venta');
  return out;
}

const REVERSIBLE = ['COMPLETED', 'PARTIAL_RETURN'];

/**
 * @param {object} p
 * @param {'cancel'|'return'} p.action  cancel siempre es la venta completa
 * @param {Array|null} p.lines          [{ lineId, quantity }] o null = todo
 */
async function reverseSale(prisma, { restaurantId, saleId, action, lines = null, notes = '', restock = true, clientReturnId = null, actor, onlyLocationId = null }) {
  const isCancel = action === 'cancel';
  const label = isCancel ? 'Cancelacion' : 'Devolucion';
  const include = { lines: { include: { sku: true } }, payments: true };

  const found = await prisma.retailSale.findFirst({
    where: { id: saleId, restaurantId, ...(onlyLocationId ? { locationId: onlyLocationId } : {}) },
    select: { id: true, folio: true, status: true },
  });
  if (!found) throw fail(404, 'Venta retail no encontrada');

  const loadResult = async (client, record) => ({
    sale: await client.retailSale.findUnique({
      where: { id: saleId },
      include: { lines: true, payments: true, returns: true, location: { select: { id: true, name: true } } },
    }),
    return: record,
  });

  if (clientReturnId) {
    const done = await prisma.retailSaleReturn.findFirst({ where: { restaurantId, clientReturnId } });
    if (done) return { ...(await loadResult(prisma, done)), idempotent: true };
  }

  return prisma.$transaction(async (tx) => {
    // Bloquea la fila de la venta: dos devoluciones simultáneas se forman, y la
    // segunda ya ve lo que devolvió la primera.
    const allowed = isCancel ? ['COMPLETED'] : REVERSIBLE;
    const lock = await tx.retailSale.updateMany({
      where: { id: saleId, restaurantId, status: { in: allowed } },
      data: { updatedAt: new Date() },
    });
    if (lock.count === 0) throw fail(409, `La venta ${found.folio} ya fue revertida o no esta completada`);
    const sale = await tx.retailSale.findUnique({ where: { id: saleId }, include });

    const plan = planReturn(sale, isCancel ? null : lines);
    const refunds = allocateRefund(sale.payments, plan.total);
    const cash = refunds.find((r) => r.method === 'CASH');
    const shiftId = await findOpenShiftId(tx, restaurantId, sale.locationId);
    // Una venta cobrada en un turno no puede devolverse "fuera de caja": el
    // efectivo saldría del cajón sin que ningún corte lo explique.
    if (cash && !shiftId && sale.shiftId) {
      throw fail(409, 'Abre la caja antes de devolver efectivo', 'SHIFT_REQUIRED');
    }

    // Fija a qué turno entró el dinero original antes de asentar la salida.
    if (sale.shiftId) {
      await tx.retailPayment.updateMany({ where: { saleId, shiftId: null }, data: { shiftId: sale.shiftId } });
    }

    for (const { line, quantity } of plan.lines) {
      // Condición en el WHERE: nunca se devuelve más de lo vendido.
      const upd = await tx.retailSaleLine.updateMany({
        where: { id: line.id, returnedQty: { lte: round3(Number(line.quantity) - quantity) } },
        data: { returnedQty: { increment: quantity } },
      });
      if (upd.count === 0) throw fail(409, `${line.productName} ya fue devuelto`);
      if (!restock) continue;

      const key = { locationId: sale.locationId, skuId: line.skuId };
      const balance = await tx.retailStockByLocation.upsert({
        where: { locationId_skuId: key },
        create: { restaurantId, ...key, qty: quantity, minQty: 0 },
        update: { qty: { increment: quantity } },
        select: { qty: true },
      });
      await tx.retailStockMovement.create({
        data: {
          restaurantId,
          ...key,
          delta: quantity,
          reason: isCancel ? 'CANCEL' : 'RETURN',
          refType: isCancel ? 'retailSaleCancel' : 'retailSaleReturn',
          refId: sale.id,
          balanceAfter: Number(balance.qty),
          unitCostAtMove: Number(line.sku?.cost || 0),
          createdById: actor?.id || null,
          notes: `${label} retail ${sale.folio}${notes ? `: ${notes}` : ''}`,
        },
      });
    }

    const record = await tx.retailSaleReturn.create({
      data: {
        restaurantId,
        locationId: sale.locationId,
        saleId,
        shiftId,
        clientReturnId,
        kind: isCancel ? 'CANCEL' : 'RETURN',
        total: plan.total,
        lines: plan.lines.map(({ line, quantity, amount }) => ({
          lineId: line.id, skuId: line.skuId, skuCode: line.skuCode, productName: line.productName, quantity, amount,
        })),
        refunds,
        restocked: restock,
        notes: notes || null,
        createdById: actor?.id || null,
        createdByName: actor?.name || null,
      },
    });

    if (refunds.length) {
      await tx.retailPayment.createMany({
        data: refunds.map((r) => ({
          saleId, method: r.method, amount: -r.amount, shiftId, reference: `${label} ${sale.folio}`,
        })),
      });
    }
    const credit = refunds.find((r) => r.method === 'CREDIT');
    if (credit && sale.customerId) {
      await refundCredit(tx, {
        restaurantId, customerId: sale.customerId, amount: credit.amount, saleId, shiftId,
        locationId: sale.locationId, notes: `${label} ${sale.folio}`,
        createdById: actor?.id || null, createdByName: actor?.name || null,
      });
    }

    await tx.retailSale.update({
      where: { id: saleId },
      data: {
        status: isCancel ? 'CANCELLED' : plan.complete ? 'RETURNED' : 'PARTIAL_RETURN',
        returnedTotal: { increment: plan.total },
        notes: [sale.notes, notes ? `${label}: ${notes}` : label].filter(Boolean).join('\n'),
      },
    });

    return { ...(await loadResult(tx, record)), idempotent: false };
  }, { timeout: 30000, maxWait: 10000 }).catch(async (e) => {
    // Mismo clientReturnId en paralelo: gana el primero, el otro lo relee.
    if (e.code === 'P2002' && clientReturnId) {
      const done = await prisma.retailSaleReturn.findFirst({ where: { restaurantId, clientReturnId } });
      if (done) return { ...(await loadResult(prisma, done)), idempotent: true };
    }
    throw e;
  });
}

module.exports = { planReturn, allocateRefund, reverseSale };
